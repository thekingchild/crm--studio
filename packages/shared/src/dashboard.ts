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

export interface StaffDashboardFinanceSection {
  netCollectedMinor: number;
  invoicedMinor: number;
  outstandingArMinor: number;
  overdueArMinor: number;
  overdueCount: number;
  mrrMinor: number;
  expensesMinor: number;
  netProfitMinor?: number;
  collectionRatePct: number;
  monthlyCashflow: Array<{
    month: string;
    label: string;
    invoicedMinor: number;
    collectedMinor: number;
    expensesMinor: number;
  }>;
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

export interface StaffDashboardCrmSection {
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

export interface StaffDashboardProjectsSection {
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
