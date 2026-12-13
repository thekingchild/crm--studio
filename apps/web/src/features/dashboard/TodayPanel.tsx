import { dashboardActionPermissions, type DashboardLayouts, type StaffDashboardActionItem, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import { AlertCircle, ArrowRight, Clock, Users, UserRound } from 'lucide-react';
import { useLocale } from '../../components/Localization.js';
import { actionLink } from './dashboard-links.js';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
  retry: () => void;
}

const firstDate = { Due: 'Earliest due date', Submitted: 'First submitted', Expires: 'First expiry', Opened: 'First opened' };

const alertTitles: Record<string, [string, string]> = {
  'finance-overdue-invoices': ['{count} overdue invoice', '{count} overdue invoices'],
  'finance-pending-proofs': ['{count} pending payment proof', '{count} pending payment proofs'],
  'crm-overdue-followups': ['{count} overdue lead follow-up', '{count} overdue lead follow-ups'],
  'crm-followups': ['{count} lead follow-up', '{count} lead follow-ups'],
  'crm-pending-client-regs': ['{count} pending client registration', '{count} pending client registrations'],
  'pm-overdue-tasks': ['{count} overdue task', '{count} overdue tasks'],
  'engagement-expiring-contracts': ['{count} expiring contract', '{count} expiring contracts'],
  'helpdesk-breached': ['{count} overdue support ticket', '{count} overdue support tickets'],
  'helpdesk-urgent': ['{count} urgent support ticket', '{count} urgent support tickets'],
};

export function TodayPanel({ summary, role, onNavigate, retry }: Props) {
  const { date, money, t, plural } = useLocale();
  const permitted = summary.actionCenter.filter(item => dashboardActionPermissions[item.route].every(p => role.permissions.includes(p)));
  const incomplete = summary.unavailable.some(section => section !== 'campaigns');
  function row(item: StaffDashboardActionItem) {
    const { href, params } = actionLink(item);
    const title = alertTitles[params.dashboard];
    const Icon = item.severity === 'danger' ? AlertCircle : Clock;
    return (
      <li key={item.id}>
        <a
          className="today-action"
          data-severity={item.severity}
          href={href}
          onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            onNavigate(item.route, params);
          }}
        >
          <Icon size={16} aria-hidden />
          <span>
            <span className="today-title">
              <strong>{title ? plural(item.count, ...title) : item.title}</strong>
              {item.amounts.map(({ currency, amountMinor }) => (
                <span className="today-amount" key={currency}>
                  {money(amountMinor, currency)} {currency}
                </span>
              ))}
            </span>
            <span className="today-date">
              {t(item.count > 1 ? firstDate[item.dateLabel] : item.dateLabel)} <time dateTime={item.date}>{date(item.date)}</time>
            </span>
          </span>
          <span className="today-link">
            {t(item.subtitle)} <ArrowRight size={13} aria-hidden />
          </span>
        </a>
      </li>
    );
  }
  return (
    <section aria-label={t('Today')}>
      <div className="dashboard-heading">
        <h2 className="sec">{t('Today')}</h2>
        <span>{date(summary.today)}</span>
        {!permitted.length && !incomplete && <span>{t('No current alerts')}</span>}
        {incomplete && (
          <span role="alert">
            {t('Some alerts are unavailable.')}{' '}
            <button type="button" className="link" onClick={retry}>
              {t('Retry alerts')}
            </button>
          </span>
        )}
      </div>
      <div className="today-groups">
        {(['mine', 'team'] as const).map(scope => {
          const items = permitted.filter(item => item.scope === scope);
          if (!items.length) return null;
          const Icon = scope === 'mine' ? UserRound : Users;
          const label = t(scope === 'mine' ? 'My work' : 'Team work');
          return (
            <section className="panel today-group" aria-label={label} key={scope}>
              <h3>
                <Icon size={14} aria-hidden />
                {label}
              </h3>
              <ul>{items.slice(0, 2).map(row)}</ul>
              {items.length > 2 && (
                <details>
                  <summary>{plural(items.length - 2, '{count} more alert', '{count} more alerts')}</summary>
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
