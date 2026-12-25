import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { z } from 'zod';
import { MAX_PORTABLE_BACKUP_FILE_MIB, mediaExtensions, mediaSharing, type MediaItem, type MediaPage, type MediaQuery } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { writeStructuredLog } from '../lib/logger.js';
import type { MediaStore, MediaRow } from './media-store.js';
import type { PmStore } from './pm-store.js';
import type { StorageService } from './storage-service.js';

export type MediaActor = { workspaceId: string; id: string; permissions: readonly string[] };
export class MediaError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 413 | 503 = 400,
  ) {
    super(message);
  }
}
const missing = () => new MediaError('File not found.', 404);
const stale = () => new MediaError('File changed or removed. Refresh the library and try again.', 409);
export const mediaRevision = z.coerce.number().int().positive().max(2147483646);
const pixels = 40000000;
export const rasterTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

async function detect(name: string, bytes: Uint8Array) {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!mediaExtensions.includes(ext)) throw new MediaError('Choose a supported image or document format.');
  if (ext === 'txt' || ext === 'csv') {
    if (bytes.includes(0)) throw new MediaError('Choose a UTF-8 text file.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (/<\s*(?:!doctype|html|svg|script|\?xml)\b/i.test(text)) throw new MediaError('Active markup is not supported.');
    return ext === 'txt' ? 'text/plain' : 'text/csv';
  }
  const type = await fileTypeFromBuffer(bytes);
  if (!type || type.ext !== (ext === 'jpeg' ? 'jpg' : ext)) throw new MediaError('File contents do not match the extension.');
  if (rasterTypes.includes(type.mime)) {
    const meta = await sharp(bytes, { limitInputPixels: pixels }).metadata();
    if (!meta.width || !meta.height || meta.width * meta.height * (meta.pages ?? 1) > pixels) throw new MediaError('Image exceeds the pixel limit.');
  }
  return type.mime;
}
export class MediaLibrary {
  private maxUploadBytes: number;
  private origin: string;
  constructor(
    private store: MediaStore,
    private storage: StorageService,
    private pm: PmStore,
    env: Env,
  ) {
    this.maxUploadBytes = Math.min(env.MAX_UPLOAD_MB, MAX_PORTABLE_BACKUP_FILE_MIB) * 1024 * 1024;
    this.origin = env.APP_URL.replace(/\/+$/, '');
  }
  private async teams(actor: MediaActor) {
    return (await this.pm.listTeamsForUser(actor.workspaceId, actor.id)).filter(t => t.isMember).map(({ id, name }) => ({ id, name }));
  }
  private async access(actor: MediaActor, input: unknown) {
    const parsed = mediaSharing.safeParse(input);
    if (!parsed.success) throw new MediaError('Choose private, public or one of your teams.');
    const { visibility, teamId } = parsed.data;
    if (visibility === 'public' && !actor.permissions.includes('media:publish')) throw new MediaError('You lack permission to publish media.', 403);
    if (teamId && !(await this.teams(actor)).some(t => t.id === teamId)) throw new MediaError('Choose a team you belong to.', 403);
    return { teamId: teamId ?? null, publicToken: visibility === 'public' ? randomUUID() : null };
  }
  private item(actor: MediaActor, f: MediaRow): MediaItem {
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      createdAt: f.createdAt.toISOString(),
      mine: f.ownerId === actor.id,
      revision: f.revision,
      teamId: f.teamId,
      visibility: f.publicToken ? 'public' : f.teamId ? 'team' : 'private',
      publicUrl: f.publicToken ? this.origin + '/api/v1/public/media/' + f.publicToken : null,
      downloadUrl: '/api/v1/media/' + f.id + '/content',
    };
  }
  async list(actor: MediaActor, query: MediaQuery): Promise<MediaPage> {
    const teams = await this.teams(actor);
    const { rows, total, usage } = await this.store.list({ ...actor, teamIds: teams.map(t => t.id) }, query);
    return { items: rows.map(f => this.item(actor, f)), teams, total, usage: { ...usage, maxUploadBytes: this.maxUploadBytes } };
  }
  setLimit(ws: string, value: number | null) {
    return this.store.setLimit(ws, value);
  }
  async upload(actor: MediaActor, rawName: string, bytes: Uint8Array, input: unknown) {
    const access = await this.access(actor, input);
    if (!bytes.length) throw new MediaError('Choose a non-empty file.');
    if (bytes.length > this.maxUploadBytes) throw new MediaError('File exceeds the upload limit.', 413);
    const name = rawName.normalize('NFC').trim();
    if (!name || name.length > 160 || /[\p{Cc}\p{Cf}\\/]/u.test(name))
      throw new MediaError('Choose a filename of up to 160 characters without slashes or control characters.');
    const mimeType = await detect(name, bytes).catch(e => {
      throw e instanceof MediaError ? e : new MediaError('Invalid or unsupported file contents.');
    });
    const storageKey = 'workspaces/' + actor.workspaceId + '/media/' + randomUUID();
    const row: MediaRow = {
      ...access,
      id: randomUUID(),
      ownerId: actor.id,
      workspaceId: actor.workspaceId,
      name,
      mimeType,
      storageKey,
      sizeBytes: bytes.length,
      createdAt: new Date(),
      revision: 1,
    };
    try {
      await this.storage.putObject(storageKey, bytes, mimeType);
      if (!(await this.store.insert(row))) throw new MediaError('Workspace media limit reached. Remove files or ask the owner to raise the limit.', 409);
    } catch (e) {
      if (!(await this.storage.deleteObject(storageKey).catch(() => false)))
        writeStructuredLog('error', 'media_cleanup_failed', { workspaceId: actor.workspaceId, storageKey });
      throw e;
    }
    return this.item(actor, row);
  }
  async change(actor: MediaActor, id: string, revision: number, input: unknown) {
    const updated = await this.store.change({ workspaceId: actor.workspaceId, ownerId: actor.id, id, revision }, await this.access(actor, input));
    if (!updated) throw stale();
    return this.item(actor, updated);
  }
  async remove(actor: MediaActor, id: string, revision: number) {
    if (
      !(await this.store.remove({ workspaceId: actor.workspaceId, ownerId: actor.id, id, revision }, async key => {
        if (!(await this.storage.deleteObject(key))) throw new MediaError('Storage unavailable. Retry deletion.', 503);
      }))
    )
      throw stale();
    return { ok: true };
  }
  private async readable(actor: MediaActor | null, id: string) {
    if (!z.uuid().safeParse(id).success) throw missing();
    const file = actor ? await this.store.find({ ...actor, teamIds: (await this.teams(actor)).map(t => t.id) }, id) : await this.store.published(id);
    if (!file) throw missing();
    return file;
  }
  async chunk(actor: MediaActor, id: string, offset: number) {
    const { name, mimeType, sizeBytes, storageKey } = await this.readable(actor, id);
    if (offset >= sizeBytes) throw new MediaError('Offset outside file.');
    const length = Math.min(sizeBytes - offset, 48 * 1024);
    const bytes = await this.storage.getObject(storageKey, { offset, length });
    if (!bytes || bytes.length !== length) throw missing();
    return { name, mimeType, sizeBytes, dataBase64: Buffer.from(bytes).toString('base64'), nextOffset: offset + length < sizeBytes ? offset + length : null };
  }
  async content(actor: MediaActor | null, id: string, preview = false) {
    const file = await this.readable(actor, id);
    if (preview && !rasterTypes.includes(file.mimeType)) throw missing();
    const bytes = await this.storage.getObject(file.storageKey);
    if (!bytes) throw missing();
    if (preview) {
      const thumb = await sharp(bytes, { limitInputPixels: pixels })
        .rotate()
        .resize(512, 360, { fit: 'inside', withoutEnlargement: true })
        .webp()
        .toBuffer()
        .catch(() => null);
      if (!thumb) throw missing();
      return { name: 'preview.webp', mimeType: 'image/webp', bytes: thumb };
    }
    return { name: file.name, mimeType: file.mimeType, bytes };
  }
}
