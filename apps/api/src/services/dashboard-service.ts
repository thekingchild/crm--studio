import { delivered } from './dashboard-goals.js';
import { myMeetings, projectWorkload } from './dashboard-workload.js';
import { customerRevenue, salesFollowUps } from './dashboard-followups.js';
import { currencyRows, dashboardConverter, dashboardForecast, subscriptionChurn } from './dashboard-finance.js';
import { addBalance, agingBucket, emptyAging } from './report-finance.js';
import { paymentAmounts } from './report-service.js';
import type { PlanningStore } from './planning-store.js';
import { comparisonWindow, compareCashflow, compareSeries } from './dashboard-comparisons.js';
import type { DashboardRecordCollector } from './dashboard-records.js';
import { canViewDeal } from './sales-rules.js';
import { visibleProjects } from './visible-projects.js';
import { TodayActions, compareActions } from './today-actions.js';
import type { SalesStore } from './sales-store.js';
import { todayIso } from './billing-helpers.js';
import { recordAccess } from '../services/record-access.js';
import {
  scheduleCycleMinor,
  normalizeToMrrMinor,
  contributesToMrr,
  planningSum,
  dashboardIndicators,
  dashboardActionPermissions,
  localDay,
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

type ResolvedDashboardRange = ReturnType<typeof resolveRange>;

interface SelectedRange {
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

type RangeInput = string | { range?: string; from?: string; to?: string };

export function resolveRange(opts?: RangeInput, timeZone = 'UTC', instant = new Date()) {
  const today = localDay(instant, timeZone);
  const selected = selectRange(today, opts);
  return { ...selected, timeZone, comparison: comparisonWindow(selected, today) };
}

function selectRange(today: string, opts?: RangeInput): SelectedRange {
  const rawRange = typeof opts === 'string' ? opts : opts?.range;
  const rawFrom = typeof opts === 'object' ? opts?.from?.trim() : undefined;
  const rawTo = typeof opts === 'object' ? opts?.to?.trim() : undefined;

  // Use UTC for arithmetic on civil dates so daylight-saving transitions cannot skip a day.
  const now = new Date(today);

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

export class DashboardService {
  constructor(
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    private readonly engagementStore: EngagementStore,
    private readonly helpdeskStore: HelpdeskStore,
    private readonly sales: SalesStore,
    private readonly securityService?: SecurityAccessService,
    private readonly campaignStore?: CampaignStore,
    private readonly planningStore?: PlanningStore,
  ) {}

  async getStaffDashboard(
    auth: AuthSessionPayload,
    rawInput?: string | { range?: string; from?: string; to?: string; section?: string },
    records?: DashboardRecordCollector,
  ): Promise<StaffDashboardSummaryDto> {
    const now = new Date();
    const range = resolveRange(rawInput, auth.user.timezone || auth.workspace.timezone, now);
    // Keep the original bucket boundaries even when a rolling link is reopened on another day.
    if (records?.filters.range) {
      range.key = records.filters.range;
      range.isAllTime = range.key === 'all';
    }
    const rawSection = typeof rawInput === 'object' ? rawInput?.section?.trim() : undefined;
    const onlySection = rawSection && VALID_SECTIONS.has(rawSection as DashboardSectionKey) ? (rawSection as DashboardSectionKey) : null;

    const wsId = auth.workspace.id;
    const perms = recordAccess(wsId) ? auth.user.role.permissions.filter(p => p === 'customers:read') : auth.user.role.permissions;
    const isOwner = auth.user.role.key === 'owner';
    const can = (p: Permission) => isOwner || hasPermission(perms, p);
    const canAny = (list: Permission[]) => isOwner || hasAnyPermission(perms, list);

    const showFinance = canAny(['invoices:read', 'payments:read', 'expenses:read']);
    const showCrm = canAny(['customers:read', 'leads:read', 'client_registrations:manage']);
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
      this.billingStore.listCurrencies(wsId),
      this.pmStore.getBootstrap(wsId, auth.user.id).then(data => visibleProjects(data, auth.user.id)),
      can('customers:read') && (wantFinance || wantCrm || wantEngagement || wantHelpdesk) ? this.crmStore.listCustomers(wsId) : Promise.resolve([]),
    ]);

    const currency = (boot.workspace.defaultCurrency || auth.workspace.defaultCurrency || 'NGN').toUpperCase();
    const rateMap = new Map<string, number>();
    for (const c of currencies) {
      if (c.code && c.exchangeRateMicros > 0) rateMap.set(c.code.toUpperCase(), c.exchangeRateMicros);
    }
    const toBaseMinor = dashboardConverter(currency, rateMap);
    const missingLeadRates = new Set<string>();
    const leadCurrency = dashboardConverter(currency, rateMap, missingLeadRates);

    const custMap = new Map(customers.map(c => [c.id, c.companyName]));
    const todayStr = localDay(now, auth.workspace.timezone);
    const actionCenter: StaffDashboardActionItem[] = [];

    // A failed read must not produce zero totals or a false all-clear. Publish alerts
    // only once their source has finished, keeping other sections usable on failure.
    const unavailable: DashboardSectionKey[] = [];
    async function read<T>(section: DashboardSectionKey, load: (alerts: TodayActions) => Promise<T>) {
      const alerts = new TodayActions(auth.user.id, now, auth.user.timezone || auth.workspace.timezone, records);
      try {
        const result = await load(alerts);
        actionCenter.push(...alerts.items.filter(item => dashboardActionPermissions[item.route].every(can)));
        return result;
      } catch {
        unavailable.push(section);
        return undefined;
      }
    }
    // The finance and customer widgets must observe the same invoice revisions.
    let issued: ReturnType<BillingStore['listInvoices']> | undefined;
    const invoices = () => (issued ??= this.billingStore.listInvoices(wsId));
    let activities: ReturnType<SalesStore['list']> | undefined;
    const loadActivities = () => (activities ??= this.sales.list(wsId, {}));
    const profileDay = localDay(now, range.timeZone);
    const [finance, crm, engagement, projects, helpdesk, campaigns] = await Promise.all([
      wantFinance
        ? read('finance', alerts =>
            this.buildFinanceSection(wsId, range, currency, rateMap, toBaseMinor, custMap, todayStr, can, alerts, onlySection === 'finance', invoices),
          )
        : undefined,
      wantCrm
        ? read('crm', alerts => this.buildCrmSection(wsId, auth.user, range, leadCurrency, customers, can, alerts, invoices, profileDay, loadActivities))
        : undefined,
      wantEngagement
        ? read('engagement', alerts => this.buildEngagementSection(wsId, range, currency, toBaseMinor, custMap, todayStr, can, alerts))
        : undefined,
      wantProjects
        ? read('projects', alerts => this.buildProjectsSection(wsId, auth.user.id, range, boot, todayStr, alerts, can, profileDay, loadActivities))
        : undefined,
      wantHelpdesk ? read('helpdesk', alerts => this.buildHelpdeskSection(wsId, range, custMap, alerts)) : undefined,
      wantCampaigns ? read('campaigns', () => this.buildCampaignsSection(wsId, range, records)) : undefined,
    ]);

    if (records) {
      const result = records.result;
      result.base = currency;
      result.missingRates = [
        ...new Set(
          result.rows.flatMap(({ amount }) =>
            amount && amount.baseMinor !== undefined && amount.currency !== currency && !rateMap.has(amount.currency) ? [amount.currency] : [],
          ),
        ),
      ];
    }

    return {
      range: { key: range.key, label: range.label, from: range.from, to: range.to, comparison: range.comparison },
      currency,
      generatedAt: now.toISOString(),
      today: todayStr,
      indicators: dashboardIndicators(can),
      unavailable,
      modules: {
        finance: showFinance,
        crm: showCrm,
        engagement: showEngagement,
        projects: showProjects,
        helpdesk: showHelpdesk,
        campaigns: showCampaigns,
      },
      actionCenter: actionCenter.sort(compareActions),
      ...(finance ? { finance } : {}),
      ...(crm ? { crm: { ...crm, unconvertedCurrencies: [...missingLeadRates].sort() } } : {}),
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
    rateMap: Map<string, number>,
    toBaseMinor: (minor: number, src?: string | null) => number,
    custMap: Map<string, string>,
    todayStr: string,
    can: (p: Permission) => boolean,
    alerts: TodayActions,
    filterDueDates: boolean,
    loadInvoices: () => ReturnType<BillingStore['listInvoices']>,
  ): Promise<StaffDashboardFinanceSection> {
    const canInv = can('invoices:read');
    const canPay = can('payments:read');
    const canExp = can('expenses:read');
    // Match linked reports even on the all-time preset. Future-dated documents
    // stay in the live balance and forecast but outside the selected actuals.
    const period = { from: range.from, to: range.to };

    const [invoices, payments, expenses, recurring, taxRates, forecast] = await Promise.all([
      canInv ? loadInvoices() : Promise.resolve([]),
      canPay ? this.paymentService.listPayments(wsId) : Promise.resolve([]),
      canExp ? this.crmStore.listExpenses(wsId) : Promise.resolve([]),
      canInv ? this.billingStore.listRecurringInvoices(wsId) : Promise.resolve([]),
      canInv ? this.billingStore.listTaxRates(wsId) : Promise.resolve([]),
      canInv && canExp && can('accounting:read') && this.planningStore
        ? dashboardForecast(this.planningStore, wsId, currency, todayStr).catch(() => null)
        : undefined,
    ]);

    const buckets = this.buildCashflowBuckets(range).map(b => ({
      ...b,
      invoicedMinor: 0,
      collectedMinor: 0,
      expensesMinor: 0,
    }));

    let invoicedMinor = 0;
    const { original, sorted } = currencyRows(currency, rateMap);
    const aging = emptyAging();
    const settlement = { issued: 0, settled: 0 };
    let overdueArMinor = 0;
    const overdue: typeof invoices = [];

    const invoiceStatusMissingRates = new Set<string>();
    const invStatusBuckets = new Map<string, { count: number; amountMinor: number }>();

    const customer = alerts.records?.filters.customer;
    if (customer && customer !== 'all' && alerts.records) alerts.records.result.customerName = custMap.get(customer);
    for (const inv of invoices) {
      if (customer && (inv.totalMinor <= 0 || !custMap.has(inv.customerId) || (customer !== 'all' && inv.customerId !== customer))) continue;
      if (inv.status === 'void') continue;
      const issued = inRange(inv.issueDate, period);
      const totalBase = issued ? toBaseMinor(inv.totalMinor, inv.currency) : 0;

      if (inv.status !== 'draft') {
        if (issued) {
          const row = original(inv.currency);
          row.invoicedMinor = planningSum(row.invoicedMinor, inv.totalMinor);
          invoicedMinor = planningSum(invoicedMinor, totalBase);
          if (inv.totalMinor > 0) {
            settlement.issued++;
            if (inv.balanceDueMinor === 0) settlement.settled++;
          }
          const b = buckets.find(bk => bk.match(inv.issueDate));
          if (b) b.invoicedMinor += totalBase;
          alerts.records?.add(
            'invoiced',
            {
              id: inv.id,
              label: customer === 'all' ? inv.invoiceNumber + ' · ' + custMap.get(inv.customerId) : inv.invoiceNumber,
              date: inv.issueDate,
              status: inv.status,
              amount: { currency: inv.currency, amountMinor: inv.totalMinor, baseMinor: totalBase },
            },
            { bucket: b?.key },
          );
        }
      }

      if (inv.status !== 'draft' && inv.balanceDueMinor > 0) {
        const balBase = toBaseMinor(inv.balanceDueMinor, inv.currency);
        const bucket = agingBucket(Math.floor((Date.parse(todayStr) - Date.parse(inv.dueDate)) / 86_400_000));
        addBalance(aging, bucket, balBase);
        addBalance(original(inv.currency).aging, bucket, inv.balanceDueMinor);
        alerts.records?.add('receivables', {
          id: inv.id,
          label: inv.invoiceNumber,
          date: inv.dueDate,
          status: inv.status,
          amount: { currency: inv.currency, amountMinor: inv.balanceDueMinor, baseMinor: balBase },
        });
        if (inv.dueDate < todayStr) {
          overdueArMinor += balBase;
          overdue.push(inv);
        }
      }

      if (issued) {
        if (inv.totalMinor && inv.currency !== currency && !rateMap.has(inv.currency)) invoiceStatusMissingRates.add(inv.currency);
        const statusKey =
          inv.status === 'draft' ? 'draft' : inv.balanceDueMinor > 0 && inv.dueDate < todayStr ? 'overdue' : inv.status === 'viewed' ? 'sent' : inv.status;
        alerts.records?.add('invoices', {
          id: inv.id,
          label: inv.invoiceNumber,
          date: inv.issueDate,
          status: statusKey,
          amount: { currency: inv.currency, amountMinor: inv.totalMinor, baseMinor: totalBase },
        });
        const sb = invStatusBuckets.get(statusKey) ?? { count: 0, amountMinor: 0 };
        sb.count += 1;
        sb.amountMinor = planningSum(sb.amountMinor, totalBase);
        invStatusBuckets.set(statusKey, sb);
      }
    }

    let netCollectedMinor = 0;
    for (const p of payments) {
      if (!['succeeded', 'refunded', 'partially_refunded'].includes(p.status)) continue;
      if (inRange(p.paymentDate, period)) {
        const { net } = paymentAmounts(p, toBaseMinor);
        const row = original(p.currency);
        row.netCollectedMinor = planningSum(row.netCollectedMinor, p.amountMinor - p.refundedMinor);
        netCollectedMinor = planningSum(netCollectedMinor, net);
        const b = buckets.find(bk => bk.match(p.paymentDate));
        if (b) b.collectedMinor += net;
        alerts.records?.add(
          'collections',
          {
            id: p.id,
            label: p.receiptNumber || p.reference || p.id,
            date: p.paymentDate,
            status: p.status,
            amount: { currency: p.currency, amountMinor: p.amountMinor - p.refundedMinor, baseMinor: net },
          },
          { bucket: b?.key },
        );
      }
    }

    let expensesMinor = 0;
    for (const exp of expenses) {
      if (inRange(exp.expenseDate, period)) {
        const amt = toBaseMinor(exp.amountMinor, exp.currency);
        const row = original(exp.currency);
        row.expensesMinor = planningSum(row.expensesMinor, exp.amountMinor);
        expensesMinor = planningSum(expensesMinor, amt);
        const b = buckets.find(bk => bk.match(exp.expenseDate));
        if (b) b.expensesMinor += amt;
        alerts.records?.add(
          'expenses',
          { id: exp.id, label: exp.title, date: exp.expenseDate, amount: { currency: exp.currency, amountMinor: exp.amountMinor, baseMinor: amt } },
          { bucket: b?.key },
        );
      }
    }

    const taxLookup = new Map(taxRates.map(t => [t.id, t]));
    let mrrMinor = 0;
    const mrrDate = todayIso();
    for (const rec of recurring) {
      if (!contributesToMrr(rec, mrrDate)) continue;
      const cycleAmountMinor = scheduleCycleMinor(rec, taxLookup);
      const mrr = normalizeToMrrMinor(cycleAmountMinor, rec.frequency, rec.intervalCount);
      const row = original(rec.currency);
      row.mrrMinor = planningSum(row.mrrMinor, mrr);
      mrrMinor = planningSum(mrrMinor, toBaseMinor(mrr, rec.currency));
    }

    const movements = canInv ? await subscriptionChurn(this.billingStore, wsId, recurring, range, mrrDate).catch(() => null) : [];
    for (const movement of movements ?? []) original(movement.currency).churnMinor = movement.churnMinor;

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
      .filter(p => inRange(p.paymentDate, period))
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

    alerts.group(
      {
        id: 'finance-overdue-invoices',
        severity: 'danger',
        category: 'billing',
        route: 'invoices',
        noun: 'overdue invoice',
        dateLabel: 'Due',
        subtitle: 'Review invoices',
      },
      overdue.map(i => ({ id: i.id, label: i.invoiceNumber, date: i.dueDate, amount: { currency: i.currency, amountMinor: i.balanceDueMinor } })),
    );

    if (canPay && can('payments:approve')) {
      alerts.group(
        {
          id: 'finance-pending-proofs',
          severity: 'warning',
          category: 'billing',
          route: 'payments',
          noun: 'pending payment proof',
          dateLabel: 'Submitted',
          subtitle: 'Review proofs',
        },
        payments
          .filter(p => p.status === 'pending_verification')
          .map(p => ({
            id: p.id,
            label: p.receiptNumber || p.reference || p.id,
            date: alerts.day(p.createdAt),
            amount: { currency: p.currency, amountMinor: p.amountMinor },
          })),
      );
    }

    // Live settlement uses invoice balances, independent of payment dates.
    const collectionRatePct = settlement.issued ? Math.round((settlement.settled * 1000) / settlement.issued) / 10 : null;

    return {
      comparisons: compareCashflow(range, canPay ? payments : undefined, canExp ? expenses : undefined, toBaseMinor, currency, rateMap),
      netCollectedMinor,
      invoicedMinor,
      reports: can('reports:read'),
      byCurrency: sorted(),
      ...(canInv ? { aging, mrrAsOf: mrrDate, settlement, churnUnavailable: movements === null } : {}),
      ...(forecast !== undefined ? { forecast } : {}),
      outstandingArMinor: aging.totalOutstandingMinor,
      overdueArMinor,
      overdueCount: overdue.length,
      mrrMinor,
      expensesMinor,
      ...(canPay && canExp ? { netProfitMinor: planningSum(netCollectedMinor, -expensesMinor) } : {}),
      collectionRatePct,
      monthlyCashflow: buckets.map(b => ({
        month: b.key,
        label: b.label,
        invoicedMinor: b.invoicedMinor,
        collectedMinor: b.collectedMinor,
        expensesMinor: b.expensesMinor,
      })),
      invoiceStatusMissingRates: [...invoiceStatusMissingRates].sort(),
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
    user: AuthSessionPayload['user'],
    range: ResolvedDashboardRange,
    toBaseMinor: (minor: number, src?: string | null) => number,
    customers: Awaited<ReturnType<CrmStore['listCustomers']>>,
    can: (p: Permission) => boolean,
    alerts: TodayActions,
    loadInvoices: () => ReturnType<BillingStore['listInvoices']>,
    today: string,
    loadActivities: () => ReturnType<SalesStore['list']>,
  ): Promise<StaffDashboardCrmSection> {
    const selection = alerts.records?.filters.dashboard;
    const showFollowUps =
      !recordAccess(wsId) && (can('customers:read') || can('leads:read')) && (!selection || ['coldLeads', 'inactiveCustomers', 'closures'].includes(selection));
    const history = showFollowUps && selection !== 'closures';
    const revenue = showFollowUps && !selection && can('customers:read') && can('invoices:read');
    const [pipeline, pendingRegs, activities, salesEntries, contacts, invoices] = await Promise.all([
      can('leads:read') ? this.crmStore.getPipelineBootstrap(wsId) : Promise.resolve(null),
      can('client_registrations:manage') && this.securityService ? this.securityService.listClientRegistrations(wsId, 'pending') : Promise.resolve([]),
      can('leads:read') ? this.sales.leadSchedule(wsId) : Promise.resolve([]),
      can('leads:read') ? this.crmStore.allSalesEntries(wsId) : Promise.resolve([]),
      history ? loadActivities().catch(() => null) : [],
      revenue ? loadInvoices().catch(() => null) : [],
    ]);

    // CRM06 counts deals, not lead or customer IDs. Use the same UTC close
    // date for the chart and its records, including when a deal reopens.
    const deals = salesEntries.flatMap(entry => (entry.kind === 'deal' && canViewDeal(user, entry.deal) ? [entry.deal] : []));
    if (selection && history && !contacts) throw new Error('Activity unavailable');
    const followUps = showFollowUps
      ? salesFollowUps(
          today,
          range.timeZone,
          pipeline?.leads,
          can('customers:read') ? customers : undefined,
          contacts,
          deals,
          pipeline?.stages ?? [],
          alerts.records,
        )
      : undefined;
    if (followUps && revenue) followUps.revenue = invoices ? customerRevenue(customers, invoices, range, range.comparison.previous) : null;
    if (followUps && can('leads:read')) followUps.teamDeals = can('workspace:manage');
    const outcomes = new Map<string, { month: string; won: number; lost: number }>();
    for (const deal of deals) {
      if (!deal.closedAt || (deal.status !== 'won' && deal.status !== 'lost')) continue;
      if (followUps && range.comparison.previous && inRange(deal.closedAt, range.comparison.previous)) {
        followUps.previousConversion ??= { won: 0, lost: 0 };
        followUps.previousConversion[deal.status]++;
      }
      if (!inRange(deal.closedAt, { from: range.from, to: range.to })) continue;
      if (deal.status === 'won' && deal.ownerId === user.id)
        alerts.records?.add('myWins', {
          id: deal.id,
          label: deal.name,
          status: deal.status,
          date: deal.closedAt.slice(0, 10),
          amount: { currency: deal.currency, amountMinor: deal.valueMinor },
        });
      const month = deal.closedAt.slice(0, 7);
      const point = outcomes.get(month) ?? { month, won: 0, lost: 0 };
      point[deal.status]++;
      outcomes.set(month, point);
      alerts.records?.add(
        'conversion',
        {
          id: deal.id,
          label: deal.name,
          status: deal.status,
          date: deal.closedAt.slice(0, 10),
          amount: { currency: deal.currency, amountMinor: deal.valueMinor },
        },
        { bucket: month },
      );
    }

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
        if (alerts.records?.filters.dashboard === 'pipeline' && (alerts.records.filters.stage === s.id || (!alerts.records.filters.stage && !s.isWon))) {
          if (alerts.records.filters.stage === s.id) alerts.records.result.stageName = s.name;
          for (const lead of stageLeads)
            alerts.records.add(
              'pipeline',
              {
                id: lead.id,
                label: lead.name,
                status: lead.status,
                date: lead.createdAt.slice(0, 10),
                amount: { currency: lead.currency, amountMinor: lead.valueMinor, baseMinor: toBaseMinor(lead.valueMinor, lead.currency) },
              },
              { stage: s.id },
            );
        }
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

    if (alerts.records && can('customers:read'))
      for (const c of customers) if (c.status === 'active') alerts.records.add('customers', { id: c.id, label: c.companyName, status: c.status });
    alerts.followUps(allLeads, activities);
    alerts.group(
      {
        id: 'crm-pending-client-regs',
        severity: 'warning',
        category: 'crm',
        route: 'settings',
        routeParams: { section: 'access' },
        noun: 'pending client registration',
        dateLabel: 'Submitted',
        subtitle: 'Review applications',
      },
      pendingRegs.map(r => ({ id: r.id, label: r.companyName || r.firstName + ' ' + r.lastName, date: alerts.day(r.createdAt) })),
    );

    return {
      followUps,
      conversion: [...outcomes.values()].sort((a, b) => a.month.localeCompare(b.month)),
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
    alerts: TodayActions,
  ): Promise<StaffDashboardEngagementSection> {
    const [proposals, estimates, contracts] = await Promise.all([
      can('proposals:read') ? this.engagementStore.listProposals(wsId) : Promise.resolve([]),
      can('estimates:read') ? this.billingStore.listEstimates(wsId) : Promise.resolve([]),
      can('contracts:read') ? this.engagementStore.listContracts(wsId) : Promise.resolve([]),
    ]);

    const openProposalsList = proposals.filter(p => ['sent', 'viewed'].includes(p.status) && inRange(p.issueDate, range));
    const acceptedProposalsInRange = proposals.filter(p => p.status === 'accepted' && inRange(p.acceptedAt, range)).length;
    const proposalValueMinor = openProposalsList.reduce((sum, p) => sum + toBaseMinor(p.totalMinor, p.currency), 0);
    const openEstimatesList = estimates.filter(e => ['sent', 'viewed'].includes(e.status) && inRange(e.issueDate, range));
    const openEstimates = openEstimatesList.length;
    const activeContracts = contracts.filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status)).length;

    const expiringContractsCount = alerts.contracts(contracts, todayStr);
    const pending = contracts.filter(c => ['sent', 'viewed'].includes(c.status) && inRange(c.startDate || c.createdAt, range));
    const pendingSignatures = pending.length;
    if (alerts.records) {
      for (const p of openProposalsList) alerts.records.add('proposals', { id: p.id, label: p.proposalNumber, date: p.issueDate, status: p.status });
      for (const c of pending)
        alerts.records.add('contracts', { id: c.id, label: c.contractNumber, date: (c.startDate || c.createdAt).slice(0, 10), status: c.status });
      for (const e of openEstimatesList) alerts.records.add('estimates', { id: e.id, label: e.estimateNumber, date: e.issueDate, status: e.status });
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
    alerts: TodayActions,
    can: (p: Permission) => boolean,
    profileDay: string,
    loadActivities: () => ReturnType<SalesStore['list']>,
  ): Promise<StaffDashboardProjectsSection> {
    const current = boot.projects.filter(p => !p.isArchived && p.status !== 'complete');
    const projectIds = new Set(current.map(p => p.id));
    const activeProjects = can('projects:read') ? current : [];
    const activeTasks = can('tasks:read') ? boot.tasks.filter(t => !t.isArchived && projectIds.has(t.projectId)) : [];
    const tasksInRange = activeTasks.filter(t => inRange(t.updatedAt || t.createdAt, range));
    const projectMap = new Map(activeProjects.map(p => [p.id, p]));
    const openTasks = activeTasks.filter(t => t.status !== 'done');
    const meetings = !alerts.records && (can('leads:read') || can('customers:read'));
    const [entries, activities] = await Promise.all([
      can('projects:read') ? this.crmStore.listTimeEntries(wsId) : [],
      meetings ? loadActivities().catch(() => null) : [],
    ]);
    // Match timesheet utilization's UTC start date. A timer belongs to its
    // author, even when someone else owns the task or the project.
    const timeEntries = entries.filter(te => projectMap.has(te.projectId) && inRange(te.startedAt, range));
    const workload = projectWorkload(activeProjects, openTasks, timeEntries, boot.members, todayStr);
    if (meetings) {
      workload.meetingDay = profileDay;
      workload.meetings = activities ? myMeetings(activities, userId, profileDay, range.timeZone, can('leads:read'), can('customers:read')) : null;
    }
    const atRisk = new Set(workload.risks.map(p => p.id));

    const myOpenTasks = openTasks.filter(t => t.assigneeId === userId);
    const overdueTasks = openTasks.filter(t => t.dueDate && t.dueDate.slice(0, 10) < todayStr);
    alerts.tasks(overdueTasks);
    if (alerts.records) {
      if (can('projects:read') && alerts.records.filters.dashboard === 'deliveries') {
        for (const p of delivered(boot.projects, range)) alerts.records.add('deliveries', { id: p.id, label: p.name, date: p.dueDate!, status: p.status });
      }
      for (const p of activeProjects) alerts.records.add('projects', { id: p.id, label: p.name, status: p.status });
      for (const t of openTasks) alerts.records.add('tasks', { id: t.id, label: t.key + ' · ' + t.title, status: t.status, date: t.dueDate?.slice(0, 10) });
      for (const t of tasksInRange)
        if (!alerts.records.filters.priority || t.status !== 'done')
          alerts.records.add(
            'distribution',
            { id: t.id, label: t.key + ' · ' + t.title, status: t.status, date: (t.updatedAt || t.createdAt).slice(0, 10) },
            { priority: t.priority },
          );
    }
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

    return {
      activeProjects: activeProjects.length,
      workload,
      onTrackProjects: activeProjects.filter(p => !atRisk.has(p.id) && (p.status === 'ontrack' || p.status === 'active')).length,
      atRiskProjects: atRisk.size,
      totalOpenTasks: openTasks.length,
      myOpenTasks: myOpenTasks.length,
      overdueTasks: overdueTasks.length,
      completedInRange,
      completionRatePct: tasksInRange.length > 0 ? Math.round((totalDoneInRange / tasksInRange.length) * 100) : 0,
      billableHoursInRange: Math.round((workload.billableMinutes / 60) * 10) / 10,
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
    alerts: TodayActions,
  ): Promise<StaffDashboardHelpdeskSection> {
    const tickets = await this.helpdeskStore.listTickets(wsId);
    const open = tickets.filter(t => t.status !== 'closed');
    if (alerts.records) for (const t of open) alerts.records.add('tickets', { id: t.id, label: t.ticketNumber + ' · ' + t.subject, status: t.status });
    const urgent = open.filter(t => t.priority === 'urgent');
    const unassigned = open.filter(t => !t.assignedToId);
    const slaBreached = alerts.support(open);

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

  private async buildCampaignsSection(
    wsId: string,
    range: ResolvedDashboardRange,
    records?: DashboardRecordCollector,
  ): Promise<StaffDashboardCampaignsSection> {
    if (!this.campaignStore) {
      return { campaignsSentInRange: 0, emailsSentInRange: 0, avgOpenRatePct: 0, avgClickRatePct: 0, recentCampaigns: [] };
    }
    const all = await this.campaignStore.listCampaigns(wsId);
    const dated = all.map(c => ({ campaign: c, day: localDay(new Date(c.completedAt || c.startedAt || c.updatedAt), range.timeZone) }));
    const inWin = dated.filter(row => inRange(row.day, range)).map(row => row.campaign);
    const sentHistory = dated.filter(({ campaign }) => campaign.sentCount > 0 || campaign.status === 'sent');
    const sent = sentHistory.filter(row => inRange(row.day, range)).map(row => row.campaign);
    if (records) for (const c of sent) records.add('campaigns', { id: c.id, label: c.name, status: c.status, count: c.sentCount });
    const emailsSentInRange = sent.reduce((sum, c) => sum + c.sentCount, 0);
    const uniqueOpens = sent.reduce((sum, c) => sum + c.uniqueOpenCount, 0);
    const uniqueClicks = sent.reduce((sum, c) => sum + c.uniqueClickCount, 0);
    return {
      comparison: compareSeries(
        range,
        sentHistory,
        row => row.day,
        row => row.campaign.sentCount,
      ),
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
