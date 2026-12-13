import { dashboardActionPermissions, type DashboardLayouts, type StaffDashboardActionItem, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import { AlertCircle, ArrowRight, Clock, Users, UserRound } from 'lucide-react';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
  retry: () => void;
}

const firstDate = { Due: 'Earliest due date', Submitted: 'First submitted', Expires: 'First expiry', Opened: 'First opened' };

export function TodayPanel({ summary, role, onNavigate, retry }: Props) {
  const { date, money } = useLocale();
  const permitted = summary.actionCenter.filter(item => dashboardActionPermissions[item.route].every(p => role.permissions.includes(p)));
  const incomplete = summary.unavailable.some(section => section !== 'campaigns');
  function row(item: StaffDashboardActionItem) {
    const Icon = item.severity === 'danger' ? AlertCircle : Clock;
    return (
      <li key={item.id}>
        <a
          className="today-action"
          data-severity={item.severity}
          href={buildWorkspacePath(item.route, item.routeParams)}
          onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            onNavigate(item.route, item.routeParams);
          }}
        >
          <Icon size={16} aria-hidden />
          <span>
            <span className="today-title">
              <strong>{item.title}</strong>
              {item.amounts.map(({ currency, amountMinor }) => (
                <span className="today-amount" key={currency}>
                  {money(amountMinor, currency)} {currency}
                </span>
              ))}
            </span>
            <span className="today-date">
              {item.count > 1 ? firstDate[item.dateLabel] : item.dateLabel} <time dateTime={item.date}>{date(item.date)}</time>
            </span>
          </span>
          <span className="today-link">
            {item.subtitle} <ArrowRight size={13} aria-hidden />
          </span>
        </a>
      </li>
    );
  }
  return (
    <section aria-label="Today">
      <div className="dashboard-heading">
        <h2 className="sec">Today</h2>
        <span>{date(summary.today)}</span>
        {!permitted.length && !incomplete && <span>No current alerts</span>}
        {incomplete && (
          <span role="alert">
            Some alerts are unavailable.{' '}
            <button type="button" className="link" onClick={retry}>
              Retry alerts
            </button>
          </span>
        )}
      </div>
      <div className="today-groups">
        {(['mine', 'team'] as const).map(scope => {
          const items = permitted.filter(item => item.scope === scope);
          if (!items.length) return null;
          const Icon = scope === 'mine' ? UserRound : Users;
          const label = scope === 'mine' ? 'My work' : 'Team work';
          return (
            <section className="panel today-group" aria-label={label} key={scope}>
              <h3>
                <Icon size={14} aria-hidden />
                {label}
              </h3>
              <ul>{items.slice(0, 2).map(row)}</ul>
              {items.length > 2 && (
                <details>
                  <summary>
                    {items.length - 2} more {items.length === 3 ? 'alert' : 'alerts'}
                  </summary>
                  <ul>{items.slice(2).map(row)}</ul>
                </details>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}
