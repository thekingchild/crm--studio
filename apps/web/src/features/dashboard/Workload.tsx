import type { DashboardLayouts, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';
import './workload.css';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
  zone: string;
}

const riskText = {
  flagged: 'Marked at risk',
  project: 'Project past due',
  milestone: 'Overdue milestone',
  task: 'Overdue task or subtask',
};

function ShortList({ items }: { items: ReactNode[] }) {
  const { plural } = useLocale();
  if (!items.length) return null;
  return (
    <>
      <ul>{items.slice(0, 3)}</ul>
      {items.length > 3 && (
        <details>
          <summary>{plural(items.length - 3, '{count} more item', '{count} more items')}</summary>
          <ul>{items.slice(3)}</ul>
        </details>
      )}
    </>
  );
}

function clock(locale: string, zone: string) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, timeStyle: 'short' });
  } catch {
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', timeStyle: 'short' });
  }
}

export function Workload({ summary, role, onNavigate, zone }: Props) {
  const { t, plural, date, locale } = useLocale();
  const { projects, indicators, today, range } = summary;
  const work = projects?.workload;
  const can = (permission: string) => role.permissions.includes(permission);
  const tasks = can('tasks:read') && indicators.includes('tasks');
  const project = can('projects:read') && indicators.includes('projects');
  if (!work || !projects || (!tasks && !project)) return null;
  const time = clock(locale, zone);
  const meetings = work.meetings?.filter(m => can(m.lead ? 'leads:read' : 'customers:read'));
  const risks = project ? work.risks.map(r => ({ ...r, reasons: r.reasons.filter(reason => tasks || reason !== 'task') })).filter(r => r.reasons.length) : [];
  const deadlines = work.deadlines.filter(d => (d.kind === 'milestone' ? project : tasks));
  const number = (n: number) => n.toLocaleString(locale);
  const duration = (n: number) => t('{minutes} min', { minutes: number(n) });
  const effort = (row: { tasks: number; estimateMinutes: number; missingEstimates: number }) => {
    if (!row.tasks) return '—';
    if (row.tasks === row.missingEstimates) return t('No estimate');
    return (
      duration(row.estimateMinutes) +
      (row.missingEstimates ? ' · ' + plural(row.missingEstimates, '{count} missing estimate', '{count} missing estimates') : '')
    );
  };
  const members = work.members.filter(row => (tasks && (row.tasks || row.subtasks)) || (project && (row.billableMinutes || row.nonBillableMinutes)));
  function link(key: string, route: string, params: Record<string, string>, title: string, detail: string, late = false) {
    return (
      <li key={key}>
        <a
          href={buildWorkspacePath(route, params)}
          onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            onNavigate(route, params);
          }}
        >
          <span>
            <strong>{title}</strong>
            <span data-late={late}>{detail}</span>
          </span>
          <ArrowUpRight size={14} aria-hidden />
        </a>
      </li>
    );
  }
  return (
    <section className="panel dashboard-workload">
      <div className="panel-h">
        <h2>{t('Project risks and workload')}</h2>
        <span className="muted">{date(today)}</span>
      </div>
      <div className="panel-b">
        {project && (
          <>
            <h3>
              {t('Projects at risk')} · {number(risks.length)}
            </h3>
            {!risks.length && <p>{t('No current project risks.')}</p>}
            <ShortList
              items={risks.map(r =>
                link(r.id, 'project', { id: r.id, tab: 'overview' }, r.name, r.reasons.map(reason => t(riskText[reason])).join(' · '), true),
              )}
            />
          </>
        )}
        <h3>
          {t('Deadlines')} · {number(deadlines.length)}
        </h3>
        <p>{[tasks && t('Overdue and due today'), project && t('Milestones through {date}', { date: date(work.through) })].filter(Boolean).join(' · ')}</p>
        <ShortList
          items={deadlines.map(d => {
            const milestone = d.kind === 'milestone';
            const when = d.date < today ? t('Overdue') : d.date === today ? t('Today') : t('Upcoming');
            const kind = t(milestone ? 'Milestone' : d.kind === 'task' ? 'Task' : 'Subtask');
            return link(
              d.kind + d.id,
              milestone ? 'project' : 'tasks',
              milestone ? { id: d.targetId, tab: 'timeline', milestone: d.id } : { task: d.targetId },
              d.name,
              [when, date(d.date), kind, d.parent].join(' · '),
              d.date < today,
            );
          })}
        />
        {work.meetingDay && (can('customers:read') || can('leads:read')) && (
          <>
            <h3>
              {t('My meetings today')} · {date(work.meetingDay)}
            </h3>
            {meetings ? (
              meetings.length ? (
                <ShortList
                  items={meetings.map(m =>
                    link(
                      m.id,
                      m.lead ? 'leads' : 'customer',
                      m.lead ? { id: m.targetId, activity: m.id } : { id: m.targetId, tab: 'activities', activity: m.id },
                      m.title,
                      [time.format(new Date(m.at)), time.resolvedOptions().timeZone, m.target].join(' · '),
                    ),
                  )}
                />
              ) : (
                <p>{t('No open meetings today.')}</p>
              )
            ) : (
              <p role="status">{t('Meetings unavailable.')}</p>
            )}
          </>
        )}
        <h3>{t('Team workload')}</h3>
        <p>
          {t('Active projects only.')}
          {tasks && ' ' + t('Current assignments. Estimates apply to parent tasks only.')}
          {project && ' ' + t('Time by start date (UTC)')} {project && (range.key === 'all' ? t('All time') : date(range.from) + ' – ' + date(range.to))}
        </p>
        {members.length ? (
          <div className="workload-grid">
            <div className="workload-totals">
              {tasks && (
                <>
                  <span>
                    {t('Open tasks')}
                    <strong>{number(projects.totalOpenTasks)}</strong>
                  </span>
                  <span>
                    {t('Open subtasks')}
                    <strong>{number(work.openSubtasks)}</strong>
                  </span>
                  <span>
                    {t('Estimated effort')}
                    <strong>{effort({ tasks: projects.totalOpenTasks, ...work })}</strong>
                  </span>
                </>
              )}
              {project && (
                <>
                  <span>
                    {t('Billable')}
                    <strong>{duration(work.billableMinutes)}</strong>
                  </span>
                  <span>
                    {t('Non-billable')}
                    <strong>{duration(work.nonBillableMinutes)}</strong>
                  </span>
                </>
              )}
            </div>
            <details>
              <summary>{t('By assignee and time owner')}</summary>
              <ul>
                {members.map(row => (
                  <li key={row.userId ?? 'unassigned'} className="workload-owner">
                    <strong>{row.name ?? t(row.userId ? 'Former member' : 'Unassigned')}</strong>
                    {tasks && (
                      <span>
                        {plural(row.tasks, '{count} task', '{count} tasks')} · {plural(row.subtasks, '{count} subtask', '{count} subtasks')} ·{' '}
                        {t('Estimated effort')} {effort(row)}
                      </span>
                    )}
                    {project && row.userId && (
                      <span>
                        {t('Billable')} {duration(row.billableMinutes)} · {t('Non-billable')} {duration(row.nonBillableMinutes)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        ) : (
          <p>{t('No matching assignments or time entries.')}</p>
        )}
      </div>
    </section>
  );
}
