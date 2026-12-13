import { recordAccess } from '../services/record-access.js';
import {
  computeDocumentTotals,
  contributesToMrr,
  convertMinorUnits,
  hasAnyPermission,
  hasPermission,
  TASK_PRIORITY_META,
  TASK_STATUS_META,
  type AuthSessionPayload,
  type DashboardRangeKey,
  type DashboardSectionKey,
  type Permission,
  type StaffDashboardActionItem,
  type StaffDashboardCampaignsSection,
  type StaffDashboardCrmSection,
  type StaffDashboardEngagementSection,
  type StaffDashboardFinanceSection,
  type StaffDashboardHelpdeskSection,
  type StaffDashboardProjectsSection,
  type StaffDashboardSummaryDto,
} from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import type { CampaignStore } from './campaign-store.js';
import type { CrmStore } from './crm-store.js';
import type { EngagementStore } from './engagement-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { PaymentService } from './payment-service.js';
import type { PmStore } from './pm-store.js';
import type { SecurityAccessService } from './security-access-service.js';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_SECTIONS = new Set<DashboardSectionKey>(['finance', 'crm', 'engagement', 'projects', 'helpdesk', 'campaigns']);

export class DashboardError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface ResolvedDashboardRange {
  key: DashboardRangeKey;
  label: string;
  from: string;
  to: string;
  isAllTime: boolean;
}

