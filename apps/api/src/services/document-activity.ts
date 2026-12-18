import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import { z } from 'zod';
import { and, desc, documentActivity, eq, type DbClient } from '@crm-studio/db';
import { formatMoney, type DocumentChange, type Permission } from '@crm-studio/shared';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { EngagementStore } from './engagement-store.js';
import type { AuthService } from './auth-service.js';
import { writeStructuredLog } from '../lib/logger.js';

type Entry = typeof documentActivity.$inferSelect;
type ActivityStore = { record(entry: Entry): Promise<void>; recent(ws: string, kind: string, id: string): Promise<Entry[]> };
export class DrizzleActivityStore implements ActivityStore {
  constructor(private db: DbClient) {}
  async record(entry: Entry) {
    await this.db.insert(documentActivity).values(entry);
  }
  recent(ws: string, kind: string, id: string) {
    const t = documentActivity;
    return this.db
      .select()
      .from(t)
      .where(and(eq(t.workspaceId, ws), eq(t.kind, kind), eq(t.documentId, id)))
      .orderBy(desc(t.createdAt), desc(t.id))
      .limit(12);
  }
}
export class MemoryActivityStore implements ActivityStore {
  private byDocument = new Map<string, Entry[]>();
  async record(entry: Entry) {
    const key = [entry.workspaceId, entry.kind, entry.documentId].join('/');
    this.byDocument.set(key, [entry, ...(this.byDocument.get(key) ?? [])].slice(0, 12));
  }
  async recent(ws: string, kind: string, id: string) {
    return this.byDocument.get([ws, kind, id].join('/')) ?? [];
  }
}
type Snapshot = Record<string, unknown>;
// Only compare approved fields. Never persist request bodies, notes, tokens, signatures or receipt files.
function changes(before: Snapshot | undefined, after: Snapshot) {
  const diff: DocumentChange[] = [];
  const pretty = (row: Snapshot, key: string, value: unknown) =>
    value == null
      ? '—'
      : typeof value === 'number' && key.endsWith('Minor') && typeof row.currency === 'string'
        ? formatMoney(value, row.currency)
        : String(value).replaceAll('_', ' ');
  for (const [key, label] of Object.entries({
    status: 'Status',
    currency: 'Currency',
    totalMinor: 'Total',
    amountMinor: 'Amount',
    amountPaidMinor: 'Paid',
    creditsAppliedMinor: 'Credit applied',
    remainingMinor: 'Remaining credit',
    refundedMinor: 'Refunded',
    taxTotalMinor: 'Tax',
    taxAmountMinor: 'Tax',
    discountMinor: 'Discount',
    issueDate: 'Issue date',
    dueDate: 'Due date',
    expenseDate: 'Expense date',
    dueOn: 'Due date',
    expiryDate: 'Expiry',
    startDate: 'Starts',
    endDate: 'Ends',
    paymentMode: 'Payment method',
    isBillable: 'Billable',
    reimbursable: 'Reimbursable',
  })) {
    if ((before || ['totalMinor', 'amountMinor', 'status'].includes(key)) && before?.[key] !== after[key] && (after[key] != null || before?.[key] != null))
      diff.push({ label, from: before ? pretty(before, key, before[key]) : undefined, to: pretty(after, key, after[key]) });
  }
  if (before) {
    for (const [key, label] of Object.entries({
      notes: 'Notes',
      internalNotes: 'Internal notes',
      terms: 'Terms',
      reason: 'Reason',
      title: 'Title',
      subject: 'Subject',
      categoryId: 'Category',
      postingAccountId: 'Posting account',
      projectId: 'Project',
      bankAccountId: 'Bank account',
      vendor: 'Vendor',
      receiptFileName: 'Receipt',
      reference: 'Reference',
      blocks: 'Content',
      templateKey: 'Template',
      paymentSchedule: 'Payment schedule',
      allowedPaymentMethods: 'Payment methods',
    }))
      if (!isDeepStrictEqual(before[key], after[key])) diff.push({ label: label + ' changed' });
    const lines = (row: Snapshot): Snapshot[] => (Array.isArray(row.items) ? row.items : []);
    const left = lines(before),
      right = lines(after);
    if (left.length !== right.length) diff.push({ label: 'Line items', from: String(left.length), to: String(right.length) });
    for (let i = 0; i < Math.min(left.length, right.length) && diff.length < 14; i++) {
      const a = left[i]!,
        b = right[i]!;
      for (const [field, label] of [
        ['unitPriceMinor', 'unit price'],
        ['quantity', 'quantity'],
        ['discountBps', 'discount (bps)'],
      ] as const) {
        if (a[field] !== b[field])
          diff.push({ label: 'Line ' + (i + 1) + ' ' + label, from: pretty(before, field, a[field]), to: pretty(after, field, b[field]) });
      }
      if (['name', 'description', 'taxRateIds', 'unit', 'isSelected'].some(k => !isDeepStrictEqual(a[k], b[k])))
        diff.push({ label: 'Line ' + (i + 1) + ' details changed' });
    }
  }
  return diff;
}
export function activityRoutes(auth: AuthService, store: ActivityStore, billing: BillingStore, crm: CrmStore, engagement: EngagementStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const documents = {
    invoices: ['invoice', 'invoices:read', billing.getInvoice.bind(billing)],
    estimates: ['estimate', 'estimates:read', billing.getEstimate.bind(billing)],
    'credit-notes': ['creditNote', 'credit_notes:read', billing.getCreditNote.bind(billing)],
    expenses: ['expense', 'expenses:read', crm.getExpense.bind(crm)],
    contracts: ['contract', 'contracts:read', engagement.getContract.bind(engagement)],
    proposals: ['proposal', 'proposals:read', engagement.getProposal.bind(engagement)],
  } as const;
  type Kind = keyof typeof documents;
  const actions: Record<string, string> = {
    send: 'Sent',
    duplicate: 'Duplicated',
    convert: 'Converted',
    void: 'Voided',
    unvoid: 'Restored',
    status: 'Changed status',
    apply: 'Applied credit',
    refund: 'Refunded',
    delegate: 'Delegated review',
    'vendor-payments': 'Recorded vendor payment',
    receipt: 'Attached receipt',
    countersign: 'Countersigned',
    terminate: 'Terminated',
    'convert-to-invoice': 'Converted to invoice',
  };
  const uuid = z.uuid();
  router.get('/document-activity/:kind/:id', createRequireAuth(auth), async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const { kind, id } = c.req.param();
    if (!Object.hasOwn(documents, kind) || !uuid.safeParse(id).success) return c.notFound();
    const [, permission, get] = documents[kind as Kind];
    if (user.role.key !== 'owner' && !user.role.permissions.includes(permission as Permission)) return c.json({ error: 'Document access required.' }, 403);
    if (!(await get(ws, id))) return c.notFound();
    const [items, members] = await Promise.all([store.recent(ws, kind, id), auth.listMembers(ws)]);
    return c.json({
      activity: items.map(({ id, action, actorId, changes, createdAt }) => {
        const member = members.find(m => m.id === actorId);
        const actor = !actorId
          ? 'System'
          : member?.role.key === 'owner' && (actorId !== user.id || c.get('actorType') !== 'user')
            ? 'Workspace administrator'
            : (member?.name ?? 'Former member');
        return { id, actor, action, changes, createdAt };
      }),
    });
  });
  router.use('*', async (c, next) => {
    const identity = c.get('requestIdentity')?.session;
    const match = /^\/api\/v1\/(invoices|estimates|credit-notes|expenses|contracts|proposals|payments)(?:\/([\da-f-]{36}|manual))?(?:\/([a-z-]+))?\/?$/.exec(
      c.req.path,
    );
    if (!identity || !match || !['POST', 'PATCH'].includes(c.req.method)) return next();
    const [, path, id, operation] = match;
    const kind = path as Kind;
    const ws = identity.workspace.id;
    const meta = documents[kind];
    const before = meta && id && uuid.safeParse(id).success && operation !== 'duplicate' ? await meta[2](ws, id) : undefined;
    await next();
    if (!c.res.ok || c.res.status === 202 || !c.res.headers.get('content-type')?.includes('application/json')) return;
    try {
      const response = (await c.res.clone().json()) as Record<string, Snapshot>;
      const add = async (key: Kind, doc: Snapshot, action: string, prior?: object | null) => {
        if (!doc || !uuid.safeParse(doc.id).success) return;
        const changesMade = changes(prior as Snapshot | undefined, doc);
        if (prior && !changesMade.length && (!operation || operation === 'status')) return;
        await store.record({
          workspaceId: ws,
          actorId: identity.user.id,
          documentId: String(doc.id),
          kind: key,
          action: action + (c.get('actorType') === 'api_key' ? ' via API' : ''),
          id: randomUUID(),
          changes: changesMade,
          createdAt: new Date(),
        });
      };
      if (meta) {
        const after = response[meta[0]] ?? (before && id ? await meta[2](ws, id) : null);
        if (after) await add(kind, after as Snapshot, operation ? (actions[operation] ?? 'Updated') : before ? 'Edited' : 'Created', before);
      }
      if (kind !== 'invoices' && response.invoice)
        await add(
          'invoices',
          response.invoice,
          path === 'payments'
            ? operation === 'refund'
              ? 'Payment refunded'
              : 'Payment recorded'
            : operation === 'apply'
              ? 'Credit applied'
              : 'Created by conversion',
        );
      if (response.secondaryInvoice) await add('invoices', response.secondaryInvoice, 'Created by conversion');
    } catch {
      writeStructuredLog('error', 'document_activity_write_failed', { workspaceId: ws, kind });
    }
  });
  return router;
}
