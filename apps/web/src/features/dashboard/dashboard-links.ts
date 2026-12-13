import { dashboardSources, type DashboardSource, type StaffDashboardActionItem, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import { buildWorkspacePath } from '../../lib/router.js';

interface Selection {
  bucket?: string;
  stage?: string;
  priority?: string;
  status?: string;
  currency?: string;
  customer?: string;
}

export function dashboardLink(summary: StaffDashboardSummaryDto, metric: DashboardSource, selection: Selection = {}) {
  const dashboard = metric === 'tasks' && (selection.status || selection.priority) ? 'distribution' : metric;
  const { route, period } = dashboardSources[dashboard];
  const params: Record<string, string> = { dashboard, ...selection };
  if (period) Object.assign(params, { range: summary.range.key, from: summary.range.from, to: summary.range.to });
  if (['collections', 'expenses', 'invoiced', 'invoices', 'receivables', 'pipeline'].includes(dashboard)) params.base = summary.currency;
  return { route, params, href: buildWorkspacePath(route, params) };
}

export function actionLink(item: StaffDashboardActionItem) {
  const dashboard = item.id === 'pm-my-overdue-tasks' ? 'pm-overdue-tasks' : item.id.replace(/-mine$/, '');
  const params = { dashboard, scope: item.scope };
  return { route: item.route, params, href: buildWorkspacePath(item.route, params) };
}
