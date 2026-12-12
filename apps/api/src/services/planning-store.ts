import {
  accountingAccounts,
  accountingBudgets,
  accountingEvents,
  accountingJournals,
  accountingSettings,
  creditNotes,
  expenses,
  invoices,
  payments,
  projects,
  teams,
  and,
  eq,
  gte,
  lte,
  gt,
  or,
  desc,
  inArray,
  isNull,
  sql,
  type DbClient,
} from '@crm-studio/db';
import { planningSum, type BudgetScope, type BudgetUnit, type BudgetVersion, type InvoiceDto, type ExpenseDto } from '@crm-studio/shared';
import type { AccountingStore, JournalRecord, AccountRecord } from './accounting-store.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { PmStore } from './pm-store.js';
import type { PaymentRepository } from './payment-repo.js';

type Journal = Pick<JournalRecord, 'id' | 'voucher' | 'postingDate' | 'lines' | 'reversalOfId'> & { projectId: string | null };
type Sources = { base?: string; pending: number; units: BudgetUnit[]; journals: Journal[]; accounts: Pick<AccountRecord, 'id' | 'accountClass'>[] };
export type CashSources = {
  base?: string;
  pending: number;
  opening: number;
  openingAccounts?: { id: string; name: string; balanceMinor: number }[];
  invoices: Pick<InvoiceDto, 'id' | 'invoiceNumber' | 'dueDate' | 'balanceDueMinor' | 'totalMinor' | 'amountPaidMinor' | 'paymentSchedule' | 'liveTax'>[];
  bills: Pick<ExpenseDto, 'id' | 'reference' | 'title' | 'dueOn' | 'vendorPayments' | 'amountMinor'>[];
};
export interface PlanningStore {
  sources(ws: string, from: string, to: string): Promise<Sources>;
  cash(ws: string, currency: string, today: string): Promise<CashSources>;
  get(ws: string, scope: BudgetScope, version?: number): Promise<BudgetVersion | undefined>;
  append(ws: string, version: BudgetVersion): Promise<boolean>;
}
const openStatuses = ['sent', 'viewed', 'overdue', 'partially_paid'];
function units(projectRows: { id: string; name: string; teamId: string | null }[], teamRows: { id: string; name: string }[]): BudgetUnit[] {
  return [
    ...projectRows.map(({ id, name, teamId }) => ({ id, name, teamId, kind: 'project' as const })),
    ...teamRows.map(({ id, name }) => ({ id, name, kind: 'department' as const, teamId: null })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

export class MemoryPlanningStore implements PlanningStore {
  private versions = new Map<string, BudgetVersion[]>();
  constructor(
    private ledger: AccountingStore,
    private pm: PmStore,
    private billing: BillingStore,
    private crm: CrmStore,
    private receipts: PaymentRepository,
  ) {}
  async get(ws: string, scope: BudgetScope, version?: number) {
    const rows = (this.versions.get(ws) ?? []).filter(v => v.month === scope.month && v.currency === scope.currency && v.basis === scope.basis);
    return structuredClone(rows[(version ?? rows.length) - 1]);
  }
  async append(ws: string, version: BudgetVersion) {
    const rows = this.versions.get(ws) ?? [];
    if (
      rows.some(
        v =>
          v.requestId === version.requestId ||
          (v.month === version.month && v.currency === version.currency && v.basis === version.basis && v.version === version.version),
      )
    )
      return false;
    rows.push(structuredClone(version));
    this.versions.set(ws, rows);
    return true;
  }
  async sources(ws: string, from: string, to: string): Promise<Sources> {
    const [state, boot, docs, costs, credits, receipts] = await Promise.all([
      this.ledger.read(ws),
      this.pm.getBootstrap(ws, ''),
      this.billing.listInvoices(ws),
      this.crm.listExpenses(ws),
      this.billing.listCreditNotes(ws),
      this.receipts.listPayments(ws),
    ]);
    const links = new Map(docs.map(i => [i.id, i.projectId]));
    for (const e of costs) links.set(e.id, e.projectId);
    for (const c of credits) links.set(c.id, links.get(c.sourceInvoiceId ?? '') ?? null);
    for (const p of receipts) links.set(p.id, links.get(p.invoiceId) ?? null);
    return {
      base: state.settings?.currency,
      pending: [...state.events.values()].filter(e => !e.processedAt && e.postingDate <= to).length,
      units: units(boot.projects, boot.teams),
      accounts: [...state.accounts.values()],
      journals: [...state.journals.values()]
        .filter(j => j.status === 'posted' && j.postingDate >= from && j.postingDate <= to)
        .map(j => ({ ...j, projectId: links.get(j.sourceId ?? '') ?? null })),
    };
  }
  async cash(ws: string, currency: string, today: string): Promise<CashSources> {
    const [state, docs, costs] = await Promise.all([this.ledger.read(ws), this.billing.listInvoices(ws), this.crm.listExpenses(ws)]);
    const balances = new Map(
      [...state.accounts.values()]
        .filter(a => a.systemKey === 'cash' || a.systemKey === 'bank' || state.settings?.channelMap?.bankIds.includes(a.id))
        .map(a => [a.id, { id: a.id, name: a.number + ' · ' + a.name, balanceMinor: 0 }]),
    );
    let opening = 0;
    for (const j of state.journals.values())
      if (j.status === 'posted' && j.postingDate <= today)
        for (const line of j.lines) {
          const account = balances.get(line.accountId);
          if (account) {
            account.balanceMinor = planningSum(account.balanceMinor, line.debitMinor, -line.creditMinor);
            opening = planningSum(opening, line.debitMinor, -line.creditMinor);
          }
        }
    return {
      base: state.settings?.currency,
      opening,
      openingAccounts: [...balances.values()].sort((a, b) => a.name.localeCompare(b.name)),
      pending: [...state.events.values()].filter(e => !e.processedAt && e.postingDate <= today).length,
      invoices: docs.filter(i => i.currency === currency && openStatuses.includes(i.status) && i.balanceDueMinor > 0),
      bills: costs.filter(e => e.currency === currency && e.status === 'approved' && e.paymentMode === 'accounts_payable'),
    };
  }
}

const readOnly = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
async function ledgerInfo(db: Pick<DbClient, 'select'>, ws: string, to: string) {
  const [settings] = await db.select({ currency: accountingSettings.currency }).from(accountingSettings).where(eq(accountingSettings.workspaceId, ws));
  const [pending] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(accountingEvents)
    .where(and(eq(accountingEvents.workspaceId, ws), isNull(accountingEvents.processedAt), lte(accountingEvents.postingDate, to)));
  return { base: settings?.currency, pending: pending?.count ?? 0 };
}
export class DrizzlePlanningStore implements PlanningStore {
  constructor(private db: DbClient) {}
  async get(ws: string, scope: BudgetScope, version?: number) {
    const t = accountingBudgets;
    const [row] = await this.db
      .select({ snapshot: t.snapshot })
      .from(t)
      .where(
        and(
          eq(t.workspaceId, ws),
          eq(t.month, scope.month),
          eq(t.currency, scope.currency),
          eq(t.basis, scope.basis),
          version === undefined ? undefined : eq(t.version, version),
        ),
      )
      .orderBy(desc(t.version))
      .limit(1);
    return row?.snapshot;
  }
  async append(ws: string, snapshot: BudgetVersion) {
    const { month, currency, basis, version, requestId } = snapshot;
    const result = await this.db
      .insert(accountingBudgets)
      .values({ workspaceId: ws, month, currency, basis, version, requestId, snapshot })
      .onConflictDoNothing()
      .returning({ version: accountingBudgets.version });
    return result.length === 1;
  }
  async sources(ws: string, from: string, to: string): Promise<Sources> {
    return this.db.transaction(async db => {
      const j = accountingJournals;
      const projectRows = await db.select({ id: projects.id, name: projects.name, teamId: projects.teamId }).from(projects).where(eq(projects.workspaceId, ws));
      const teamRows = await db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.workspaceId, ws));
      const accounts = await db
        .select({ id: accountingAccounts.id, accountClass: accountingAccounts.accountClass })
        .from(accountingAccounts)
        .where(eq(accountingAccounts.workspaceId, ws));
      const journals = await db
        .select({
          id: j.id,
          voucher: j.voucher,
          postingDate: j.postingDate,
          reversalOfId: j.reversalOfId,
          lines: j.lines,
          projectId: sql<string | null>`coalesce(${invoices.projectId},${expenses.projectId})`,
        })
        .from(j)
        .leftJoin(creditNotes, and(eq(creditNotes.workspaceId, ws), eq(j.sourceType, 'credit_note'), eq(j.sourceId, creditNotes.id)))
        .leftJoin(payments, and(eq(payments.workspaceId, ws), eq(j.sourceType, 'payment'), eq(j.sourceId, payments.id)))
        .leftJoin(
          invoices,
          and(
            eq(invoices.workspaceId, ws),
            or(
              and(eq(j.sourceType, 'invoice'), eq(j.sourceId, invoices.id)),
              eq(invoices.id, creditNotes.sourceInvoiceId),
              eq(invoices.id, payments.invoiceId),
            ),
          ),
        )
        .leftJoin(expenses, and(eq(expenses.workspaceId, ws), eq(j.sourceType, 'expense'), eq(j.sourceId, expenses.id)))
        .where(and(eq(j.workspaceId, ws), eq(j.status, 'posted'), gte(j.postingDate, from), lte(j.postingDate, to)));
      return { ...(await ledgerInfo(db, ws, to)), units: units(projectRows, teamRows), accounts, journals };
    }, readOnly);
  }
  async cash(ws: string, currency: string, today: string): Promise<CashSources> {
    return this.db.transaction(async db => {
      const i = invoices,
        e = expenses;
      const docs = await db
        .select({
          id: i.id,
          invoiceNumber: i.invoiceNumber,
          dueDate: i.dueDate,
          balanceDueMinor: i.balanceDueMinor,
          totalMinor: i.totalMinor,
          amountPaidMinor: i.amountPaidMinor,
          paymentSchedule: i.paymentScheduleJson,
          liveTax: i.liveTax,
        })
        .from(i)
        .where(and(eq(i.workspaceId, ws), eq(i.currency, currency), inArray(i.status, openStatuses), gt(i.balanceDueMinor, 0)));
      const bills = await db
        .select({ id: e.id, reference: e.reference, title: e.title, dueOn: e.dueOn, vendorPayments: e.vendorPayments, amountMinor: e.amountMinor })
        .from(e)
        .where(and(eq(e.workspaceId, ws), eq(e.currency, currency), eq(e.status, 'approved'), eq(e.paymentMode, 'accounts_payable')));
      const rows = await db.execute<{ id: string; name: string; amount: string }>(sql`
      with balances as (
        select (line->>'accountId')::uuid as id,sum((line->>'debitMinor')::bigint-(line->>'creditMinor')::bigint) as amount
        from accounting_journals j cross join lateral jsonb_array_elements(j.lines) line
        where j.workspace_id=${ws}::uuid and j.status='posted' and j.posting_date<=${today}::date group by 1
      )
      select a.id,a.number||' · '||a.name as name,coalesce(b.amount,0)::text as amount
      from accounting_accounts a left join balances b on b.id=a.id join accounting_settings s on s.workspace_id=a.workspace_id
      where a.workspace_id=${ws}::uuid and (a.system_key in ('cash','bank') or (s.channel_map->'bankIds') ? a.id::text) order by a.number`);
      const openingAccounts = rows.map(({ id, name, amount }) => ({ id, name, balanceMinor: planningSum(Number(amount)) }));
      return {
        ...(await ledgerInfo(db, ws, today)),
        openingAccounts,
        opening: openingAccounts.reduce((v, r) => planningSum(v, r.balanceMinor), 0),
        invoices: docs,
        bills,
      };
    }, readOnly);
  }
}
