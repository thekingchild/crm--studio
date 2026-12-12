import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, taxPolicies, taxReviewVersions, type DbClient } from '@crm-studio/db';
import { pickRates, type TaxPolicy, type TaxAction, type TaxRules, computeTaxReview, type TaxReviewRequest, type TaxReviewVersion } from '@crm-studio/shared';
import { AccountingError, type AccountingService, type AccountingWorkspace } from './accounting-service.js';

function emptyPolicy(): TaxPolicy {
  return { revision: 0, enabled: false, pending: null, approved: null, history: [] };
}
export interface TaxReviewStore {
  policy(ws: string): Promise<TaxPolicy>;
  replace(ws: string, next: TaxPolicy): Promise<boolean>;

  get(ws: string, version?: number): Promise<TaxReviewVersion | undefined>;
  append(ws: string, review: TaxReviewVersion): Promise<boolean>;
}
export class DrizzleTaxReviewStore implements TaxReviewStore {
  constructor(private db: DbClient) {}
  async policy(ws: string) {
    const [row] = await this.db.select().from(taxPolicies).where(eq(taxPolicies.workspaceId, ws));
    return row?.policy ?? emptyPolicy();
  }
  async replace(ws: string, next: TaxPolicy) {
    const values = { workspaceId: ws, revision: next.revision, policy: next };
    const written =
      next.revision === 1
        ? await this.db.insert(taxPolicies).values(values).onConflictDoNothing().returning()
        : await this.db
            .update(taxPolicies)
            .set(values)
            .where(and(eq(taxPolicies.workspaceId, ws), eq(taxPolicies.revision, next.revision - 1)))
            .returning();
    return written.length === 1;
  }
  async get(ws: string, version?: number) {
    const t = taxReviewVersions;
    const [row] = await this.db
      .select()
      .from(t)
      .where(and(eq(t.workspaceId, ws), version === undefined ? undefined : eq(t.version, version)))
      .orderBy(desc(t.version))
      .limit(1);
    return row?.snapshot;
  }
  async append(ws: string, review: TaxReviewVersion) {
    const rows = await this.db
      .insert(taxReviewVersions)
      .values({ workspaceId: ws, version: review.version, requestId: review.requestId, snapshot: review })
      .onConflictDoNothing()
      .returning({ version: taxReviewVersions.version });
    return rows.length === 1;
  }
}
export class MemoryTaxReviewStore implements TaxReviewStore {
  private policies = new Map<string, TaxPolicy>();
  async policy(ws: string) {
    return structuredClone(this.policies.get(ws) ?? emptyPolicy());
  }
  async replace(ws: string, next: TaxPolicy) {
    if ((this.policies.get(ws)?.revision ?? 0) !== next.revision - 1) return false;
    this.policies.set(ws, structuredClone(next));
    return true;
  }
  private history = new Map<string, TaxReviewVersion[]>();
  async get(ws: string, version?: number) {
    const rows = this.history.get(ws) ?? [];
    return structuredClone(rows[(version ?? rows.length) - 1]);
  }
  async append(ws: string, review: TaxReviewVersion) {
    const rows = this.history.get(ws) ?? [];
    if (review.version !== rows.length + 1 || rows.some(r => r.requestId === review.requestId)) return false;
    rows.push(structuredClone(review));
    this.history.set(ws, rows);
    return true;
  }
}

