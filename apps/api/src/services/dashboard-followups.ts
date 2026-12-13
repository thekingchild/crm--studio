import {
  localDay,
  planningSum,
  weightedDealMinor,
  type DashboardFollowUps,
  type CustomerDto,
  type InvoiceDto,
  type LeadDto,
  type LeadStageDto,
  type Opportunity,
  type ReportDateRange,
  type SalesActivityDto,
} from '@crm-studio/shared';
import type { DashboardRecordCollector } from './dashboard-records.js';

type Customer = Pick<CustomerDto, 'id' | 'companyName'>;
type Issued = Pick<InvoiceDto, 'status' | 'issueDate' | 'currency' | 'customerId' | 'totalMinor'>;
const within = (day: string, range: ReportDateRange) => day >= range.from && day <= range.to;

// An account can be active in multiple currencies. Distinct customers, not invoice
// counts, form each independent cohort. A historic payer need not still be active.
export function customerRevenue(customers: Customer[], invoices: Issued[], range: ReportDateRange, previous: ReportDateRange | null) {
  const names = new Map(customers.map(c => [c.id, c.companyName]));
  const groups = new Map<string, { totals: Map<string, number>; prior: Set<string> }>();
  for (const i of invoices) {
    if (i.status === 'void' || i.status === 'draft' || i.totalMinor <= 0 || !names.has(i.customerId)) continue;
    const current = within(i.issueDate, range);
    if (!current && (!previous || !within(i.issueDate, previous))) continue;
    const bucket = groups.get(i.currency) ?? { totals: new Map<string, number>(), prior: new Set<string>() };
    if (current) bucket.totals.set(i.customerId, planningSum(bucket.totals.get(i.customerId) ?? 0, i.totalMinor));
    else bucket.prior.add(i.customerId);
    groups.set(i.currency, bucket);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, { totals, prior }]) => ({
      currency,
      totalMinor: [...totals.values()].reduce((sum, value) => planningSum(sum, value), 0),
      active: totals.size,
      previous: previous ? prior.size : null,
      retained: prior.size ? [...prior].filter(id => totals.has(id)).length : null,
      top: [...totals]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, 5)
        .map(([id, amountMinor]) => ({ id, name: names.get(id)!, amountMinor })),
    }));
}

const shift = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10);
export function salesFollowUps(
  today: string,
  zone: string,
  leads: Pick<LeadDto, 'id' | 'status' | 'convertedCustomerId' | 'name' | 'createdAt'>[] | undefined,
  customers: Pick<CustomerDto, 'id' | 'status' | 'companyName' | 'joinedDate' | 'createdAt'>[] | undefined,
  activities: Pick<SalesActivityDto, 'leadId' | 'customerId' | 'status' | 'completedAt'>[] | null,
  deals: Pick<Opportunity, 'id' | 'name' | 'status' | 'closedAt' | 'expectedClose' | 'currency' | 'valueMinor' | 'stageId'>[],
  stages: Pick<LeadStageDto, 'id' | 'probability'>[],
  records?: DashboardRecordCollector,
): DashboardFollowUps {
  const result: DashboardFollowUps = { today };
  const contacts = new Map<string, string>();
  const converted = new Map(leads?.map(l => [l.id, l.convertedCustomerId]));
  function touch(id: string, day: string) {
    if (day <= today && day > (contacts.get(id) ?? '')) contacts.set(id, day);
  }
  for (const a of activities ?? []) {
    if (a.status !== 'completed' || !a.completedAt) continue;
    const day = localDay(new Date(a.completedAt), zone);
    if (a.leadId && leads) {
      touch(a.leadId, day);
      const linked = converted.get(a.leadId);
      if (linked && customers) touch(linked, day);
    } else if (!a.leadId && a.customerId && customers) touch(a.customerId, day);
  }
  function quiet(rows: { id: string; name: string; since: string }[], days: number, source: 'coldLeads' | 'inactiveCustomers') {
    if (!activities) return null;
    const cutoff = shift(today, -days);
    const list = rows
      .map(({ id, name, since }) => {
        const last = contacts.get(id) ?? null;
        return { id, name, last, since: last && last > since ? last : since };
      })
      .filter(r => r.since <= cutoff)
      .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
    if (records) for (const row of list) records.add(source, { id: row.id, label: row.name, date: row.since });
    return { count: list.length, rows: list.slice(0, 5) };
  }
  if (customers)
    result.inactive = quiet(
      customers.filter(c => c.status === 'active').map(c => ({ id: c.id, name: c.companyName, since: c.joinedDate || localDay(new Date(c.createdAt), zone) })),
      90,
      'inactiveCustomers',
    );
  if (leads) {
    result.cold = quiet(
      leads.filter(l => l.status === 'open' && !l.convertedCustomerId).map(l => ({ id: l.id, name: l.name, since: localDay(new Date(l.createdAt), zone) })),
      14,
      'coldLeads',
    );
    const through = shift(today, 29);
    const byCurrency = new Map<string, { currency: string; amountMinor: number; weightedMinor: number; count: number }>();
    const probabilities = new Map(stages.map(s => [s.id, s.probability]));
    const open = deals
      .filter(d => !d.closedAt && d.status !== 'won' && d.status !== 'lost' && d.expectedClose >= today && d.expectedClose <= through)
      .sort((a, b) => a.expectedClose.localeCompare(b.expectedClose) || a.id.localeCompare(b.id));
    for (const d of open) {
      const row = byCurrency.get(d.currency) ?? { currency: d.currency, amountMinor: 0, weightedMinor: 0, count: 0 };
      row.count++;
      row.amountMinor = planningSum(row.amountMinor, d.valueMinor);
      row.weightedMinor = planningSum(row.weightedMinor, weightedDealMinor(d.valueMinor, probabilities.get(d.stageId) ?? 0));
      byCurrency.set(row.currency, row);
      records?.add('closures', { id: d.id, label: d.name, date: d.expectedClose, amount: { currency: d.currency, amountMinor: d.valueMinor } });
    }
    result.closures = {
      through,
      totals: [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
      rows: open.slice(0, 5).map(({ id, name, expectedClose, currency, valueMinor }) => ({ id, name, expectedClose, currency, valueMinor })),
    };
  }
  return result;
}
