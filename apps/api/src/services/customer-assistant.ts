import {
  containsCredentials,
  createLocalization,
  type AuthSessionPayload,
  type CustomerDraft,
  type CustomerSummaryOptions,
  type SalesActivityDto,
} from '@crm-studio/shared';
import type { SalesDependencies } from '../routes/sales.js';
import { customerActivities, customerTimeline } from './customer-timeline.js';
import { can } from './sales-rules.js';

// Extract only plain, bounded quotations locally. Never pass CRM free text to a provider.
function excerpt(text: string, limit: number) {
  const value = text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
}
function activityLink(customerId: string, id: string) {
  return '/customers/' + customerId + '?tab=activities&activity=' + id;
}
const newest = (a: SalesActivityDto, b: SalesActivityDto) => b.completedAt!.localeCompare(a.completedAt!) || a.id.localeCompare(b.id);

export async function historyActivities(deps: SalesDependencies, session: AuthSessionPayload, customerId: string) {
  const rows = await customerActivities(deps, session, customerId);
  // Don't propagate a converted lead's more restrictive content into customer notes.
  return rows.filter(a => a.customerId === customerId && !a.leadId && a.status !== 'cancelled' && !containsCredentials(a.title));
}
export function meetingChoices(rows: SalesActivityDto[], customerId: string): CustomerSummaryOptions['meetings'] {
  return rows
    .filter(a => a.kind === 'meeting' && a.status === 'completed' && a.completedAt && a.outcome.trim() && !containsCredentials(a.outcome))
    .sort(newest)
    .slice(0, 20)
    .map(a => ({ id: a.id, at: a.completedAt!, title: excerpt(a.title, 100), href: activityLink(customerId, a.id) }));
}

export async function customerSummary(
  deps: SalesDependencies,
  session: AuthSessionPayload,
  customerId: string,
  approved: string[],
): Promise<Omit<CustomerDraft, 'reviewToken'> | null> {
  const rows = await historyActivities(deps, session, customerId);
  const choices = meetingChoices(rows, customerId);
  if (approved.some(id => !choices.some(m => m.id === id))) return null;
  const { t, date, day } = createLocalization({ ...session.user.prefs, timezone: session.user.timezone });
  const when = (at: string) => date(day(new Date(at)));
  const sources: CustomerDraft['sources'] = [];
  const missing: CustomerDraft['missing'] = [];
  function cite(a: SalesActivityDto, at: string, kind: 'activity' | 'meeting' | 'next') {
    const title = excerpt(a.title, 96);
    sources.push({ kind, title, at, href: activityLink(customerId, a.id) });
    return { title, date: when(at) };
  }
  const recent = rows
    .filter(a => a.status === 'completed' && a.completedAt && a.kind !== 'meeting')
    .sort(newest)
    .slice(0, 3);
  const meetings = rows.filter(a => approved.includes(a.id));
  const lines = [...recent, ...meetings].sort(newest).map(a => {
    if (a.kind === 'meeting') return t('Meeting {date} · {title} — “{outcome}”', { ...cite(a, a.completedAt!, 'meeting'), outcome: excerpt(a.outcome, 180) });
    return t('Completed {date} · {title}', cite(a, a.completedAt!, 'activity'));
  });
  const nextActions = rows
    .filter(a => a.status === 'open')
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id))
    .slice(0, 3)
    .map(a => t('Due {date} · {title}', cite(a, a.dueAt, 'next')));
  if (!lines.length) missing.push('history');
  if (!meetings.length) missing.push('meetingNotes');
  if (!nextActions.length) {
    missing.push('nextActions');
    nextActions.push(t('Confirm the next step with the customer.'));
  }
  // Restricted references remain separate from text that can be shared as a customer note.
  for (const kind of ['invoice', 'ticket'] as const) {
    if (!can(session.user, kind === 'invoice' ? 'invoices:read' : 'tickets:read')) continue;
    const { events } = await customerTimeline(deps, session, customerId, { kind, page: 1, size: 2 });
    for (const event of events) {
      if (!event.href || containsCredentials(event.title)) continue;
      sources.push({ kind, at: event.at, href: event.href, title: excerpt(event.title.split(' · ')[0]!, 64) });
    }
  }
  return { customerId, summary: lines.join('\n'), nextActions, missing, sources, reviewRequired: true };
}