export class TaxReviews {
  constructor(
    private store: TaxReviewStore,
    private accounting: AccountingService,
  ) {}
  async policy(ws: string) {
    return this.store.policy(ws);
  }
  private async resolve(ws: AccountingWorkspace, version: number) {
    const review = await this.store.get(ws.id, version);
    if (!review) throw new AccountingError(404, 'Save a review version first');
    if (ws.defaultCurrency !== 'NGN') throw new AccountingError(409, 'Select an NGN workspace');
    await this.accounting.initializeTaxAccounts(ws);
    const chart = await this.accounting.taxReviewChart(ws);
    const vat = chart.vat.find(a => a.number === review.input.vatAccount);
    const wht = chart.wht.find(a => a.number === review.input.whtAccount);
    if (!vat || !wht) throw new AccountingError(409, 'The approved account mapping is no longer available');
    const rules: TaxRules = { version, ...pickRates(review.input), vatAccountId: vat.id, whtAccountId: wht.id };
    return { rules, author: review.createdBy };
  }
  async active(ws: AccountingWorkspace, version: number) {
    const { enabled, approved } = await this.policy(ws.id);
    if (!enabled || approved?.version !== version) throw new AccountingError(409, 'Live tax is disabled or the rule version has changed');
    if (!isDeepStrictEqual(approved, (await this.resolve(ws, version)).rules))
      throw new AccountingError(409, 'Tax account mappings changed. Request a new review.');
    return approved;
  }
  async change(ws: AccountingWorkspace, actor: string, input: TaxAction) {
    const next = await this.policy(ws.id);
    const { revision, version, action, reason } = input;
    if (next.revision !== revision) throw new AccountingError(409, 'Tax controls changed. Refresh before deciding.');
    if (action === 'submit') {
      if (next.pending || next.approved?.version === version) throw new AccountingError(409, 'Select a new version and finish any pending decision first');
      next.pending = { ...(await this.resolve(ws, version)), reason, requestedBy: actor };
    } else if (action === 'approve' || action === 'reject') {
      if (next.pending?.rules.version !== version) throw new AccountingError(409, 'This version is not awaiting approval');
      if ([next.pending.author, next.pending.requestedBy].includes(actor)) throw new AccountingError(403, 'An independent reviewer must decide');
      if (action === 'approve') {
        if (next.enabled) throw new AccountingError(409, 'Disable new tax invoices before replacing the approved version');
        if (!isDeepStrictEqual(next.pending.rules, (await this.resolve(ws, version)).rules))
          throw new AccountingError(409, 'Account mappings changed. Reject and resubmit.');
        next.approved = next.pending.rules;
      }
      next.pending = null;
    } else {
      if (next.approved?.version !== version || next.enabled === (action === 'enable'))
        throw new AccountingError(409, 'Check the approved version and current switch');
      if (action === 'enable' && !isDeepStrictEqual(next.approved, (await this.resolve(ws, version)).rules))
        throw new AccountingError(409, 'Recheck tax account mappings');
      next.enabled = action === 'enable';
    }
    next.revision++;
    next.history.push({ action, actor, version, reason, at: new Date().toISOString() });
    if (!(await this.store.replace(ws.id, next))) throw new AccountingError(409, 'Tax controls changed. Refresh before deciding.');
    return next;
  }
  async read(ws: AccountingWorkspace, version?: number) {
    const latest = await this.store.get(ws.id);
    const review = version ? await this.store.get(ws.id, version) : latest;
    if (version && !review) throw new AccountingError(404, 'Tax review not found');
    const policy = await this.policy(ws.id);
    return { policy, postingEnabled: policy.enabled, latest: latest?.version ?? 0, review: review ?? null, chart: await this.accounting.taxReviewChart(ws) };
  }
  async save(ws: AccountingWorkspace, actor: string, request: TaxReviewRequest) {
    const { baseVersion, input, requestId } = request;
    const version = baseVersion + 1;
    const replay = async () => {
      const saved = await this.store.get(ws.id, version);
      if (saved?.requestId === requestId && saved.createdBy === actor && isDeepStrictEqual(saved.input, input)) return saved;
      throw new AccountingError(409, 'Version or request ID already used. Load the latest review before saving.');
    };
    if (((await this.store.get(ws.id))?.version ?? 0) !== baseVersion) return replay();
    const chart = await this.accounting.taxReviewChart(ws);
    if (!chart.vat.some(a => a.number === input.vatAccount) || !chart.wht.some(a => a.number === input.whtAccount))
      throw new AccountingError(400, 'Select an available liability for VAT and a tax asset for withholding.');
    let result;
    try {
      result = computeTaxReview(input, chart.controls);
    } catch (err) {
      throw new AccountingError(400, err instanceof Error ? err.message : 'Invalid calculation');
    }
    const review = { version, input, requestId, result, createdBy: actor, createdAt: new Date().toISOString() };
    return (await this.store.append(ws.id, review)) ? review : replay();
  }
}
