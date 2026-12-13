import { localDay, type ContractDto, type HelpdeskTicketDto, type LeadDto, type PmTaskDto, type StaffDashboardActionItem as Action } from '@crm-studio/shared';
import type { DashboardRecordCollector } from './dashboard-records.js';
import type { LeadScheduleEntry } from './sales-store.js';

type Source = {
  id: string;
  date: string;
  label?: string;
  leadId?: string;
  ownerId?: string | null;
  amount?: { currency: string; amountMinor: number };
};

type Rule = Pick<Action, 'id' | 'severity' | 'category' | 'route' | 'routeParams' | 'dateLabel' | 'subtitle'> & {
  noun: string;
};

const severityRank = { danger: 0, warning: 1, info: 2, success: 3 };
export function compareActions(a: Action, b: Action) {
  return severityRank[a.severity] - severityRank[b.severity] || a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
}

// Summaries only expose grouped counts and original-currency totals. Only record requests supply a collector.
export class TodayActions {
  readonly items: Action[] = [];
  constructor(
    private userId: string,
    private now: Date,
    private timezone: string,
    readonly records?: DashboardRecordCollector,
  ) {}

  day(instant: string) {
    return localDay(new Date(instant), this.timezone);
  }

  group(rule: Rule, sources: Source[]) {
    const rows = [...new Map(sources.map(row => [row.id, row])).values()];
    for (const scope of ['mine', 'team'] as const) {
      const group = rows.filter(row => (row.ownerId === this.userId) === (scope === 'mine'));
      if (!group.length) continue;
      const totals = new Map<string, number>();
      let date = group[0]!.date;
      for (const row of group) {
        this.records?.add(rule.id, { id: row.leadId ?? row.id, label: row.label || row.id, date: row.date, amount: row.amount }, { scope });
        if (row.date < date) date = row.date;
        if (row.amount) {
          const { currency, amountMinor } = row.amount;
          totals.set(currency, (totals.get(currency) ?? 0) + amountMinor);
        }
      }
      const { noun, ...base } = rule;
      const count = group.length;
      this.items.push({
        ...base,
        scope,
        date,
        count,
        id: scope === 'team' ? rule.id : rule.route === 'tasks' ? 'pm-my-overdue-tasks' : rule.id + '-mine',
        route: scope === 'mine' && rule.route === 'tasks' ? 'mytasks' : rule.route,
        title: `${count} ${noun}${count === 1 ? '' : 's'}`,
        amounts: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amountMinor]) => ({ currency, amountMinor })),
      });
    }
  }

  followUps(leads: LeadDto[], activities: LeadScheduleEntry[]) {
    const due: Source[] = [],
      late: Source[] = [];
    const scheduled = new Set<string>();
    const names = new Map(leads.map(lead => [lead.id, lead.name]));
    const schedule = (id: string, leadId: string, ownerId: string | null, at: Date, zone: string) => {
      if (!Number.isFinite(at.getTime())) return;
      const date = localDay(at, zone);
      const source = { id, ownerId, date, leadId, label: names.get(leadId) };
      if (at < this.now) late.push(source);
      else if (date === localDay(this.now, zone)) due.push(source);
    };
    for (const activity of activities) {
      scheduled.add(activity.leadId + '/' + activity.dueAt.getTime());
      if (activity.status === 'open') schedule(activity.id, activity.leadId, activity.ownerId, activity.dueAt, activity.timezone);
    }
    for (const lead of leads) {
      if (lead.status !== 'open' || !lead.nextFollowUpAt) continue;
      const at = new Date(lead.nextFollowUpAt);
      if (!scheduled.has(lead.id + '/' + at.getTime())) schedule(lead.id, lead.id, lead.assignedToId, at, this.timezone);
    }
    const rule = { category: 'crm', route: 'leads', dateLabel: 'Due', subtitle: 'Review follow-ups' } as const;
    this.group({ ...rule, id: 'crm-overdue-followups', severity: 'danger', noun: 'overdue lead follow-up' }, late);
    this.group({ ...rule, id: 'crm-followups', severity: 'warning', noun: 'lead follow-up' }, due);
  }

  tasks(overdue: PmTaskDto[]) {
    this.group(
      { id: 'pm-overdue-tasks', severity: 'danger', category: 'projects', route: 'tasks', noun: 'overdue task', dateLabel: 'Due', subtitle: 'Review tasks' },
      overdue.map(t => ({ id: t.id, label: t.key + ' · ' + t.title, ownerId: t.assigneeId, date: t.dueDate!.slice(0, 10) })),
    );
  }

  contracts(contracts: ContractDto[], today: string) {
    const through = new Date(Date.parse(today) + 30 * 86_400_000).toISOString().slice(0, 10);
    const expiring = contracts.filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status) && c.endDate && c.endDate >= today && c.endDate <= through);
    this.group(
      {
        id: 'engagement-expiring-contracts',
        severity: 'info',
        category: 'engagement',
        route: 'contracts',
        noun: 'expiring contract',
        dateLabel: 'Expires',
        subtitle: 'Review renewals',
      },
      expiring.map(c => ({ id: c.id, label: c.contractNumber, date: c.endDate!, amount: { currency: c.currency, amountMinor: c.valueMinor } })),
    );
    return expiring.length;
  }

  support(open: HelpdeskTicketDto[]) {
    const breaches: Source[] = [],
      urgent: Source[] = [];
    for (const ticket of open) {
      if (ticket.deletedAt || ticket.resolvedAt || ticket.status === 'closed') continue;
      // Historical breaches on an answered ticket aren't work awaiting a response.
      const deadlines = [!ticket.firstResponseAt && ticket.slaFirstResponseDueAt, !ticket.slaPausedAt && ticket.slaResolutionDueAt].filter(
        (date): date is string => !!date && Date.parse(date) < this.now.getTime(),
      );
      const row = { id: ticket.id, label: ticket.ticketNumber + ' · ' + ticket.subject, ownerId: ticket.assignedToId };
      if (deadlines.length) {
        const first = Math.min(...deadlines.map(date => Date.parse(date)));
        breaches.push({ ...row, date: localDay(new Date(first), this.timezone) });
      } else if (ticket.priority === 'urgent') {
        urgent.push({ ...row, date: localDay(new Date(ticket.createdAt), this.timezone) });
      }
    }
    const rule = { category: 'helpdesk', route: 'helpdesk', subtitle: 'Open helpdesk' } as const;
    this.group({ ...rule, id: 'helpdesk-breached', severity: 'danger', dateLabel: 'Due', noun: 'overdue support ticket' }, breaches);
    this.group({ ...rule, id: 'helpdesk-urgent', severity: 'warning', dateLabel: 'Opened', noun: 'urgent support ticket' }, urgent);
    return breaches.length;
  }
}
