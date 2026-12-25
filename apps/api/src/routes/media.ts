import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { mediaQuery, mediaVisibility } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { MediaError, mediaRevision, rasterTypes, type MediaLibrary } from '../services/media.js';
import type { AuthService } from '../services/auth-service.js';
import type { PlatformStore } from '../services/platform-store.js';
import { writeStructuredLog } from '../lib/logger.js';

type State = { Variables: AuthContextVariables };
function actor(c: Context<State>) {
  const { workspace, user } = c.get('auth');
  return { workspaceId: workspace.id, id: user.id, permissions: user.role.permissions };
}

function serve({ name, mimeType, bytes }: Awaited<ReturnType<MediaLibrary['content']>>, inline: boolean) {
  const disposition = inline && rasterTypes.includes(mimeType) ? 'inline' : 'attachment';
  const encoded = encodeURIComponent(name).replace(/'/g, '%27');
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Disposition': disposition + "; filename*=UTF-8''" + encoded,
      'Content-Type': mimeType,
      'Content-Length': String(bytes.length),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Robots-Tag': 'noindex, noarchive',
      'Cache-Control': 'private, no-store',
    },
  });
}

export function mediaRoutes(auth: AuthService, library: MediaLibrary, platform: PlatformStore) {
  const r = new Hono<State>();
  const audit = async (c: Context<State>, verb: string, entityId: string, metadataJson: Record<string, unknown> = {}) => {
    const who = actor(c);
    await platform
      .recordAuditLog({
        workspaceId: who.workspaceId,
        actorId: who.id,
        actorType: c.get('actorType'),
        entityType: 'media',
        entityId,
        verb: 'media:' + verb,
        metadataJson,
      })
      .catch(() => writeStructuredLog('error', 'media_audit_failed', { verb, entityId }));
  };
  r.onError((e, c) => {
    if (e instanceof MediaError) return c.json({ error: e.message }, e.status);
    if (e instanceof z.ZodError) return c.json({ error: 'Invalid media request.' }, 400);
    writeStructuredLog('error', 'media_request_failed', { requestId: c.get('correlationId') });
    return c.json({ error: 'Media storage unavailable.' }, 503);
  });
  r.get('/public/media/:token', async c => serve(await library.content(null, c.req.param('token')), true));
  r.use('/media/*', createRequireAuth(auth), requirePermission('media:read'));
  r.get('/media', async c => c.json(await library.list(actor(c), mediaQuery.parse(c.req.query()))));
  r.get('/media/:id/content', async c => {
    const preview = c.req.query('preview') === '1';
    return serve(await library.content(actor(c), c.req.param('id'), preview), preview);
  });
  r.put('/media/limit', async c => {
    if (c.get('actorType') !== 'user' || c.get('auth').user.role.key !== 'owner') return c.json({ error: 'Owner session required.' }, 403);
    const { limitBytes } = z.object({ limitBytes: z.number().int().nonnegative().nullable() }).parse(await c.req.json().catch(() => null));
    const ws = actor(c).workspaceId;
    await library.setLimit(ws, limitBytes);
    await audit(c, 'limit', ws, { limitBytes });
    return c.json({ limitBytes });
  });
  r.post('/media', requirePermission('media:write'), async c => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File) || form?.getAll('file').length !== 1) throw new MediaError('Select one file per upload.');
    const item = await library.upload(actor(c), file.name, new Uint8Array(await file.arrayBuffer()), {
      visibility: form.get('visibility') ?? 'private',
      teamId: form.get('teamId'),
    });
    await audit(c, 'upload', item.id, { visibility: item.visibility, sizeBytes: item.sizeBytes });
    return c.json(item, 201);
  });
  r.patch('/media/:id', requirePermission('media:write'), async c => {
    const data = z
      .object({ visibility: mediaVisibility, teamId: z.uuid().nullable().optional(), revision: mediaRevision })
      .parse(await c.req.json().catch(() => null));
    const item = await library.change(actor(c), z.uuid().parse(c.req.param('id')), data.revision, data);
    await audit(c, 'share', item.id, { visibility: item.visibility });
    return c.json(item);
  });
  r.delete('/media/:id', requirePermission('media:write'), async c => {
    const id = z.uuid().parse(c.req.param('id'));
    const result = await library.remove(actor(c), id, mediaRevision.parse(c.req.query('revision')));
    await audit(c, 'delete', id);
    return c.json(result);
  });
  return r;
}
