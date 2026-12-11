/**
 * Centralized, strongly typed TanStack Query Key Factory.
 * Guarantees every query hook, mutation invalidation, and SSE realtime channel
 * references the exact same cache key prefixes.
 */
export const queryKeys = {
  workspace: {
    bootstrap: ['workspace-bootstrap'] as const,
    taskComments: (taskId?: string) => (taskId ? (['task-comments', taskId] as const) : (['task-comments'] as const)),
  },
  crm: {
    customers: ['crm-customers'] as const,
    customerGroups: ['crm-customer-groups'] as const,
    customer360: (customerId?: string) => (customerId ? (['crm-customer-360', customerId] as const) : (['crm-customer-360'] as const)),
    customFields: ['crm-custom-fields'] as const,
    leadsPipeline: ['crm-leads-pipeline'] as const,
    timeEntries: ['crm-time-entries'] as const,
    expenseCategories: ['crm-expense-categories'] as const,
    expenses: ['crm-expenses'] as const,
    projectFinancials: ['crm-project-financials'] as const,
  },
  billing: {
    all: ['billing'] as const,
    invoices: ['billing', 'invoices'] as const,
    estimates: ['billing', 'estimates'] as const,
    creditNotes: ['billing', 'credit-notes'] as const,
    catalog: ['billing', 'catalog'] as const,
    recurring: ['billing', 'recurring'] as const,
  },
  payments: {
    all: ['payments'] as const,
  },
  engagement: {
    proposals: ['proposals'] as const,
    proposalTemplates: ['proposal-templates'] as const,
    contracts: ['contracts'] as const,
    contractTemplates: ['contract-templates'] as const,
    projectDiscussions: ['project-discussions'] as const,
  },
  helpdesk: {
    all: ['helpdesk'] as const,
    tickets: ['helpdesk', 'tickets'] as const,
    queueCounts: (workspaceId: string) => ['helpdesk', 'queue-counts', workspaceId] as const,
    staffTickets: ['staff-tickets'] as const,
    kb: ['kb'] as const,
  },
  notifications: {
    all: ['notifications'] as const,
    unreadCount: (userId: string) => ['notifications', 'unread-count', userId] as const,
    inbox: (userId: string, page: number, onlyUnread: boolean) => ['notifications', 'inbox', userId, page, onlyUnread] as const,
  },
  files: {
    all: ['files'] as const,
    byProject: (projectId: string) => ['files', projectId] as const,
  },
  reports: {
    all: ['reports'] as const,
  },
  platform: {
    all: ['platform'] as const,
  },
  migrations: {
    jobs: ['migrations', 'jobs'] as const,
  },
} as const;
