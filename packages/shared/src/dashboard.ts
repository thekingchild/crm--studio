import type { ArAgingBucketTotals, ReportDateRange } from './operations.js';
import type { Permission } from './constants.js';

// One access rule for the layout catalog and the live summary, including composite measures.
export function dashboardIndicators(can: (permission: Permission) => boolean) {
  const access = {
    collections: can('payments:read'),
    receivables: can('invoices:read'),
    pipeline: can('leads:read'),
    profit: can('payments:read') && can('expenses:read'),
    customers: can('customers:read'),
    expenses: can('expenses:read'),
    projects: can('projects:read'),
    tasks: can('tasks:read'),
    tickets: can('tickets:read'),
    proposals: can('proposals:read'),
    contracts: can('contracts:read'),
    estimates: can('estimates:read'),
    campaigns: can('campaigns:read'),
  };
  return (Object.keys(access) as Array<keyof typeof access>).filter(key => access[key]);
}
export type DashboardIndicator = ReturnType<typeof dashboardIndicators>[number];

export type DashboardRangeKey = '7d' | '30d' | '90d' | 'mtd' | 'ytd' | '12m' | 'all' | 'custom';
export interface DashboardComparisonWindow {
  previous: ReportDateRange | null;
  status: 'complete' | 'today' | 'future';
}

// Monetary figures and their cumulative trend points use the summary's currency in minor units.
export interface DashboardComparison {
  previous: number | null;
  trend: Array<{ through: string; value: number }>;
  reason?: 'history' | 'exchange' | 'overflow';
}
export type DashboardSectionKey = 'finance' | 'crm' | 'engagement' | 'projects' | 'helpdesk' | 'campaigns';

// Payment review requires access to the queue as well as the approval permission.
export const dashboardActionPermissions = {
  invoices: ['invoices:read'],
  payments: ['payments:read', 'payments:approve'],
  leads: ['leads:read'],
  tasks: ['tasks:read'],
  mytasks: ['tasks:read'],
  helpdesk: ['tickets:read'],
  contracts: ['contracts:read'],
  settings: ['client_registrations:manage'],
} satisfies Record<string, Permission[]>;

export interface StaffDashboardActionItem {
  scope: 'mine' | 'team';
  count: number;
  date: string;
  dateLabel: 'Due' | 'Submitted' | 'Expires' | 'Opened';
  amounts: Array<{ currency: string; amountMinor: number }>;
  id: string;
  severity: 'info' | 'warning' | 'danger' | 'success';
  category: 'billing' | 'crm' | 'projects' | 'engagement' | 'helpdesk';
  title: string;
  subtitle: string;
  route: keyof typeof dashboardActionPermissions;
  routeParams?: Record<string, string>;
}

export interface DashboardFinanceCurrency {
  currency: string;
  missingRate: boolean;
  invoicedMinor: number;
  netCollectedMinor: number;
  expensesMinor: number;
  mrrMinor: number;
  churnMinor: number;
  aging: ArAgingBucketTotals;
}

export interface DashboardCashForecast {
  asOf: string;
  currency: string;
  openingMinor: number;
  pending: number;
  unscheduledBills: number;
  horizons: Array<{ days: number; through: string; collectionsMinor: number; billsMinor: number; closingMinor: number }>;
}

export interface StaffDashboardFinanceSection {
  reports: boolean;
  byCurrency: DashboardFinanceCurrency[];
  aging?: ArAgingBucketTotals;
  settlement?: { issued: number; settled: number };
  mrrAsOf?: string;
  churnUnavailable?: boolean;
  forecast?: DashboardCashForecast | null;
  comparisons?: Partial<Record<'collections' | 'expenses' | 'profit', DashboardComparison>>;
  netCollectedMinor: number;
  invoicedMinor: number;
  outstandingArMinor: number;
  overdueArMinor: number;
  overdueCount: number;
  mrrMinor: number;
  expensesMinor: number;
  netProfitMinor?: number;
  collectionRatePct: number | null;
  monthlyCashflow: Array<{
    month: string;
    label: string;
    invoicedMinor: number;
    collectedMinor: number;
    expensesMinor: number;
  }>;
  invoiceStatusMissingRates?: string[];
  invoiceStatusBreakdown: Array<{
    status: string;
    label: string;
    count: number;
    amountMinor: number;
    color: string;
  }>;
  upcomingDueInvoices: Array<{
    id: string;
    invoiceNumber: string;
    customerName: string;
    dueDate: string;
    status: string;
    currency: string;
    balanceDueMinor: number;
    isOverdue: boolean;
  }>;
  recentPayments: Array<{
    id: string;
    reference: string;
    customerName: string;
    paymentDate: string;
    method: string;
    currency: string;
    amountMinor: number;
    status: string;
  }>;
}

interface DashboardInactiveList {
  count: number;
  rows: { id: string; name: string; since: string; last: string | null }[];
}
export interface DashboardFollowUps {
  previousConversion?: { won: number; lost: number };
  teamDeals?: boolean;
  today: string;
  inactive?: DashboardInactiveList | null;
  cold?: DashboardInactiveList | null;
  closures?: {
    through: string;
    totals: { currency: string; amountMinor: number; weightedMinor: number; count: number }[];
    rows: { id: string; name: string; expectedClose: string; currency: string; valueMinor: number }[];
  };
  revenue?:
    | {
        currency: string;
        totalMinor: number;
        active: number;
        previous: number | null;
        retained: number | null;
        top: { id: string; name: string; amountMinor: number }[];
      }[]
    | null;
}

