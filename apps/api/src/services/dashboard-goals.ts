import { randomUUID } from 'node:crypto';
import {
  compareBudget,
  forecast,
  goalKeys,
  goalPermissions,
  localDay,
  monthlyGoalsSchema,
  periodEnd,
  planningSum,
  type AuthSessionPayload,
  type DashboardGoal,
  type DashboardGoals,
  type GoalEdit,
  type GoalMetric,
  type PmProjectDto,
  type ReportDateRange,
} from '@crm-studio/shared';
import { can, canViewDeal } from './sales-rules.js';
import { customerRevenue } from './dashboard-followups.js';
import { comparisonWindow } from './dashboard-comparisons.js';
import { visibleProjects } from './visible-projects.js';
import type { AuthStore } from './auth-store.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { PaymentService } from './payment-service.js';
import type { Planning } from './planning.js';
import type { PmStore } from './pm-store.js';

export function canReadGoal(auth: AuthSessionPayload, key: GoalMetric) {
  return goalPermissions[key].every(p => can(auth.user, p));
}

function monthKey(auth: AuthSessionPayload) {
  const today = localDay(new Date(), auth.workspace.timezone);
  const month = today.slice(0, 7);
  const currency = auth.workspace.defaultCurrency.toUpperCase();
  return { today, month, currency, key: month + ':' + currency };
}

function saved(settings: Record<string, unknown>, key: string) {
  const raw = settings.dashboardGoals;
  const all = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const plan = Object.hasOwn(all, key) ? monthlyGoalsSchema.parse(all[key]) : null;
  return { all, plan };
}

export function delivered(projects: PmProjectDto[], range: ReportDateRange) {
  // Projects have a status and due date but no historical completion timestamp.
  return projects.filter(p => !p.isArchived && p.status === 'complete' && p.dueDate && p.dueDate >= range.from && p.dueDate <= range.to);
}

function rate(key: 'conversion' | 'retention', count: number, total: number, target: number | null): DashboardGoal {
  return { key, sample: { count, total }, actual: total ? Math.round((count * 10000) / total) : null, target };
}

export class DashboardGoalsService {
  constructor(
    private auth: AuthStore,
    private billing: BillingStore,
    private payments: PaymentService,
    private crm: CrmStore,
    private pm: PmStore,
    private planning: Planning,
  ) {}

  async change(auth: AuthSessionPayload, edit: GoalEdit) {
    if (!can(auth.user, 'workspace:manage') || !canReadGoal(auth, edit.key)) return false;
    const version = randomUUID();
    const ws = await this.auth.updateWorkspaceSettings(auth.workspace.id, current => {
      const { month, currency, key } = monthKey(auth);
      if (edit.month !== month || edit.currency !== currency) return current;
      const { all, plan } = saved(current, key);
      if ((plan?.version ?? null) !== edit.version) return current;
      const targets = { ...plan?.targets };
      if (edit.target === null) delete targets[edit.key];
      else targets[edit.key] = edit.target;
      return { ...current, dashboardGoals: { ...all, [key]: { version, targets } } };
    });
    return !!ws && saved(ws.settingsJson, edit.month + ':' + edit.currency).plan?.version === version;
  }

  async read(auth: AuthSessionPayload): Promise<DashboardGoals | null> {
    const { workspace, user } = auth;
    const ws = workspace.id;
    const eligible = (key: GoalMetric) => canReadGoal(auth, key);
    if (!goalKeys.some(eligible)) return null;
    const { today, month, currency, key } = monthKey(auth);
    const range = { from: month + '-01', to: today };
    const previous = comparisonWindow({ ...range, key: 'mtd' }, today).previous!;
    const monthEnd = new Date(Date.parse(periodEnd(range.from, 'month')) - 86400000).toISOString().slice(0, 10);
    const [stored, invoices, payments, sales, boot, customers, budget] = await Promise.all([
      this.auth.getWorkspaceById(ws),
      eligible('revenue') ? this.billing.listInvoices(ws) : [],
      eligible('collections') ? this.payments.listPayments(ws) : [],
      eligible('conversion') ? this.crm.allSalesEntries(ws) : [],
      eligible('delivery') ? this.pm.getBootstrap(ws, user.id) : null,
      eligible('retention') ? this.crm.listCustomers(ws) : [],
      eligible('projectIncome') ? this.planning.reviewIfPlanned(workspace, { month, currency, basis: 'native' }) : null,
    ]);
    if (!stored) return null;
    const { plan } = saved(stored.settingsJson, key);
    const targets = plan?.targets ?? {};
    const rows: DashboardGoal[] = [];
    const within = (date: string) => date.slice(0, 10) >= range.from && date.slice(0, 10) <= range.to;
    if (eligible('revenue')) {
      const actual = invoices
        .filter(i => i.currency === currency && i.status !== 'draft' && i.status !== 'void' && within(i.issueDate))
        .reduce((sum, i) => planningSum(sum, i.totalMinor), 0);
      rows.push({ key: 'revenue', actual, target: targets.revenue ?? null });
    }
    if (eligible('collections')) {
      const actual = payments
        .filter(p => p.currency === currency && ['succeeded', 'refunded', 'partially_refunded'].includes(p.status) && within(p.paymentDate))
        .reduce((sum, p) => planningSum(sum, p.amountMinor - p.refundedMinor), 0);
      rows.push({ key: 'collections', actual, target: targets.collections ?? null });
    }
    if (eligible('conversion')) {
      const closed = sales.flatMap(s =>
        s.kind === 'deal' && canViewDeal(user, s.deal) && s.deal.closedAt && within(s.deal.closedAt) && (s.deal.status === 'won' || s.deal.status === 'lost')
          ? [s.deal]
          : [],
      );
      rows.push(rate('conversion', closed.filter(d => d.status === 'won').length, closed.length, targets.conversion ?? null));
      const match = sales.find(
        s =>
          s.kind === 'target' && s.target.ownerId === user.id && s.target.period === 'month' && s.target.start === range.from && s.target.currency === currency,
      );
      if (match?.kind === 'target') {
        const actual = planningSum(forecast(closed, [], match.target).won);
        rows.push({ key: 'myWins', actual, target: match.target.amountMinor });
      }
    }
    if (boot) {
      rows.push({
        key: 'delivery',
        actual: delivered(visibleProjects(boot, user.id).projects, { from: range.from, to: monthEnd }).length,
        target: targets.delivery ?? null,
      });
    }
    if (eligible('retention')) {
      const cohort = customerRevenue(customers, invoices, range, previous).find(row => row.currency === currency);
      rows.push(rate('retention', cohort?.retained ?? 0, cohort?.previous ?? 0, targets.retention ?? null));
    }
    if (budget?.version) {
      const { projects, departments } = compareBudget(budget.units, budget.postings, budget.version);
      // FIN11 assigns the same posted income along two independent dimensions.
      for (const [metric, group] of [
        ['projectIncome', projects],
        ['departmentIncome', departments],
      ] as const) {
        if (group.items.some(item => item.planned)) rows.push({ key: metric, actual: group.totals.incomeMinor, target: group.totals.targetIncomeMinor });
      }
    }
    return {
      month,
      today,
      monthEnd,
      currency,
      previous,
      version: plan?.version ?? null,
      rows,
      manage: can(user, 'workspace:manage'),
      pendingPostings: budget?.version ? budget.pending : undefined,
    };
  }
}
