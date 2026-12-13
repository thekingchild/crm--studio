import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { writeEditorDraft, discardEditorDraft, type Permission } from '@crm-studio/shared';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { EditorDraftStore } from '../services/editor-drafts.js';
import type { BillingStore } from '../services/billing-store.js';
import type { EngagementStore } from '../services/engagement-store.js';
import type { CrmStore } from '../services/crm-store.js';
import type { Conversations } from '../services/conversations.js';
import { can } from '../services/sales-rules.js';

const grants = {
  task: ['tasks:read', 'tasks:write'],
  invoice: ['invoices:read', 'invoices:write'],
  proposal: ['proposals:read', 'proposals:write'],
  email: ['tickets:read', 'tickets:write', 'customers:read', 'conversations:outbound'],
} satisfies Record<string, Permission[]>;
const kind = z.enum(['task', 'invoice', 'proposal', 'email']);
const uuid = z.uuid();
export function editorDraftRoutes(
  auth: AuthService,
  store: EditorDraftStore,
  billing: BillingStore,
  engagement: EngagementStore,
  crm: CrmStore,
  inbox: Conversations,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth));
  router.on(['GET', 'PUT', 'DELETE'], '/:editor/:target', async c => {
    c.header('Cache-Control', 'private, no-store');
    const session = c.get('auth');
    const { user, workspace } = session;
    const owner = c.req.header('x-editor-owner');
    if (c.get('actorType') !== 'user' || (owner && owner !== workspace.id + ':' + user.id))
      return c.json({ error: 'Reopen the editor in your original staff session.' }, 403);
    const editor = kind.safeParse(c.req.param('editor')).data;
    const target = c.req.param('target');
    if (!editor || (editor === 'email' ? !/^(?:ticket-[a-f0-9-]{36}|out-[a-f0-9]{64})$/.test(target) : target !== 'new' && !uuid.safeParse(target).success))
      return c.json({ error: 'Unknown editor or target.' }, 400);
    if (editor === 'task' && (target !== 'new' || !owner)) return c.json({ error: 'Reopen New task in your original workspace.' }, 403);
    if (!grants[editor].every(p => can(user, p))) return c.json({ error: 'Editor access required.' }, 403);
    const key = { workspaceId: workspace.id, userId: user.id, editor, target };
    const conflict = () => c.json({ error: 'The recovery copy changed or expired. Compare before continuing.', code: 'DRAFT_CONFLICT' }, 409);
    const unavailable = () => c.json({ error: 'The record is no longer available for editing.' }, 404);
    const body = c.req.method === 'GET' ? null : await c.req.json().catch(() => null);
    if (c.req.method === 'DELETE') {
      const parsed = discardEditorDraft.safeParse(body);
      if (!parsed.success) return c.json({ error: 'A valid revision is required.' }, 400);
      return (await store.discard(key, parsed.data.revision)) ? c.json({ draft: null }) : conflict();
    }
    let source: string | null = null;
    let recipient: string | undefined;
    if (editor === 'email') {
      const thread = (await inbox.list(session)).find(t => t.id === target);
      if (!thread?.replyEmail) return unavailable();
      recipient = thread.replyEmail;
    } else if (target !== 'new') {
      if (editor === 'invoice') {
        const doc = await billing.getInvoice(workspace.id, target);
        if (!doc || doc.liveTax || doc.status === 'paid' || doc.status === 'void') return unavailable();
        source = doc.updatedAt;
      } else {
        const doc = await engagement.getProposal(workspace.id, target);
        if (!doc || doc.status === 'converted' || doc.status === 'accepted') return unavailable();
        source = doc.updatedAt;
      }
    }
    const saved = c.req.method === 'GET' ? await store.read(key) : null;
    if (editor === 'task' && c.req.method === 'GET') {
      // The device key is recomputed from the high-entropy staff session, never stored with the copy.
      const deviceKey = createHmac('sha256', c.get('sessionToken'))
        .update('crm-task-title:v1:' + owner)
        .digest('base64');
      if (saved && (saved.data.kind !== 'task' || !writeEditorDraft.safeParse({ revision: saved.revision, data: saved.data }).success)) return unavailable();
      return c.json({ draft: saved, deviceKey });
    }
    if (c.req.method === 'GET' && !saved) return c.json({ draft: null });
    // Keep private content hidden when the recipient or linked customer changed.
    // Its owner can still discard the exact obsolete revision and start again.
    const stale = () => (saved ? c.json({ draft: null, unavailableRevision: saved.revision }) : unavailable());
    const parsed = writeEditorDraft.safeParse(saved ? { revision: saved.revision, data: saved.data } : body);
    if (!parsed.success || parsed.data.data.kind !== editor) return c.json({ error: 'Unsupported or invalid recovery fields.' }, 400);
    const { data, revision } = parsed.data;
    if (data.kind === 'email') {
      if (data.recipient !== recipient) return stale();
    } else if (data.kind !== 'task') {
      if (data.customerId && !(await crm.getCustomerById(workspace.id, data.customerId))) return stale();
      if (!saved && (data.sourceUpdatedAt ?? null) !== source)
        return c.json({ error: 'The original document has changed. Reopen it before editing.', code: 'DOCUMENT_CHANGED' }, 409);
    }
    if (saved) return c.json({ draft: { ...saved, data }, source });
    const draft = await store.save(key, revision, data);
    return draft ? c.json({ draft }) : conflict();
  });
  return router;
}
