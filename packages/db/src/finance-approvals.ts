import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, desc, sql } from 'drizzle-orm';
import type {
  DocumentCalculationResult,
  FinanceDetails,
  FinancePricing,
  ExpensePolicy,
  FinanceAction,
  FinanceCommand,
  FinanceRequest,
  DocumentLineItemInput,
} from '@crm-studio/shared';
import type { DbClient } from './client.js';
import { financeApprovalPolicies as policies, financeApprovalRequests as requests } from './schema/finance-approvals.js';

// Only validated, replayable HTTP commands enter this context. Other callers
// (MCP, conversions and scheduled jobs) still go through the same checks.
export const financeCommand = new AsyncLocalStorage<{ command: FinanceCommand; expectedId?: string }>();
export class FinanceConflict extends Error {
  constructor(
    message: string,
    readonly code = 'FINANCE_APPROVAL_CONFLICT',
    readonly requestId?: string,
  ) {
    super(message);
  }
}
export function termsHash(value: unknown) {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map(k => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest('hex');
}
type Subject = Pick<
  FinanceRequest,
  'action' | 'operation' | 'customerId' | 'documentId' | 'documentVersion' | 'amountMinor' | 'documentTotalMinor' | 'description' | 'currency'
>;
type Row = Pick<typeof requests.$inferSelect, 'request' | 'revision'>;
const stale = () => new FinanceConflict('The transaction or approval changed. Refresh and submit the current terms for review.');
const empty: ExpensePolicy = { version: 0, bands: [] };

export abstract class FinanceStore {
  abstract policy(ws: string, action: FinanceAction): Promise<ExpensePolicy>;
  abstract savePolicy(ws: string, actor: string, action: FinanceAction, policy: ExpensePolicy): Promise<ExpensePolicy>;
  abstract list(ws: string): Promise<FinanceRequest[]>;
  abstract get(ws: string, id: string): Promise<Row | undefined>;
  protected abstract active(ws: string, key: string): Promise<Row | undefined>;
  protected abstract insert(ws: string, request: FinanceRequest): Promise<boolean>;
  abstract replace(ws: string, revision: number, request: FinanceRequest): Promise<boolean>;

  // Claim before any side effects. A crash after the claim never restores a
  // grant automatically, especially when a processor outcome is unknown.
  async authorize(
    ws: string,
    actor: string | null,
    subject: Subject,
    terms: unknown,
    options: { queued?: boolean; details: () => FinanceDetails },
  ): Promise<boolean> {
    const { queued } = options;
    const ctx = financeCommand.getStore();
    const policy = await this.policy(ws, subject.action);
    const band = policy.bands.filter(b => b.currency === subject.currency && b.fromMinor <= subject.amountMinor).sort((a, b) => b.fromMinor - a.fromMinor)[0];
    if (!band) {
      if (ctx?.expectedId) throw stale();
      return true;
    }
    if (!Number.isSafeInteger(subject.amountMinor) || !Number.isSafeInteger(subject.documentTotalMinor))
      throw new FinanceConflict('Amount exceeds the supported range.');
    if (!actor && !queued) throw new FinanceConflict('This transaction requires a staff member to submit it for approval.');
    const submitterId = actor ?? 'scheduler';
    const fingerprint = termsHash({ ws, submitterId, subject, terms, version: policy.version });
    const current = await this.active(ws, fingerprint);
    if (ctx?.expectedId && (current?.request.id !== ctx.expectedId || current.request.status !== 'approved')) throw stale();
    if (current?.request.status === 'approved') {
      const won = await this.replace(ws, current.revision, { ...current.request, status: 'consumed', consumedAt: new Date().toISOString() });
      if (!won && !queued) throw stale();
      return won;
    }
    let id = current?.request.id;
    if (!id) {
      id = randomUUID();
      const request: FinanceRequest = {
        ...subject,
        id,
        fingerprint,
        createdAt: new Date().toISOString(),
        status: 'pending',
        decisions: [],
        command: ctx?.command,
        // Store the submitted values once, separate from the execution fingerprint.
        details: options.details(),
        approval: {
          version: policy.version,
          band,
          approvedBy: [],
          submitterId,
          token: randomUUID(),
          delegateId: null,
          dueAt: new Date(Date.now() + band.reviewHours * 3600000).toISOString(),
        },
      };
      if (!(await this.insert(ws, request))) id = (await this.active(ws, fingerprint))?.request.id;
    }
    if (queued) return false;
    throw new FinanceConflict(
      'Approval requested. Open Finance approvals to track this request. No transaction was executed.',
      'FINANCE_APPROVAL_REQUIRED',
      id,
    );
  }
}
function activeKey(r: FinanceRequest) {
  if (r.status === 'consumed' || (r.status === 'rejected' && r.operation !== 'Recurring invoice')) return null;
  return r.fingerprint;
}

export class DrizzleFinanceStore extends FinanceStore {
  constructor(private db: DbClient) {
    super();
  }
  async policy(ws: string, action: FinanceAction) {
    const [row] = await this.db
      .select({ version: policies.version, bands: policies.bands })
      .from(policies)
      .where(and(eq(policies.workspaceId, ws), eq(policies.action, action)))
      .orderBy(desc(policies.version))
      .limit(1);
    return row ?? empty;
  }
  async savePolicy(ws: string, actor: string, action: FinanceAction, policy: ExpensePolicy) {
    if ((await this.policy(ws, action)).version !== policy.version) throw stale();
    const next = { version: policy.version + 1, bands: policy.bands };
    const [row] = await this.db
      .insert(policies)
      .values({ ...next, workspaceId: ws, action, createdBy: actor })
      .onConflictDoNothing()
      .returning();
    if (!row) throw stale();
    return next;
  }
  async list(ws: string) {
    const rows = await this.db.select({ request: requests.request }).from(requests).where(eq(requests.workspaceId, ws)).orderBy(desc(requests.createdAt));
    return rows.map(r => r.request);
  }
  async get(ws: string, id: string) {
    return (
      await this.db
        .select()
        .from(requests)
        .where(and(eq(requests.workspaceId, ws), eq(requests.id, id)))
        .limit(1)
    )[0];
  }
  async active(ws: string, key: string) {
    return (
      await this.db
        .select()
        .from(requests)
        .where(and(eq(requests.workspaceId, ws), eq(requests.activeKey, key)))
        .limit(1)
    )[0];
  }
  async insert(ws: string, r: FinanceRequest) {
    return !!(
      await this.db
        .insert(requests)
        .values({ workspaceId: ws, id: r.id, activeKey: r.fingerprint, request: r })
        .onConflictDoNothing()
        .returning({ id: requests.id })
    ).length;
  }
  async replace(ws: string, revision: number, r: FinanceRequest) {
    return !!(
      await this.db
        .update(requests)
        .set({ request: r, revision: sql`${requests.revision}+1`, activeKey: activeKey(r) })
        .where(
          and(
            eq(requests.workspaceId, ws),
            eq(requests.id, r.id),
            eq(requests.revision, revision),
            sql`(select max(${policies.version}) from ${policies} where ${policies.workspaceId}=${ws} and ${policies.action}=${r.action})=${r.approval.version}`,
          ),
        )
        .returning({ id: requests.id })
    ).length;
  }
}

export class MemoryFinanceStore extends FinanceStore {
  private policies = new Map<string, ExpensePolicy>();
  private rows = new Map<string, Row & { ws: string }>();
  async policy(ws: string, action: FinanceAction) {
    return structuredClone(this.policies.get(ws + ':' + action) ?? empty);
  }
  async savePolicy(ws: string, _actor: string, action: FinanceAction, policy: ExpensePolicy) {
    const key = ws + ':' + action;
    if ((this.policies.get(key)?.version ?? 0) !== policy.version) throw stale();
    const next = { version: policy.version + 1, bands: policy.bands };
    this.policies.set(key, structuredClone(next));
    return next;
  }
  async list(ws: string) {
    return structuredClone(
      [...this.rows.values()]
        .filter(r => r.ws === ws)
        .map(r => r.request)
        .reverse(),
    );
  }
  async get(ws: string, id: string) {
    const row = this.rows.get(id);
    return row?.ws === ws ? structuredClone(row) : undefined;
  }
  private find(ws: string, key: string) {
    return [...this.rows.values()].find(row => row.ws === ws && activeKey(row.request) === key);
  }
  async active(ws: string, key: string) {
    return structuredClone(this.find(ws, key));
  }
  async insert(ws: string, r: FinanceRequest) {
    if (this.find(ws, r.fingerprint)) return false;
    this.rows.set(r.id, { ws, revision: 0, request: structuredClone(r) });
    return true;
  }
  async replace(ws: string, revision: number, r: FinanceRequest) {
    const row = this.rows.get(r.id);
    if (row?.ws !== ws || row.revision !== revision || this.policies.get(ws + ':' + r.action)?.version !== r.approval.version) return false;
    this.rows.set(r.id, { ws, revision: revision + 1, request: structuredClone(r) });
    return true;
  }
}

// The calculation's discountMinor covers the document only. Include selected
// line discounts using the same rounded pre-discount amount as the money engine.
export function discountAmount(totals: DocumentCalculationResult, items: DocumentLineItemInput[]) {
  return items.reduce(
    (sum, i, index) =>
      i.itemType === 'section' || i.isSelected === false || !i.discountBps
        ? sum
        : sum + Math.round(i.quantity * i.unitPriceMinor) - totals.lineTotalsMinor[index]!,
    totals.discountMinor,
  );
}

export function financePricing(totals: DocumentCalculationResult, items: DocumentLineItemInput[]): FinancePricing {
  const { subtotalMinor, discountMinor, taxTotalMinor, adjustmentMinor } = totals;
  return {
    subtotalMinor,
    discountMinor,
    taxTotalMinor,
    adjustmentMinor,
    lines: items.flatMap((item, i) =>
      item.itemType === 'section'
        ? []
        : [
            {
              name: item.name,
              description: item.description,
              quantity: item.quantity,
              unitPriceMinor: item.unitPriceMinor,
              netMinor: totals.lineTotalsMinor[i]!,
              selected: item.isSelected !== false,
            },
          ],
    ),
  };
}

export function recurringApproval(
  store: FinanceStore,
  rec: {
    workspaceId: string;
    id: string;
    createdById?: string | null;
    editedById?: string | null;
    customerId: string;
    nextRunDate: string;
    currency: string;
    title: string;
    updatedAt?: Date | string;
  },
  items: DocumentLineItemInput[],
  totals: DocumentCalculationResult,
) {
  const amountMinor = discountAmount(totals, items);
  if (amountMinor <= 0) return true;
  return store.authorize(
    rec.workspaceId,
    rec.editedById ?? rec.createdById ?? null,
    {
      action: 'discount',
      operation: 'Recurring invoice',
      customerId: rec.customerId,
      currency: rec.currency,
      amountMinor,
      documentId: rec.id,
      documentVersion: rec.nextRunDate,
      documentTotalMinor: totals.totalMinor,
      description: rec.title,
    },
    { rec, items, totals },
    { queued: true, details: () => ({ date: rec.nextRunDate, pricing: financePricing(totals, items) }) },
  );
}