function isValidCalendarDate(iso: string): boolean {
  if (!ISO_DATE_RE.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

function diffDaysUtc(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

export function resolveRange(opts?: string | { range?: string; from?: string; to?: string }): ResolvedDashboardRange {
  const rawRange = typeof opts === 'string' ? opts : opts?.range;
  const rawFrom = typeof opts === 'object' ? opts?.from?.trim() : undefined;
  const rawTo = typeof opts === 'object' ? opts?.to?.trim() : undefined;

  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  if (rawRange === 'custom' || (rawFrom && rawTo && !rawRange)) {
    if (!rawFrom || !rawTo || !isValidCalendarDate(rawFrom) || !isValidCalendarDate(rawTo)) {
      throw new DashboardError(400, 'INVALID_DATE_RANGE', 'Custom date range requires valid YYYY-MM-DD from and to dates.');
    }
    if (rawFrom > rawTo) {
      throw new DashboardError(400, 'INVALID_DATE_RANGE', 'Start date (from) must be on or before end date (to).');
    }
    return {
      key: 'custom',
      label: `${rawFrom} → ${rawTo}`,
      from: rawFrom,
      to: rawTo,
      isAllTime: false,
    };
  }

  if (rawRange === '7d') {
    const start = new Date(now.getTime() - 6 * 86_400_000);
    return { key: '7d', label: 'Last 7 days', from: start.toISOString().slice(0, 10), to: today, isAllTime: false };
  }
  if (rawRange === '30d') {
    const start = new Date(now.getTime() - 29 * 86_400_000);
    return { key: '30d', label: 'Last 30 days', from: start.toISOString().slice(0, 10), to: today, isAllTime: false };
  }
  if (rawRange === 'mtd') {
    return { key: 'mtd', label: 'Month to date', from: `${today.slice(0, 7)}-01`, to: today, isAllTime: false };
  }
  if (rawRange === 'ytd') {
    return {
      key: 'ytd',
      label: 'Year to date',
      from: `${today.slice(0, 4)}-01-01`,
      to: today,
      isAllTime: false,
    };
  }
  if (rawRange === '12m') {
    const start = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth() + 1, 1));
    return { key: '12m', label: 'Last 12 months', from: start.toISOString().slice(0, 10), to: today, isAllTime: false };
  }
  if (rawRange === 'all') {
    return { key: 'all', label: 'All time', from: '1970-01-01', to: today, isAllTime: true };
  }

  const start = new Date(now.getTime() - 89 * 86_400_000);
  return { key: '90d', label: 'Last 90 days', from: start.toISOString().slice(0, 10), to: today, isAllTime: false };
}

function inRange(dateIso: string | null | undefined, range: { from: string; to: string; isAllTime?: boolean }): boolean {
  if (range.isAllTime) return true;
  if (!dateIso) return false;
  const day = dateIso.slice(0, 10);
  return day >= range.from && day <= range.to;
}

function normalizeToMrrMinor(cycleMinor: number, frequency: string, intervalCount: number): number {
  const step = Math.max(1, intervalCount || 1);
  if (frequency === 'weekly') return Math.round((cycleMinor * 52) / (12 * step));
  if (frequency === 'biweekly') return Math.round((cycleMinor * 26) / (12 * step));
  if (frequency === 'quarterly') return Math.round(cycleMinor / (3 * step));
  if (frequency === 'yearly') return Math.round(cycleMinor / (12 * step));
  return Math.round(cycleMinor / step);
}

export class DashboardService {
  constructor(
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    private readonly engagementStore: EngagementStore,
    private readonly helpdeskStore: HelpdeskStore,
    private readonly securityService?: SecurityAccessService,
    private readonly campaignStore?: CampaignStore,
  ) {}

  async getStaffDashboard(
    auth: AuthSessionPayload,
    rawInput?: string | { range?: string; from?: string; to?: string; section?: string },
  ): Promise<StaffDashboardSummaryDto> {
    const range = resolveRange(rawInput);
    const rawSection = typeof rawInput === 'object' ? rawInput?.section?.trim() : undefined;
    const onlySection = rawSection && VALID_SECTIONS.has(rawSection as DashboardSectionKey) ? (rawSection as DashboardSectionKey) : null;

    const wsId = auth.workspace.id;
    const perms = recordAccess(wsId) ? auth.user.role.permissions.filter(p => p === 'customers:read') : auth.user.role.permissions;
    const isOwner = auth.user.role.key === 'owner';
    const can = (p: Permission) => isOwner || hasPermission(perms, p);
    const canAny = (list: Permission[]) => isOwner || hasAnyPermission(perms, list);

    const showFinance = canAny(['invoices:read', 'payments:read', 'expenses:read']);
    const showCrm = canAny(['customers:read', 'leads:read']);
    const showEngagement = canAny(['proposals:read', 'estimates:read', 'contracts:read']);
    const showProjects = canAny(['projects:read', 'tasks:read']);
    const showHelpdesk = can('tickets:read');
    const showCampaigns = Boolean(this.campaignStore) && can('campaigns:read');

    const wantFinance = showFinance && (!onlySection || onlySection === 'finance');
    const wantCrm = showCrm && (!onlySection || onlySection === 'crm');
    const wantEngagement = showEngagement && (!onlySection || onlySection === 'engagement');
    const wantProjects = showProjects && (!onlySection || onlySection === 'projects');
    const wantHelpdesk = showHelpdesk && (!onlySection || onlySection === 'helpdesk');
    const wantCampaigns = showCampaigns && (!onlySection || onlySection === 'campaigns');

    const [currencies, boot, customers] = await Promise.all([
      this.billingStore.listCurrencies(wsId).catch(() => []),
      this.pmStore.getBootstrap(wsId, auth.user.id),
      can('customers:read') && (wantFinance || wantCrm || wantEngagement || wantHelpdesk) ? this.crmStore.listCustomers(wsId) : Promise.resolve([]),
    ]);

    const currency = (boot.workspace.defaultCurrency || auth.workspace.defaultCurrency || 'NGN').toUpperCase();
    const rateMap = new Map<string, number>();
    for (const c of currencies) {
      if (c.code && c.exchangeRateMicros > 0) rateMap.set(c.code.toUpperCase(), c.exchangeRateMicros);
    }
    const baseRate = rateMap.get(currency) ?? 1_000_000;
    const toBaseMinor = (minor: number, src?: string | null): number => {
      const code = (src || currency).toUpperCase();
      if (code === currency || minor === 0) return minor;
      const srcRate = rateMap.get(code);
      if (!srcRate || srcRate <= 0) return minor;
      return convertMinorUnits(minor, srcRate, baseRate);
    };

    const custMap = new Map(customers.map(c => [c.id, c.companyName]));
    const todayStr = new Date().toISOString().slice(0, 10);
    const actionCenter: StaffDashboardActionItem[] = [];

    // Fetch permitted module slices in parallel
    const [finance, crm, engagement, projects, helpdesk, campaigns] = await Promise.all([
      wantFinance
        ? this.buildFinanceSection(wsId, range, currency, toBaseMinor, custMap, todayStr, can, actionCenter, onlySection === 'finance')
        : Promise.resolve(undefined),
      wantCrm ? this.buildCrmSection(wsId, range, toBaseMinor, customers, can, actionCenter) : Promise.resolve(undefined),
      wantEngagement ? this.buildEngagementSection(wsId, range, currency, toBaseMinor, custMap, todayStr, can, actionCenter) : Promise.resolve(undefined),
      wantProjects ? this.buildProjectsSection(wsId, auth.user.id, range, boot, todayStr, actionCenter, can) : Promise.resolve(undefined),
      wantHelpdesk ? this.buildHelpdeskSection(wsId, range, custMap, actionCenter) : Promise.resolve(undefined),
      wantCampaigns ? this.buildCampaignsSection(wsId, range) : Promise.resolve(undefined),
    ]);

    const severityRank = { danger: 0, warning: 1, info: 2, success: 3 };
    actionCenter.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

    return {
      range: { key: range.key, label: range.label, from: range.from, to: range.to },
      currency,
      generatedAt: new Date().toISOString(),
      modules: {
        finance: showFinance,
        crm: showCrm,
        engagement: showEngagement,
        projects: showProjects,
        helpdesk: showHelpdesk,
        campaigns: showCampaigns,
      },
      actionCenter: actionCenter.slice(0, 6),
      ...(finance ? { finance } : {}),
      ...(crm ? { crm } : {}),
      ...(engagement ? { engagement } : {}),
      ...(projects ? { projects } : {}),
      ...(helpdesk ? { helpdesk } : {}),
      ...(campaigns ? { campaigns } : {}),
    };
  }

  private buildCashflowBuckets(range: ResolvedDashboardRange): Array<{
    key: string;
    label: string;
    match: (dayIso: string) => boolean;
  }> {
    const spanDays = range.isAllTime ? 365 : diffDaysUtc(range.from, range.to) + 1;
    if (spanDays <= 14) {
      const [y, m, d] = range.from.split('-').map(Number);
      const out: Array<{ key: string; label: string; match: (dayIso: string) => boolean }> = [];
      for (let i = 0; i < spanDays; i++) {
        const dt = new Date(Date.UTC(y!, m! - 1, d! + i));
        const iso = dt.toISOString().slice(0, 10);
        const lbl = `${MONTH_NAMES[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
        out.push({ key: iso, label: lbl, match: dayIso => dayIso.slice(0, 10) === iso });
      }
      return out;
    }

    if (spanDays <= 45 || range.key === '90d') {
      // Keep six points for the 90-day preset, each covering exactly 15 days.
      const days = range.key === '90d' ? 15 : 7;
      const [y, m, d] = range.from.split('-').map(Number);
      const out: Array<{ key: string; label: string; match: (dayIso: string) => boolean }> = [];
      for (let i = 0; i < spanDays; i += days) {
        const startDt = new Date(Date.UTC(y!, m! - 1, d! + i));
        const endDt = new Date(Date.UTC(y!, m! - 1, Math.min(d! + spanDays - 1, d! + i + days - 1)));
        const startIso = startDt.toISOString().slice(0, 10);
        const endIso = endDt.toISOString().slice(0, 10);
        const lbl = `${MONTH_NAMES[startDt.getUTCMonth()]} ${startDt.getUTCDate()}`;
        out.push({ key: startIso, label: lbl, match: dayIso => dayIso.slice(0, 10) >= startIso && dayIso.slice(0, 10) <= endIso });
      }
      return out;
    }

    // Keep long histories bounded without silently dropping the earlier amounts.
    const first = new Date(range.from);
    const last = new Date(range.to);
    const months = (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1;
    const count = range.isAllTime ? 12 : Math.min(months, 24);
    const [toY, toM] = range.to.split('-').map(Number);
    const out: Array<{ key: string; label: string; match: (dayIso: string) => boolean }> = [];
    if (months > count) {
      const earliest = new Date(Date.UTC(toY!, toM! - count, 1)).toISOString().slice(0, 7);
      out.push({ key: 'earlier', label: 'Earlier', match: dayIso => dayIso.slice(0, 7) < earliest });
    }
    for (let offset = count - 1; offset >= 0; offset--) {
      const dt = new Date(Date.UTC(toY!, toM! - 1 - offset, 1));
      const ym = dt.toISOString().slice(0, 7);
      const mm = dt.getUTCMonth();
      out.push({
        key: ym,
        label: count > 12 ? ym : (MONTH_NAMES[mm] ?? ym),
        match: dayIso => dayIso.slice(0, 7) === ym,
      });
    }
    return out;
  }

  private async buildFinanceSection(
    wsId: string,
    range: ResolvedDashboardRange,
    currency: string,
    toBaseMinor: (minor: number, src?: string | null) => number,
    custMap: Map<string, string>,
    todayStr: string,
    can: (p: Permission) => boolean,
    actionCenter: StaffDashboardActionItem[],
    filterDueDates: boolean,
  ): Promise<StaffDashboardFinanceSection> {
    const canInv = can('invoices:read');
    const canPay = can('payments:read');
    const canExp = can('expenses:read');

    const [invoices, payments, expenses, recurring, taxRates] = await Promise.all([
      canInv ? this.billingStore.listInvoices(wsId) : Promise.resolve([]),
      canPay ? this.paymentService.listPayments(wsId) : Promise.resolve([]),
      canExp ? this.crmStore.listExpenses(wsId) : Promise.resolve([]),
      canInv ? this.billingStore.listRecurringInvoices(wsId) : Promise.resolve([]),
      canInv ? this.billingStore.listTaxRates(wsId) : Promise.resolve([]),
    ]);

    const buckets = this.buildCashflowBuckets(range).map(b => ({
      ...b,
      invoicedMinor: 0,
      collectedMinor: 0,
      expensesMinor: 0,
    }));

    let invoicedMinor = 0;
    let outstandingArMinor = 0;
    let overdueArMinor = 0;
    let overdueCount = 0;

    const invStatusBuckets = new Map<string, { count: number; amountMinor: number }>();

    for (const inv of invoices) {
      if (inv.status === 'void') continue;
      const totalBase = toBaseMinor(inv.totalMinor, inv.currency);
      const balBase = toBaseMinor(inv.balanceDueMinor, inv.currency);

      if (inv.status !== 'draft') {
        if (inRange(inv.issueDate, range)) {
          invoicedMinor += totalBase;
          const b = buckets.find(bk => bk.match(inv.issueDate));
          if (b) b.invoicedMinor += totalBase;
        }
      }

      if (inv.status !== 'draft' && inv.balanceDueMinor > 0) {
        outstandingArMinor += balBase;
        if (inv.dueDate < todayStr) {
          overdueArMinor += balBase;
          overdueCount += 1;
        }
      }

      if (inRange(inv.issueDate, range)) {
        const statusKey =
          inv.status === 'draft' ? 'draft' : inv.balanceDueMinor > 0 && inv.dueDate < todayStr ? 'overdue' : inv.status === 'viewed' ? 'sent' : inv.status;
        const sb = invStatusBuckets.get(statusKey) ?? { count: 0, amountMinor: 0 };
        sb.count += 1;
        sb.amountMinor += totalBase;
        invStatusBuckets.set(statusKey, sb);
      }
    }

    let netCollectedMinor = 0;
    for (const p of payments) {
      if (!['succeeded', 'refunded', 'partially_refunded'].includes(p.status)) continue;
      const net = Math.max(0, toBaseMinor(p.amountMinor - p.refundedMinor, p.currency));
      if (inRange(p.paymentDate, range)) {
        netCollectedMinor += net;
        const b = buckets.find(bk => bk.match(p.paymentDate));
        if (b) b.collectedMinor += net;
      }
    }

    let expensesMinor = 0;
    for (const exp of expenses) {
      const amt = toBaseMinor(exp.amountMinor, exp.currency);
      if (inRange(exp.expenseDate, range)) {
        expensesMinor += amt;
        const b = buckets.find(bk => bk.match(exp.expenseDate));
        if (b) b.expensesMinor += amt;
      }
    }

    const taxLookup = new Map(taxRates.map(t => [t.id, t]));
    let mrrMinor = 0;
    const mrrDate = new Date().toISOString().slice(0, 10);
    for (const rec of recurring) {
      if (!contributesToMrr(rec, mrrDate)) continue;
      const calc = computeDocumentTotals({
        items: rec.items.map(it => ({
          quantity: it.quantity,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps ?? 0,
          isSelected: it.isSelected ?? true,
          taxes: (it.taxRateIds ?? [])
            .map(id => taxLookup.get(id))
            .filter((t): t is NonNullable<typeof t> => Boolean(t))
            .map(t => ({
              id: t.id,
              name: t.name,
              rateBps: t.rateBps,
              isCompound: t.taxType === 'compound',
              isWithholding: t.taxType === 'withholding',
            })),
        })),
        discountType: rec.discountType,
        discountValue: rec.discountValue,
        discountTiming: rec.discountTiming,
        adjustmentMinor: rec.adjustmentMinor,
      });
      mrrMinor += normalizeToMrrMinor(toBaseMinor(calc.totalMinor, rec.currency), rec.frequency, rec.intervalCount);
    }

    const statusMeta: Record<string, { label: string; color: string }> = {
      paid: { label: 'Paid', color: 'var(--green)' },
      partially_paid: { label: 'Partial', color: 'var(--blue)' },
      sent: { label: 'Sent', color: 'var(--accent)' },
      overdue: { label: 'Overdue', color: 'var(--red)' },
      draft: { label: 'Draft', color: 'var(--gray)' },
    };

    const upcomingDueInvoices = invoices
      .filter(i => i.status !== 'draft' && i.status !== 'void' && i.balanceDueMinor > 0 && (!filterDueDates || inRange(i.dueDate, range)))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 5)
      .map(i => ({
        id: i.id,
        invoiceNumber: i.invoiceNumber,
        customerName: i.customerName || custMap.get(i.customerId) || 'Customer',
        dueDate: i.dueDate,
        status: i.status,
        currency: i.currency,
        balanceDueMinor: i.balanceDueMinor,
        isOverdue: i.dueDate < todayStr,
      }));

    const recentPayments = payments
      .filter(p => inRange(p.paymentDate, range))
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))
      .slice(0, 5)
      .map(p => ({
        id: p.id,
        reference: p.receiptNumber || p.reference || p.id.slice(0, 8),
        customerName: custMap.get(p.customerId) || 'Customer',
        paymentDate: p.paymentDate,
        method: p.provider || p.method,
        currency: p.currency,
        amountMinor: p.amountMinor,
        status: p.status,
      }));

    if (overdueCount > 0 && can('invoices:read')) {
      actionCenter.push({
        id: 'finance-overdue-invoices',
        severity: 'danger',
        category: 'billing',
        title: `${overdueCount} overdue invoice${overdueCount === 1 ? '' : 's'}`,
        subtitle: `Follow up on unpaid receivables (${currency})`,
        route: 'invoices',
      });
    }

    const pendingOfflineProofs = payments.filter(p => p.status === 'pending_verification').length;
    if (pendingOfflineProofs > 0 && can('payments:approve')) {
      actionCenter.push({
        id: 'finance-pending-proofs',
        severity: 'warning',
        category: 'billing',
        title: `${pendingOfflineProofs} offline payment proof${pendingOfflineProofs === 1 ? '' : 's'} awaiting approval`,
        subtitle: 'Verify transfer proofs to mark invoices paid',
        route: 'payments',
      });
    }

    const collectionRatePct = invoicedMinor > 0 ? Math.min(100, Math.round((netCollectedMinor / invoicedMinor) * 100)) : 0;

    return {
      netCollectedMinor,
      invoicedMinor,
      outstandingArMinor,
      overdueArMinor,
      overdueCount,
      mrrMinor,
      expensesMinor,
      netProfitMinor: netCollectedMinor - expensesMinor,
      collectionRatePct,
      monthlyCashflow: buckets.map(b => ({
        month: b.key,
        label: b.label,
        invoicedMinor: b.invoicedMinor,
        collectedMinor: b.collectedMinor,
        expensesMinor: b.expensesMinor,
      })),
      invoiceStatusBreakdown: Array.from(invStatusBuckets.entries()).map(([status, b]) => ({
        status,
        label: statusMeta[status]?.label ?? status,
        count: b.count,
        amountMinor: b.amountMinor,
        color: statusMeta[status]?.color ?? 'var(--gray)',
      })),
      upcomingDueInvoices,
      recentPayments,
    };
  }

  private async buildCrmSection(
    wsId: string,
    range: ResolvedDashboardRange,
    toBaseMinor: (minor: number, src?: string | null) => number,
    customers: Awaited<ReturnType<CrmStore['listCustomers']>>,
    can: (p: Permission) => boolean,
    actionCenter: StaffDashboardActionItem[],
  ): Promise<StaffDashboardCrmSection> {
    const [pipeline, pendingRegs] = await Promise.all([
      can('leads:read') ? this.crmStore.getPipelineBootstrap(wsId).catch(() => null) : Promise.resolve(null),
      can('client_registrations:manage') && this.securityService
        ? this.securityService.listClientRegistrations(wsId, 'pending').catch(() => [])
        : Promise.resolve([]),
    ]);

    const stages = pipeline?.stages ?? [];
    const allLeads = pipeline?.leads ?? [];
    const leadsInRange = allLeads.filter(l => inRange(l.createdAt, range));
    const stageMap = new Map(stages.map(s => [s.id, s]));

    const openLeads = leadsInRange.filter(l => l.status === 'open');
    const wonLeadsInRange = leadsInRange.filter(l => l.status === 'won');
    const closedInRange = leadsInRange.filter(l => l.status === 'won' || l.status === 'lost');
    const winRatePct = closedInRange.length > 0 ? Math.round((wonLeadsInRange.length / closedInRange.length) * 100) : 0;

    let pipelineValueMinor = 0;
    let weightedPipelineMinor = 0;

    const pipelineStages = stages
      .filter(s => !s.isLost)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(s => {
        const stageLeads = leadsInRange.filter(l => l.stageId === s.id && l.status !== 'lost');
        const valueMinor = stageLeads.reduce((sum, l) => sum + toBaseMinor(l.valueMinor, l.currency), 0);
        const weightedMinor = Math.round((valueMinor * s.probability) / 100);
        if (!s.isWon) {
          pipelineValueMinor += valueMinor;
          weightedPipelineMinor += weightedMinor;
        }
        return {
          id: s.id,
          name: s.name,
          color: s.color || 'var(--accent)',
          probability: s.probability,
          count: stageLeads.length,
          valueMinor,
          weightedMinor,
        };
      });

    const recentLeads = openLeads
      .sort((a, b) => (a.nextFollowUpAt ?? '9999-12-31').localeCompare(b.nextFollowUpAt ?? '9999-12-31'))
      .slice(0, 5)
      .map(l => {
        const st = stageMap.get(l.stageId);
        return {
          id: l.id,
          name: l.name,
          company: l.company,
          stageName: st?.name ?? 'Lead',
          stageColor: st?.color ?? 'var(--accent)',
          valueMinor: l.valueMinor,
          currency: l.currency,
          nextFollowUpAt: l.nextFollowUpAt,
        };
      });

    if (pendingRegs.length > 0) {
      actionCenter.push({
        id: 'crm-pending-client-regs',
        severity: 'warning',
        category: 'crm',
        title: `${pendingRegs.length} client registration${pendingRegs.length === 1 ? '' : 's'} pending approval`,
        subtitle: 'Review new client portal applications',
        route: 'settings',
        routeParams: { section: 'access' },
      });
    }

    return {
      totalCustomers: customers.length,
      activeCustomers: customers.filter(c => c.status === 'active').length,
      newCustomersInRange: customers.filter(c => inRange(c.joinedDate || c.createdAt, range)).length,
      openLeadsCount: openLeads.length,
      wonLeadsInRange: wonLeadsInRange.length,
      pipelineValueMinor,
      weightedPipelineMinor,
      winRatePct,
      pendingClientRegistrations: pendingRegs.length,
      pipelineStages,
      recentLeads,
    };
  }

  private async buildEngagementSection(
    wsId: string,
    range: ResolvedDashboardRange,
    currency: string,
    toBaseMinor: (minor: number, src?: string | null) => number,
    custMap: Map<string, string>,
    todayStr: string,
    can: (p: Permission) => boolean,
    actionCenter: StaffDashboardActionItem[],
  ): Promise<StaffDashboardEngagementSection> {
    const [proposals, estimates, contracts] = await Promise.all([
      can('proposals:read') ? this.engagementStore.listProposals(wsId) : Promise.resolve([]),
      can('estimates:read') ? this.billingStore.listEstimates(wsId) : Promise.resolve([]),
      can('contracts:read') ? this.engagementStore.listContracts(wsId) : Promise.resolve([]),
    ]);

    const openProposalsList = proposals.filter(p => ['sent', 'viewed'].includes(p.status) && inRange(p.issueDate, range));
    const acceptedProposalsInRange = proposals.filter(p => p.status === 'accepted' && inRange(p.acceptedAt, range)).length;
    const proposalValueMinor = openProposalsList.reduce((sum, p) => sum + toBaseMinor(p.totalMinor, p.currency), 0);
    const openEstimates = estimates.filter(e => ['sent', 'viewed'].includes(e.status) && inRange(e.issueDate, range)).length;
    const activeContracts = contracts.filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status)).length;

    const in30Days = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const expiringContractsCount = contracts.filter(
      c => c.status === 'expiring_soon' || (['signed', 'active'].includes(c.status) && c.endDate && c.endDate >= todayStr && c.endDate <= in30Days),
    ).length;
    const pendingSignatures = contracts.filter(c => ['sent', 'viewed'].includes(c.status) && inRange(c.startDate || c.createdAt, range)).length;

    if (expiringContractsCount > 0 && can('contracts:read')) {
      actionCenter.push({
        id: 'engagement-expiring-contracts',
        severity: 'warning',
        category: 'engagement',
        title: `${expiringContractsCount} contract${expiringContractsCount === 1 ? '' : 's'} expiring within 30 days`,
        subtitle: 'Prepare renewals or reach out to stakeholders',
        route: 'contracts',
      });
    }

    const recentDocuments: StaffDashboardEngagementSection['recentDocuments'] = [
      ...openProposalsList.slice(0, 3).map(p => ({
        id: p.id,
        kind: 'proposal' as const,
        number: p.proposalNumber,
        title: p.title,
        customerName: p.customerName || custMap.get(p.customerId) || 'Customer',
        status: p.status,
        amountMinor: p.totalMinor,
        currency: p.currency,
        dueOrExpiryDate: p.expiryDate,
      })),
      ...contracts
        .filter(c => ['sent', 'viewed', 'expiring_soon'].includes(c.status) && inRange(c.startDate || c.createdAt, range))
        .slice(0, 3)
        .map(c => ({
          id: c.id,
          kind: 'contract' as const,
          number: c.contractNumber,
          title: c.title,
          customerName: c.customerName || custMap.get(c.customerId) || 'Customer',
          status: c.status,
          amountMinor: null,
          currency,
          dueOrExpiryDate: c.endDate,
        })),
      ...estimates
        .filter(e => ['sent', 'viewed'].includes(e.status) && inRange(e.issueDate, range))
        .slice(0, 2)
        .map(e => ({
          id: e.id,
          kind: 'estimate' as const,
          number: e.estimateNumber,
          title: e.estimateNumber,
          customerName: e.customerName || custMap.get(e.customerId) || 'Customer',
          status: e.status,
          amountMinor: e.totalMinor,
          currency: e.currency,
          dueOrExpiryDate: e.expiryDate,
        })),
    ].slice(0, 6);

    return {
      openProposals: openProposalsList.length,
      acceptedProposalsInRange,
      proposalValueMinor,
      openEstimates,
      activeContracts,
      expiringContractsCount,
      pendingSignatures,
      recentDocuments,
    };
  }

  private async buildProjectsSection(
    wsId: string,
    userId: string,
    range: ResolvedDashboardRange,
    boot: Awaited<ReturnType<PmStore['getBootstrap']>>,
    todayStr: string,
    actionCenter: StaffDashboardActionItem[],
    can: (p: Permission) => boolean,
  ): Promise<StaffDashboardProjectsSection> {
    const activeProjects = can('projects:read') ? boot.projects.filter(p => !p.isArchived) : [];
    const activeTasks = can('tasks:read') ? boot.tasks.filter(t => !t.isArchived) : [];
    const tasksInRange = activeTasks.filter(t => inRange(t.updatedAt || t.createdAt, range));
    const projectMap = new Map(activeProjects.map(p => [p.id, p]));

    const timeEntries = can('projects:read') ? await this.crmStore.listTimeEntries(wsId).catch(() => []) : [];
    const billableMinutes = timeEntries.filter(te => te.isBillable && inRange(te.startedAt, range)).reduce((sum, te) => sum + te.durationMinutes, 0);

    const openTasks = activeTasks.filter(t => t.status !== 'done');
    const myOpenTasks = openTasks.filter(t => t.assigneeId === userId);
    const overdueTasks = openTasks.filter(t => t.dueDate && t.dueDate.slice(0, 10) < todayStr);
    const myOverdueTasks = myOpenTasks.filter(t => t.dueDate && t.dueDate.slice(0, 10) < todayStr);
    const completedInRange = activeTasks.filter(t => t.status === 'done' && inRange(t.updatedAt, range)).length;
    const totalDoneInRange = tasksInRange.filter(t => t.status === 'done').length;

    const statusCounts = new Map<string, number>();
    const priorityCounts = new Map<string, number>();
    for (const t of tasksInRange) {
      statusCounts.set(t.status, (statusCounts.get(t.status) ?? 0) + 1);
      if (t.status !== 'done') {
        priorityCounts.set(t.priority, (priorityCounts.get(t.priority) ?? 0) + 1);
      }
    }

    const priorityColors: Record<string, string> = {
      urgent: 'var(--red)',
      high: 'var(--orange)',
      medium: 'var(--amber)',
      low: 'var(--blue)',
      none: 'var(--gray)',
    };

    const projectHealth = activeProjects.slice(0, 6).map(p => {
      const pts = activeTasks.filter(t => t.projectId === p.id);
      const done = pts.filter(t => t.status === 'done').length;
      const overdue = pts.filter(t => t.status !== 'done' && t.dueDate && t.dueDate.slice(0, 10) < todayStr).length;
      return {
        id: p.id,
        key: p.key,
        name: p.name,
        color: p.color,
        icon: p.icon,
        status: p.status,
        dueDate: p.dueDate,
        totalTasks: pts.length,
        doneTasks: done,
        progressPct: pts.length > 0 ? Math.round((done / pts.length) * 100) : 0,
        overdueTasks: overdue,
      };
    });

    const upcomingTasks = [...openTasks]
      .sort((a, b) => {
        const aMine = a.assigneeId === userId ? 0 : 1;
        const bMine = b.assigneeId === userId ? 0 : 1;
        if (aMine !== bMine) return aMine - bMine;
        return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31');
      })
      .slice(0, 8)
      .map(t => ({
        id: t.id,
        key: t.key,
        title: t.title,
        projectId: t.projectId,
        projectName: projectMap.get(t.projectId)?.name ?? 'Project',
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
        isOverdue: Boolean(t.dueDate && t.dueDate.slice(0, 10) < todayStr),
        assigneeId: t.assigneeId,
      }));

    if (myOverdueTasks.length > 0) {
      actionCenter.push({
        id: 'pm-my-overdue-tasks',
        severity: 'warning',
        category: 'projects',
        title: `${myOverdueTasks.length} of your tasks ${myOverdueTasks.length === 1 ? 'is' : 'are'} past due`,
        subtitle: myOverdueTasks[0]!.title,
        route: 'mytasks',
      });
    }

    return {
      activeProjects: activeProjects.length,
      onTrackProjects: activeProjects.filter(p => p.status === 'ontrack' || p.status === 'active').length,
      atRiskProjects: activeProjects.filter(p => p.status === 'atrisk').length,
      totalOpenTasks: openTasks.length,
      myOpenTasks: myOpenTasks.length,
      overdueTasks: overdueTasks.length,
      completedInRange,
      completionRatePct: tasksInRange.length > 0 ? Math.round((totalDoneInRange / tasksInRange.length) * 100) : 0,
      billableHoursInRange: Math.round((billableMinutes / 60) * 10) / 10,
      taskStatusBreakdown: (['backlog', 'todo', 'progress', 'review', 'done'] as const).map(st => ({
        status: st,
        label: TASK_STATUS_META[st].name,
        count: statusCounts.get(st) ?? 0,
        color: TASK_STATUS_META[st].color,
      })),
      taskPriorityBreakdown: (['urgent', 'high', 'medium', 'low', 'none'] as const).map(pr => ({
        priority: pr,
        label: TASK_PRIORITY_META[pr].name,
        count: priorityCounts.get(pr) ?? 0,
        color: priorityColors[pr] ?? 'var(--gray)',
      })),
      projectHealth,
      upcomingTasks,
    };
  }

  private async buildHelpdeskSection(
    wsId: string,
    range: ResolvedDashboardRange,
    custMap: Map<string, string>,
    actionCenter: StaffDashboardActionItem[],
  ): Promise<StaffDashboardHelpdeskSection> {
    const tickets = await this.helpdeskStore.listTickets(wsId).catch(() => []);
    const open = tickets.filter(t => t.status !== 'closed');
    const urgent = open.filter(t => t.priority === 'urgent');
    const unassigned = open.filter(t => !t.assignedToId);
    const nowIso = new Date().toISOString();
    const slaBreached = open.filter(t => t.slaBreached || (t.slaResolutionDueAt && t.slaResolutionDueAt < nowIso)).length;

    const ticketsInRange = tickets.filter(t => inRange(t.createdAt, range) || inRange(t.updatedAt, range));
    const createdInRange = tickets.filter(t => inRange(t.createdAt, range)).length;
    const resolvedInRange = tickets.filter(t => t.status === 'closed' && inRange(t.updatedAt, range)).length;

    const statusMeta: Record<string, { label: string; color: string }> = {
      open: { label: 'Open', color: 'var(--red)' },
      in_progress: { label: 'In Progress', color: 'var(--amber)' },
      answered: { label: 'Answered', color: 'var(--blue)' },
      on_hold: { label: 'On Hold', color: 'var(--gray)' },
      closed: { label: 'Closed', color: 'var(--green)' },
    };

    const counts = new Map<string, number>();
    for (const t of ticketsInRange) counts.set(t.status, (counts.get(t.status) ?? 0) + 1);

    if (urgent.length > 0 || slaBreached > 0) {
      actionCenter.push({
        id: 'helpdesk-urgent',
        severity: 'danger',
        category: 'helpdesk',
        title:
          slaBreached > 0
            ? `${slaBreached} ticket SLA breach${slaBreached === 1 ? '' : 'es'}`
            : `${urgent.length} urgent support ticket${urgent.length === 1 ? '' : 's'}`,
        subtitle: open[0]?.subject ?? 'Review helpdesk queue',
        route: 'helpdesk',
      });
    }

    const recentSource = open.filter(t => inRange(t.updatedAt, range));
    const recentList = recentSource.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);

    return {
      openTickets: open.length,
      urgentTickets: urgent.length,
      unassignedTickets: unassigned.length,
      slaBreachedCount: slaBreached,
      createdInRange,
      resolvedInRange,
      ticketStatusBreakdown: Object.entries(statusMeta).map(([status, meta]) => ({
        status,
        label: meta.label,
        count: counts.get(status) ?? 0,
        color: meta.color,
      })),
      recentTickets: recentList.map(t => ({
        id: t.id,
        ticketNumber: t.ticketNumber,
        subject: t.subject,
        customerName: custMap.get(t.customerId) ?? 'Client',
        priority: t.priority,
        status: t.status,
        updatedAt: t.updatedAt,
      })),
    };
  }

  private async buildCampaignsSection(wsId: string, range: ResolvedDashboardRange): Promise<StaffDashboardCampaignsSection> {
    if (!this.campaignStore) {
      return { campaignsSentInRange: 0, emailsSentInRange: 0, avgOpenRatePct: 0, avgClickRatePct: 0, recentCampaigns: [] };
    }
    const all = await this.campaignStore.listCampaigns(wsId).catch(() => []);
    const inWin = all.filter(c => inRange(c.completedAt || c.startedAt || c.updatedAt, range));
    const sent = inWin.filter(c => c.sentCount > 0 || c.status === 'sent');
    const emailsSentInRange = sent.reduce((sum, c) => sum + c.sentCount, 0);
    const uniqueOpens = sent.reduce((sum, c) => sum + c.uniqueOpenCount, 0);
    const uniqueClicks = sent.reduce((sum, c) => sum + c.uniqueClickCount, 0);
    return {
      campaignsSentInRange: sent.length,
      emailsSentInRange,
      avgOpenRatePct: emailsSentInRange > 0 ? Math.round((uniqueOpens / emailsSentInRange) * 1000) / 10 : 0,
      avgClickRatePct: emailsSentInRange > 0 ? Math.round((uniqueClicks / emailsSentInRange) * 1000) / 10 : 0,
      recentCampaigns: inWin.slice(0, 5).map(c => ({
        id: c.id,
        name: c.name,
        status: c.status,
        sentCount: c.sentCount,
        openRatePct: c.sentCount > 0 ? Math.round((c.uniqueOpenCount / c.sentCount) * 100) : 0,
        clickRatePct: c.sentCount > 0 ? Math.round((c.uniqueClickCount / c.sentCount) * 100) : 0,
        updatedAt: c.updatedAt,
      })),
    };
  }
}