export interface StaffDashboardCrmSection {
  followUps?: DashboardFollowUps;
  conversion?: Array<{ month: string; won: number; lost: number }>;
  unconvertedCurrencies?: string[];
  totalCustomers: number;
  activeCustomers: number;
  newCustomersInRange: number;
  openLeadsCount: number;
  wonLeadsInRange: number;
  pipelineValueMinor: number;
  weightedPipelineMinor: number;
  winRatePct: number;
  pendingClientRegistrations: number;
  pipelineStages: Array<{
    id: string;
    name: string;
    color: string;
    probability: number;
    count: number;
    valueMinor: number;
    weightedMinor: number;
  }>;
  recentLeads: Array<{
    id: string;
    name: string;
    company: string;
    stageName: string;
    stageColor: string;
    valueMinor: number;
    currency: string;
    nextFollowUpAt: string | null;
  }>;
}

export interface StaffDashboardEngagementSection {
  openProposals: number;
  acceptedProposalsInRange: number;
  proposalValueMinor: number;
  openEstimates: number;
  activeContracts: number;
  expiringContractsCount: number;
  pendingSignatures: number;
  recentDocuments: Array<{
    id: string;
    kind: 'proposal' | 'estimate' | 'contract';
    number: string;
    title: string;
    customerName: string;
    status: string;
    amountMinor: number | null;
    currency: string;
    dueOrExpiryDate: string | null;
  }>;
}

export interface DashboardWorkload {
  through: string;
  risks: Array<{ id: string; name: string; reasons: Array<'flagged' | 'project' | 'milestone' | 'task'> }>;
  deadlines: Array<{ kind: 'milestone' | 'task' | 'subtask'; id: string; name: string; parent: string; targetId: string; date: string }>;
  meetings?: Array<{ id: string; title: string; target: string; lead: boolean; targetId: string; at: string }> | null;
  meetingDay?: string;
  members: Array<{
    userId: string | null;
    name: string | null;
    tasks: number;
    subtasks: number;
    estimateMinutes: number;
    missingEstimates: number;
    billableMinutes: number;
    nonBillableMinutes: number;
  }>;
  estimateMinutes: number;
  missingEstimates: number;
  openSubtasks: number;
  billableMinutes: number;
  nonBillableMinutes: number;
}

export interface StaffDashboardProjectsSection {
  workload?: DashboardWorkload;
  activeProjects: number;
  onTrackProjects: number;
  atRiskProjects: number;
  totalOpenTasks: number;
  myOpenTasks: number;
  overdueTasks: number;
  completedInRange: number;
  completionRatePct: number;
  billableHoursInRange: number;
  taskStatusBreakdown: Array<{
    status: string;
    label: string;
    count: number;
    color: string;
  }>;
  taskPriorityBreakdown: Array<{
    priority: string;
    label: string;
    count: number;
    color: string;
  }>;
  projectHealth: Array<{
    id: string;
    key: string;
    name: string;
    color: string;
    icon: string;
    status: string;
    dueDate: string | null;
    totalTasks: number;
    doneTasks: number;
    progressPct: number;
    overdueTasks: number;
  }>;
  upcomingTasks: Array<{
    id: string;
    key: string;
    title: string;
    projectId: string;
    projectName: string;
    status: string;
    priority: string;
    dueDate: string | null;
    isOverdue: boolean;
    assigneeId: string | null;
  }>;
}

export interface StaffDashboardHelpdeskSection {
  openTickets: number;
  urgentTickets: number;
  unassignedTickets: number;
  slaBreachedCount: number;
  createdInRange: number;
  resolvedInRange: number;
  ticketStatusBreakdown: Array<{
    status: string;
    label: string;
    count: number;
    color: string;
  }>;
  recentTickets: Array<{
    id: string;
    ticketNumber: string;
    subject: string;
    customerName: string;
    priority: string;
    status: string;
    updatedAt: string;
  }>;
}

export interface StaffDashboardCampaignsSection {
  comparison?: DashboardComparison;
  campaignsSentInRange: number;
  emailsSentInRange: number;
  avgOpenRatePct: number;
  avgClickRatePct: number;
  recentCampaigns: Array<{
    id: string;
    name: string;
    status: string;
    sentCount: number;
    openRatePct: number;
    clickRatePct: number;
    updatedAt: string;
  }>;
}

export interface StaffDashboardSummaryDto {
  range: {
    comparison?: DashboardComparisonWindow;
    key: DashboardRangeKey;
    label: string;
    from: string;
    to: string;
  };
  currency: string;
  generatedAt: string;
  today: string;
  indicators: DashboardIndicator[];
  unavailable: DashboardSectionKey[];
  modules: {
    finance: boolean;
    crm: boolean;
    engagement: boolean;
    projects: boolean;
    helpdesk: boolean;
    campaigns: boolean;
  };
  actionCenter: StaffDashboardActionItem[];
  finance?: StaffDashboardFinanceSection;
  crm?: StaffDashboardCrmSection;
  engagement?: StaffDashboardEngagementSection;
  projects?: StaffDashboardProjectsSection;
  helpdesk?: StaffDashboardHelpdeskSection;
  campaigns?: StaffDashboardCampaignsSection;
}
