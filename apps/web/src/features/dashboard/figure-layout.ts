import {
  arrangeFigures,
  dashboardIndicators,
  defaultWidget,
  type BuiltInWidget,
  type DashboardIndicator,
  type DashboardLayouts,
  type DashboardWidget,
} from '@crm-studio/shared';

export const figureLabels: Record<DashboardIndicator, string> = {
  collections: 'Net collections',
  receivables: 'Outstanding receivables',
  pipeline: 'Pipeline value',
  profit: 'Net profit',
  customers: 'Active customers',
  expenses: 'Expenses',
  projects: 'Active projects',
  tasks: 'Open tasks',
  tickets: 'Open tickets',
  proposals: 'Open proposals',
  contracts: 'Contracts awaiting signature',
  estimates: 'Open estimates',
  campaigns: 'Emails sent',
};

interface Starter {
  label: string;
  figures: DashboardIndicator[];
  widgets: BuiltInWidget[];
}
export const starters: Starter[] = [
  {
    label: 'Owner',
    figures: ['collections', 'receivables', 'pipeline', 'profit', 'customers'],
    widgets: ['revenue', 'invoices', 'goals', 'followups', 'workload', 'support'],
  },
  { label: 'Finance', figures: ['collections', 'receivables', 'expenses', 'profit'], widgets: ['revenue', 'invoices', 'receivables', 'goals'] },
  { label: 'Sales', figures: ['pipeline', 'customers', 'proposals', 'estimates', 'contracts'], widgets: ['pipeline', 'followups', 'goals', 'documents'] },
  {
    label: 'Project manager',
    figures: ['projects', 'tasks', 'contracts'],
    widgets: ['deadlines', 'workload', 'projects', 'distribution', 'activity', 'goals'],
  },
  { label: 'Support', figures: ['tickets', 'tasks', 'customers'], widgets: ['support', 'deadlines', 'activity'] },
];

export function starterWidgets(starter: Starter, library: Pick<DashboardLayouts, 'available' | 'role'>): DashboardWidget[] {
  const indicators = dashboardIndicators(p => library.role.permissions.includes(p));
  const pins = starter.figures.filter(id => indicators.includes(id));
  const widgets: BuiltInWidget[] = ['attention', 'metrics', ...starter.widgets];
  return widgets
    .filter(id => library.available.includes(id))
    .map(id => {
      const widget = defaultWidget(id);
      if (id === 'metrics' && pins.length)
        widget.figures = arrangeFigures(
          indicators,
          pins.map(id => ({ id, placement: 'pin', width: 'single' })),
        );
      return widget;
    });
}
