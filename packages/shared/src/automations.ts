import { PORTAL_TICKET_STATUSES, PORTAL_TICKET_PRIORITIES } from './engagement.js';
import { z } from 'zod';
import { partialSchema } from './zod-helpers.js';

export const AUTOMATION_TRIGGERS = [
  'lead.created',
  'lead.stage_changed',
  'lead.converted',
  'customer.created',
  'invoice.created',
  'invoice.sent',
  'invoice.overdue',
  'invoice.paid',
  'estimate.accepted',
  'proposal.accepted',
  'contract.signed',
  'project.created',
  'task.status_changed',
  'task.completed',
  'ticket.created',
  'ticket.replied',
  'ticket.sla_breached',
  'expense.submitted',
  'expense.approved',
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_TRIGGER_META: Record<AutomationTrigger, { label: string; category: string; description: string }> = {
  'lead.created': { label: 'New Lead Created', category: 'CRM & Sales', description: 'Fires when a lead is added manually or via Web-to-Lead' },
  'lead.stage_changed': { label: 'Lead Stage Changed', category: 'CRM & Sales', description: 'Fires when a lead moves to a different pipeline stage' },
  'lead.converted': { label: 'Lead Converted to Customer', category: 'CRM & Sales', description: 'Fires when a won lead is converted into a customer' },
  'customer.created': { label: 'Customer Created', category: 'CRM & Sales', description: 'Fires when a new customer organization is onboarded' },
  'invoice.created': { label: 'Invoice Created', category: 'Billing & Finance', description: 'Fires when a new invoice is drafted or issued' },
  'invoice.sent': { label: 'Invoice Sent', category: 'Billing & Finance', description: 'Fires when an invoice is dispatched to a client' },
  'invoice.overdue': { label: 'Invoice Overdue', category: 'Billing & Finance', description: 'Fires when an invoice passes its due date unpaid' },
  'invoice.paid': { label: 'Invoice Paid in Full', category: 'Billing & Finance', description: 'Fires when an invoice balance reaches zero' },
  'estimate.accepted': { label: 'Estimate Accepted', category: 'Engagement', description: 'Fires when a client accepts an estimate' },
  'proposal.accepted': { label: 'Proposal Accepted & Signed', category: 'Engagement', description: 'Fires when a client signs a proposal' },
  'contract.signed': { label: 'Contract Signed', category: 'Engagement', description: 'Fires when a legal contract is executed' },
  'project.created': { label: 'Project Created', category: 'Projects & Tasks', description: 'Fires when a new project is initialized' },
  'task.status_changed': { label: 'Task Status Changed', category: 'Projects & Tasks', description: 'Fires when a task moves between statuses' },
  'task.completed': { label: 'Task Completed', category: 'Projects & Tasks', description: 'Fires when a task is marked done' },
  'ticket.created': { label: 'Support Ticket Created', category: 'Helpdesk & SLA', description: 'Fires when a client or staff opens a ticket' },
  'ticket.replied': { label: 'Support Ticket Replied', category: 'Helpdesk & SLA', description: 'Fires when a reply is added to a ticket' },
  'ticket.sla_breached': { label: 'Ticket SLA Breached', category: 'Helpdesk & SLA', description: 'Fires when a ticket breaches its SLA deadline' },
  'expense.submitted': { label: 'Expense Submitted for Approval', category: 'Expenses', description: 'Fires when staff submits an expense report' },
  'expense.approved': { label: 'Expense Approved', category: 'Expenses', description: 'Fires when an expense is approved for reimbursement/billing' },
};

export const AUTOMATION_CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'is_empty',
  'is_not_empty',
] as const;
export type AutomationConditionOperator = (typeof AUTOMATION_CONDITION_OPERATORS)[number];

export const AUTOMATION_CONDITION_OPERATOR_META: Record<
  AutomationConditionOperator,
  { label: string; requiresValue: boolean; valueHint?: string; types: Array<'string' | 'number' | 'enum' | 'boolean'> }
> = {
  equals: { label: 'equals', requiresValue: true, types: ['string', 'number', 'enum', 'boolean'] },
  not_equals: { label: 'does not equal', requiresValue: true, types: ['string', 'number', 'enum', 'boolean'] },
  contains: { label: 'contains', requiresValue: true, valueHint: 'substring to match', types: ['string'] },
  not_contains: { label: 'does not contain', requiresValue: true, valueHint: 'substring to exclude', types: ['string'] },
  starts_with: { label: 'starts with', requiresValue: true, valueHint: 'prefix', types: ['string'] },
  ends_with: { label: 'ends with', requiresValue: true, valueHint: 'suffix', types: ['string'] },
  gt: { label: 'is greater than (>)', requiresValue: true, valueHint: 'number', types: ['number'] },
  gte: { label: 'is at least (≥)', requiresValue: true, valueHint: 'number', types: ['number'] },
  lt: { label: 'is less than (<)', requiresValue: true, valueHint: 'number', types: ['number'] },
  lte: { label: 'is at most (≤)', requiresValue: true, valueHint: 'number', types: ['number'] },
  in: { label: 'is one of', requiresValue: true, valueHint: 'comma-separated values', types: ['string', 'enum', 'number'] },
  not_in: { label: 'is not one of', requiresValue: true, valueHint: 'comma-separated values', types: ['string', 'enum', 'number'] },
  is_empty: { label: 'is empty / missing', requiresValue: false, types: ['string', 'number', 'enum', 'boolean'] },
  is_not_empty: { label: 'is present / not empty', requiresValue: false, types: ['string', 'number', 'enum', 'boolean'] },
};

export const AUTOMATION_CONDITION_LOGICS = ['all', 'any'] as const;
export type AutomationConditionLogic = (typeof AUTOMATION_CONDITION_LOGICS)[number];

export interface AutomationTriggerFieldSpec {
  field: string;
  label: string;
  type: 'string' | 'number' | 'enum' | 'boolean';
  description?: string;
  options?: Array<{ value: string; label: string }>;
  example?: string;
}

const PRIORITY_OPTIONS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

const CURRENCY_OPTIONS = [
  { value: 'NGN', label: 'NGN (₦)' },
  { value: 'USD', label: 'USD ($)' },
  { value: 'GBP', label: 'GBP (£)' },
  { value: 'EUR', label: 'EUR (€)' },
  { value: 'KES', label: 'KES' },
  { value: 'GHS', label: 'GHS' },
  { value: 'ZAR', label: 'ZAR' },
  { value: 'CAD', label: 'CAD' },
];

const TICKET_STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'answered', label: 'Answered' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'closed', label: 'Closed' },
];

const TICKET_SOURCE_OPTIONS = [
  { value: 'portal', label: 'Client Portal' },
  { value: 'email', label: 'Inbound Email' },
  { value: 'staff', label: 'Staff Created' },
  { value: 'api', label: 'API' },
];

export const AUTOMATION_TRIGGER_FIELDS: Record<AutomationTrigger, AutomationTriggerFieldSpec[]> = {
  'lead.created': [
    { field: 'name', label: 'Lead Name', type: 'string', example: 'Adaeze Okafor' },
    { field: 'company', label: 'Company', type: 'string', example: 'Lagos Design Collective' },
    { field: 'email', label: 'Email Address', type: 'string', example: 'adaeze@lagosdesign.ng' },
    { field: 'source', label: 'Lead Source', type: 'string', description: 'e.g. website, referral, web_to_lead', example: 'website' },
    { field: 'stage', label: 'Pipeline Stage', type: 'string', example: 'New' },
    {
      field: 'valueMinor',
      label: 'Estimated Value (minor units)',
      type: 'number',
      description: 'Amount in kobo/cents (100000 = 1,000.00)',
      example: '25000000',
    },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
  ],
  'lead.stage_changed': [
    { field: 'stage', label: 'New Stage', type: 'string', example: 'Proposal Sent' },
    { field: 'previousStage', label: 'Previous Stage', type: 'string', example: 'Qualified' },
    { field: 'company', label: 'Company', type: 'string', example: 'Lagos Design Collective' },
    { field: 'valueMinor', label: 'Deal Value (minor units)', type: 'number', example: '25000000' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
  ],
  'lead.converted': [
    { field: 'company', label: 'Company', type: 'string', example: 'Lagos Design Collective' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'valueMinor', label: 'Won Value (minor units)', type: 'number', example: '25000000' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
  ],
  'customer.created': [
    { field: 'companyName', label: 'Company / Customer Name', type: 'string', example: 'Lagos Design Collective' },
    {
      field: 'type',
      label: 'Customer Type',
      type: 'enum',
      options: [
        { value: 'company', label: 'Company' },
        { value: 'individual', label: 'Individual' },
      ],
      example: 'company',
    },
    {
      field: 'status',
      label: 'Customer Status',
      type: 'enum',
      options: [
        { value: 'active', label: 'Active' },
        { value: 'lead', label: 'Lead' },
        { value: 'inactive', label: 'Inactive' },
      ],
      example: 'active',
    },
    { field: 'currency', label: 'Default Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'email', label: 'Customer Email', type: 'string', example: 'finance@lagosdesign.ng' },
  ],
  'invoice.created': [
    { field: 'invoiceNumber', label: 'Invoice Number', type: 'string', example: 'INV-2026-000142' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'totalMinor', label: 'Total Amount (minor units)', type: 'number', description: 'In kobo/cents (e.g. 100000 = 1,000.00)', example: '85000000' },
    { field: 'balanceDueMinor', label: 'Balance Due (minor units)', type: 'number', example: '85000000' },
    {
      field: 'status',
      label: 'Invoice Status',
      type: 'enum',
      options: [
        { value: 'draft', label: 'Draft' },
        { value: 'sent', label: 'Sent' },
        { value: 'overdue', label: 'Overdue' },
        { value: 'paid', label: 'Paid' },
      ],
      example: 'draft',
    },
  ],
  'invoice.sent': [
    { field: 'invoiceNumber', label: 'Invoice Number', type: 'string', example: 'INV-2026-000142' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'totalMinor', label: 'Total Amount (minor units)', type: 'number', example: '85000000' },
    { field: 'balanceDueMinor', label: 'Balance Due (minor units)', type: 'number', example: '85000000' },
  ],
  'invoice.overdue': [
    { field: 'invoiceNumber', label: 'Invoice Number', type: 'string', example: 'INV-2026-000142' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'balanceDueMinor', label: 'Overdue Balance (minor units)', type: 'number', example: '85000000' },
    { field: 'daysOverdue', label: 'Days Overdue', type: 'number', example: '7' },
    { field: 'reminderCount', label: 'Reminders Sent Count', type: 'number', example: '1' },
  ],
  'invoice.paid': [
    { field: 'invoiceNumber', label: 'Invoice Number', type: 'string', example: 'INV-2026-000142' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'totalMinor', label: 'Total Paid (minor units)', type: 'number', example: '85000000' },
    { field: 'paymentMethod', label: 'Payment Method', type: 'string', example: 'paystack' },
  ],
  'estimate.accepted': [
    { field: 'estimateNumber', label: 'Estimate Number', type: 'string', example: 'EST-2026-000018' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'totalMinor', label: 'Accepted Total (minor units)', type: 'number', example: '45000000' },
  ],
  'proposal.accepted': [
    { field: 'proposalNumber', label: 'Proposal Number', type: 'string', example: 'PRP-2026-000012' },
    { field: 'title', label: 'Proposal Title', type: 'string', example: 'Brand Identity & Web Platform' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
    { field: 'totalMinor', label: 'Total Value (minor units)', type: 'number', example: '120000000' },
  ],
  'contract.signed': [
    { field: 'contractNumber', label: 'Contract Number', type: 'string', example: 'CTR-2026-000009' },
    { field: 'title', label: 'Contract Title', type: 'string', example: 'Annual Retainer MSA' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'valueMinor', label: 'Contract Value (minor units)', type: 'number', example: '240000000' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'NGN' },
  ],
  'project.created': [
    { field: 'name', label: 'Project Name', type: 'string', example: 'Website Redesign 2026' },
    { field: 'key', label: 'Project Key', type: 'string', example: 'WEB' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    {
      field: 'status',
      label: 'Status',
      type: 'enum',
      options: [
        { value: 'active', label: 'Active' },
        { value: 'on_hold', label: 'On Hold' },
        { value: 'completed', label: 'Completed' },
      ],
      example: 'active',
    },
  ],
  'task.status_changed': [
    { field: 'title', label: 'Task Title', type: 'string', example: 'Finalize homepage mockups' },
    {
      field: 'status',
      label: 'New Status',
      type: 'enum',
      options: [
        { value: 'todo', label: 'To Do' },
        { value: 'in_progress', label: 'In Progress' },
        { value: 'in_review', label: 'In Review' },
        { value: 'done', label: 'Done' },
      ],
      example: 'in_review',
    },
    { field: 'priority', label: 'Priority', type: 'enum', options: PRIORITY_OPTIONS, example: 'high' },
    { field: 'projectName', label: 'Project Name', type: 'string', example: 'Website Redesign' },
  ],
  'task.completed': [
    { field: 'title', label: 'Task Title', type: 'string', example: 'Finalize homepage mockups' },
    { field: 'priority', label: 'Priority', type: 'enum', options: PRIORITY_OPTIONS, example: 'high' },
    { field: 'projectName', label: 'Project Name', type: 'string', example: 'Website Redesign' },
  ],
  'ticket.created': [
    {
      field: 'viaImap',
      label: 'Fetched via IMAP',
      type: 'boolean',
      options: [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ],
      example: 'true',
    },
    { field: 'priority', label: 'Priority', type: 'enum', options: PRIORITY_OPTIONS, example: 'urgent' },
    { field: 'department', label: 'Department Name', type: 'string', example: 'Technical Support' },
    { field: 'source', label: 'Ticket Source', type: 'enum', options: TICKET_SOURCE_OPTIONS, example: 'email' },
    { field: 'status', label: 'Status', type: 'enum', options: TICKET_STATUS_OPTIONS, example: 'open' },
    { field: 'subject', label: 'Subject Line', type: 'string', example: 'Production server outage' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'slaTierName', label: 'SLA Tier Name', type: 'string', example: 'Enterprise 24x7' },
  ],
  'ticket.replied': [
    { field: 'source', label: 'Reply Source', type: 'enum', options: TICKET_SOURCE_OPTIONS, example: 'email' },
    {
      field: 'viaImap',
      label: 'Fetched via IMAP',
      type: 'boolean',
      options: [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ],
      example: 'true',
    },
    { field: 'priority', label: 'Priority', type: 'enum', options: PRIORITY_OPTIONS, example: 'high' },
    { field: 'department', label: 'Department Name', type: 'string', example: 'General Support' },
    {
      field: 'authorType',
      label: 'Reply Author',
      type: 'enum',
      options: [
        { value: 'client', label: 'Client' },
        { value: 'staff', label: 'Staff Agent' },
      ],
      example: 'client',
    },
    {
      field: 'isInternal',
      label: 'Internal Note?',
      type: 'boolean',
      options: [
        { value: 'true', label: 'Yes (Internal)' },
        { value: 'false', label: 'No (Public)' },
      ],
      example: 'false',
    },
    { field: 'status', label: 'Ticket Status', type: 'enum', options: TICKET_STATUS_OPTIONS, example: 'open' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
  ],
  'ticket.sla_breached': [
    { field: 'priority', label: 'Priority', type: 'enum', options: PRIORITY_OPTIONS, example: 'urgent' },
    { field: 'department', label: 'Department Name', type: 'string', example: 'Technical Support' },
    { field: 'slaTierName', label: 'SLA Tier Name', type: 'string', example: 'Enterprise 24x7' },
    { field: 'customerName', label: 'Customer Name', type: 'string', example: 'Lagos Design Collective' },
    { field: 'subject', label: 'Subject Line', type: 'string', example: 'Production server outage' },
  ],
  'expense.submitted': [
    { field: 'title', label: 'Expense Title', type: 'string', example: 'Cloud Infrastructure Hosting' },
    { field: 'vendor', label: 'Vendor Name', type: 'string', example: 'Amazon Web Services' },
    { field: 'amountMinor', label: 'Amount (minor units)', type: 'number', description: 'In kobo/cents (e.g. 100000 = 1,000.00)', example: '150000' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'USD' },
    {
      field: 'billable',
      label: 'Billable to Client?',
      type: 'boolean',
      options: [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ],
      example: 'true',
    },
    { field: 'categoryName', label: 'Category', type: 'string', example: 'Software & Hosting' },
  ],
  'expense.approved': [
    { field: 'title', label: 'Expense Title', type: 'string', example: 'Cloud Infrastructure Hosting' },
    { field: 'vendor', label: 'Vendor Name', type: 'string', example: 'Amazon Web Services' },
    { field: 'amountMinor', label: 'Amount (minor units)', type: 'number', example: '150000' },
    { field: 'currency', label: 'Currency', type: 'enum', options: CURRENCY_OPTIONS, example: 'USD' },
    {
      field: 'billable',
      label: 'Billable to Client?',
      type: 'boolean',
      options: [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ],
      example: 'true',
    },
  ],
};

export function getSamplePayloadForTrigger(trigger: AutomationTrigger): Record<string, unknown> {
  const fields = AUTOMATION_TRIGGER_FIELDS[trigger] ?? [];
  const sample: Record<string, unknown> = { trigger };
  for (const spec of fields) {
    if (spec.example === undefined) continue;
    if (spec.type === 'number') sample[spec.field] = Number(spec.example);
    else if (spec.type === 'boolean') sample[spec.field] = spec.example === 'true';
    else sample[spec.field] = spec.example;
  }
  if (trigger === 'ticket.created' || trigger === 'ticket.replied')
    Object.assign(sample, {
      ticketNumber: 'TKT-00001',
      ticketId: '00000000-0000-4000-8000-000000000001',
      email: 'customer@example.test',
      subject: 'Account help',
    });
  return sample;
}

export const AUTOMATION_ACTION_TYPES = ['notify_staff', 'send_email', 'send_whatsapp', 'create_task', 'update_ticket', 'trigger_webhook'] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export const automationConditionSchema = z.object({
  field: z.string().trim().min(1).max(80),
  operator: z.enum(AUTOMATION_CONDITION_OPERATORS).default('equals'),
  value: z.string().max(300).default(''),
});
export type AutomationCondition = z.infer<typeof automationConditionSchema>;

export const timingSchema = z
  .object({
    timezone: z
      .string()
      .max(80)
      .refine(zone => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }, 'Choose a valid time zone'),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    holidays: z.array(z.string().date()).max(100).default([]),
    opens: z.number().int().min(0).max(23),
    closes: z.number().int().min(1).max(24),
    stopOnReply: z.boolean().default(true),
    stopOnClose: z.boolean().default(true),
    recurringAt: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    limit: z.number().int().min(1).max(365).default(30),
  })
  .refine(
    t => t.opens < t.closes && (!t.recurringAt || (+t.recurringAt.slice(0, 2) >= t.opens && +t.recurringAt.slice(0, 2) < t.closes)),
    'Check opening hours and schedule time',
  );
export type WorkflowTiming = z.infer<typeof timingSchema>;
export const reviewPolicySchema = z
  .object({
    id: z.string().uuid().optional(),
    version: z.number().int().nonnegative(),
    name: z.string().trim().min(2).max(100),
    reviewerId: z.string().uuid(),
    timeoutHours: z.number().int().min(1).max(720),
    onReject: z.enum(['cancel', 'skip']),
  })
  .strict();
export type ReviewPolicyInput = z.infer<typeof reviewPolicySchema>;
export type ReviewPolicy = ReviewPolicyInput & { id: string; authorId: string; createdAt: string };
export const workflowDecisionSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    requestId: z.string().uuid(),
    decision: z.enum(['approve', 'reject']),
    comment: z.string().trim().max(1000).default(''),
  })
  .strict();
export type WorkflowDecision = z.infer<typeof workflowDecisionSchema>;
export interface StepReview {
  id: string;
  step: number;
  policy: ReviewPolicy;
  request: string;
  reviewerName: string;
  requestedAt: string;
  expiresAt: string;
  action: AutomationActionType;
  recipients: string[];
  preview: Record<string, unknown>;
  decision?: 'approve' | 'reject' | 'cancel';
  decidedAt?: string;
  decidedBy?: string;
  comment?: string;
}
export const automationActionSchema = z.object({
  approval: z
    .object({ policyId: z.string().uuid(), version: z.number().int().positive(), request: z.string().trim().min(1).max(500) })
    .strict()
    .optional(),
  branch: z.enum(['match', 'else', 'always']).optional(),
  delayMinutes: z.number().int().min(0).max(525600).optional(),
  type: z.enum(AUTOMATION_ACTION_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const createAutomationRuleSchema = z.object({
  name: z.string().trim().min(2, 'Rule name is required').max(140),
  description: z.string().max(500).optional().default(''),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditionLogic: z.enum(AUTOMATION_CONDITION_LOGICS).optional().default('all'),
  conditions: z.array(automationConditionSchema).optional().default([]),
  actions: z.array(automationActionSchema).min(1, 'At least one action is required'),
  timing: timingSchema.nullable().optional(),
  isActive: z.boolean().optional().default(true),
});

export const updateAutomationRuleSchema = partialSchema(createAutomationRuleSchema);

export const workflowSchema = createAutomationRuleSchema.omit({ isActive: true }).superRefine((w, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (!w.timing && w.actions.some(a => a.branch || a.delayMinutes || a.approval)) issue('Enable workflow timing for branches and waits');
  if (!w.timing) return;
  if (w.actions.length > 20) issue('Scheduled workflows allow up to 20 steps');
  if (!w.conditions.length && w.actions.some(a => a.branch === 'else')) issue('Add a condition before using an else branch');
  for (const action of w.actions) {
    if (action.type === 'update_ticket' && (!w.trigger.startsWith('ticket.') || w.timing.recurringAt)) issue('Ticket updates require a ticket event');
    if (action.type === 'update_ticket') {
      const { status, priority, assignedToId } = action.config;
      if (!status && !priority && !assignedToId) issue('Choose a ticket change');
      if (status && !z.enum(PORTAL_TICKET_STATUSES).safeParse(status).success) issue('Invalid ticket status');
      if (priority && !z.enum(PORTAL_TICKET_PRIORITIES).safeParse(priority).success) issue('Invalid ticket priority');
      if (assignedToId && !z.string().uuid().safeParse(assignedToId).success) issue('Invalid ticket assignee');
    }
    if (action.type === 'create_task')
      for (const id of [action.config.projectId, action.config.assigneeId])
        if (id && !z.string().uuid().safeParse(id).success) issue('Invalid project or assignee reference');
  }
});
export function takesBranch(action: AutomationAction, matched: boolean) {
  return action.branch === 'always' || (action.branch === 'else' ? !matched : matched);
}

export type Workflow = z.infer<typeof workflowSchema>;
export const workflowChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('draft'), revision: z.number().int().nonnegative(), workflow: workflowSchema }),
  z.object({ action: z.literal('publish'), revision: z.number().int().nonnegative() }),
  z.object({ action: z.literal('discard'), revision: z.number().int().nonnegative() }),
  z.object({ action: z.literal('rollback'), revision: z.number().int().nonnegative(), version: z.number().int().positive() }),
]);
export type WorkflowChange = z.infer<typeof workflowChangeSchema>;
export const simulationSchema = z.object({ workflow: workflowSchema, samplePayload: z.record(z.string(), z.unknown()) });
export interface SimulationResult {
  matched: boolean;
  results: ConditionEvaluationDetail[];
  actions: { type: AutomationActionType; recipients: string[]; preview: Record<string, unknown>; skip?: string }[];
}
export interface PublishedWorkflow {
  version: number;
  publishedAt: string;
  workflow: Workflow;
}
export interface AutomationRuleDto extends Workflow {
  publisherId?: string | null;
  id: string;
  version: number;
  revision: number;
  publishedAt: string | null;
  history: PublishedWorkflow[];
  draft: Workflow | null;
  isActive: boolean;
  runCount: number;
  lastRunAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRunDto {
  ruleVersion: number | null;
  id: string;
  ruleId: string;
  ruleName: string;
  trigger: AutomationTrigger;
  status: 'succeeded' | 'failed' | 'skipped';
  actionsExecuted: number;
  payloadSummary: Record<string, unknown>;
  errorMessage: string | null;
  executedAt: string;
}

export const AUTOMATION_PRESETS: Array<{
  key: string;
  name: string;
  description: string;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
}> = [
  {
    key: 'acknowledge_imap_ticket',
    name: 'Acknowledge new IMAP tickets',
    description: 'Email the sender when a new support ticket arrives by IMAP.',
    trigger: 'ticket.created',
    conditions: [{ field: 'viaImap', operator: 'equals', value: 'true' }],
    actions: [
      {
        type: 'send_email',
        config: {
          to: '{{email}}',
          subject: '[{{ticketNumber}}] We received your request',
          bodyHtml:
            '<p>Hello {{customerName}},</p><p>We received <strong>{{subject}}</strong>. Your reference is <strong>{{ticketNumber}}</strong>.</p><p>Reply to this email to add details.</p>',
        },
      },
    ],
  },
  {
    key: 'acknowledge_customer_reply',
    name: 'Acknowledge customer replies',
    description: 'Confirm receipt of public customer replies by email or through the portal.',
    trigger: 'ticket.replied',
    conditions: [
      { field: 'authorType', operator: 'equals', value: 'client' },
      { field: 'isInternal', operator: 'equals', value: 'false' },
    ],
    actions: [
      {
        type: 'send_email',
        config: {
          to: '{{email}}',
          subject: '[{{ticketNumber}}] We received your reply',
          bodyHtml:
            '<p>Hello {{customerName}},</p><p>We added your reply to <strong>{{ticketNumber}}</strong>. Our team will review it and get back to you.</p>',
        },
      },
    ],
  },
  {
    key: 'urgent_ticket_escalation',
    name: 'Escalate Urgent Support Tickets',
    description: 'Notify workspace admins immediately whenever a client opens an urgent priority ticket.',
    trigger: 'ticket.created',
    conditions: [{ field: 'priority', operator: 'equals', value: 'urgent' }],
    actions: [
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'Urgent Ticket {{ticketNumber}}',
          body: '{{customerName}} opened an urgent ticket: {{subject}}',
        },
      },
    ],
  },
  {
    key: 'sla_breach_alert',
    name: 'SLA Breach Executive Alert',
    description: 'Send immediate staff alert and webhook event when any support ticket breaches SLA.',
    trigger: 'ticket.sla_breached',
    conditions: [],
    actions: [
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'SLA Breached on {{ticketNumber}}',
          body: 'Ticket "{{subject}}" ({{slaTierName}}) has exceeded its SLA target.',
        },
      },
      {
        type: 'trigger_webhook',
        config: { eventType: 'ticket.sla_breached' },
      },
    ],
  },
  {
    key: 'proposal_onboarding_task',
    name: 'Create Onboarding Task on Proposal Acceptance',
    description: 'Automatically create a kickoff task in your active project when a client accepts a proposal.',
    trigger: 'proposal.accepted',
    conditions: [],
    actions: [
      {
        type: 'create_task',
        config: {
          title: 'Client Kickoff & Onboarding — {{customerName}}',
          description: 'Proposal {{proposalNumber}} ({{title}}) was signed. Prepare onboarding pack and schedule kickoff call.',
          priority: 'high',
          dueInDays: 3,
        },
      },
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'Proposal {{proposalNumber}} Signed!',
          body: '{{customerName}} accepted "{{title}}". Onboarding task created.',
        },
      },
    ],
  },
  {
    key: 'invoice_paid_thank_you',
    name: 'Notify Finance & Team When Invoice Is Paid',
    description: 'Alert finance admins in-app when a client completes invoice payment.',
    trigger: 'invoice.paid',
    conditions: [],
    actions: [
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'Invoice {{invoiceNumber}} Paid',
          body: 'Payment confirmed for {{customerName}} ({{amountFormatted}}).',
        },
      },
    ],
  },
  {
    key: 'high_value_expense_review',
    name: 'Flag High-Value Expenses for Review',
    description: 'Alert workspace owners when a submitted expense exceeds 100,000 minor units (e.g. 1,000.00).',
    trigger: 'expense.submitted',
    conditions: [{ field: 'amountMinor', operator: 'gte', value: '100000' }],
    actions: [
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'High-Value Expense Submitted',
          body: '{{title}} ({{vendor}}) requires approval review.',
        },
      },
    ],
  },
  {
    key: 'new_lead_followup',
    name: 'Instant New Lead Alert',
    description: 'Notify team leads whenever a new inbound lead arrives in the sales pipeline.',
    trigger: 'lead.created',
    conditions: [],
    actions: [
      {
        type: 'notify_staff',
        config: {
          roleKeys: ['owner', 'admin'],
          title: 'New Lead: {{name}}',
          body: '{{company}} entered the sales pipeline. Schedule initial discovery.',
        },
      },
    ],
  },
];

const BLOCKED_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function readPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((cur, seg) => {
    if (!seg || BLOCKED_PATH_SEGMENTS.has(seg)) return undefined;
    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, seg)) {
      return (cur as Record<string, unknown>)[seg];
    }
    return undefined;
  }, obj);
}

export interface ConditionEvaluationDetail {
  field: string;
  operator: AutomationConditionOperator;
  expected: string;
  actual: unknown;
  passed: boolean;
}

function evaluateSingleCondition(cond: AutomationCondition, payload: Record<string, unknown>): ConditionEvaluationDetail {
  const raw = readPath(payload, cond.field);
  const isMissing = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
  const actualStr = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  const expectedStr = (cond.value ?? '').trim().toLowerCase();
  const actualNum = isMissing ? Number.NaN : Number(raw);
  const expectedNum = cond.value.trim() === '' ? Number.NaN : Number(cond.value);

  let passed = false;
  switch (cond.operator) {
    case 'equals':
      passed = actualStr === expectedStr;
      break;
    case 'not_equals':
      passed = actualStr !== expectedStr;
      break;
    case 'contains':
      passed = actualStr.includes(expectedStr);
      break;
    case 'not_contains':
      passed = !actualStr.includes(expectedStr);
      break;
    case 'starts_with':
      passed = actualStr.startsWith(expectedStr);
      break;
    case 'ends_with':
      passed = actualStr.endsWith(expectedStr);
      break;
    case 'gt':
      passed = Number.isFinite(actualNum) && Number.isFinite(expectedNum) && actualNum > expectedNum;
      break;
    case 'gte':
      passed = Number.isFinite(actualNum) && Number.isFinite(expectedNum) && actualNum >= expectedNum;
      break;
    case 'lt':
      passed = Number.isFinite(actualNum) && Number.isFinite(expectedNum) && actualNum < expectedNum;
      break;
    case 'lte':
      passed = Number.isFinite(actualNum) && Number.isFinite(expectedNum) && actualNum <= expectedNum;
      break;
    case 'in': {
      const list = expectedStr
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      passed = list.includes(actualStr);
      break;
    }
    case 'not_in': {
      const list = expectedStr
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      passed = !list.includes(actualStr);
      break;
    }
    case 'is_empty':
      passed = isMissing;
      break;
    case 'is_not_empty':
      passed = !isMissing;
      break;
  }

  return {
    field: cond.field,
    operator: cond.operator,
    expected: cond.value,
    actual: raw ?? null,
    passed,
  };
}

export function evaluateAutomationConditionsDetailed(
  conditions: AutomationCondition[],
  payload: Record<string, unknown>,
  logic: AutomationConditionLogic = 'all',
): { matched: boolean; results: ConditionEvaluationDetail[] } {
  if (!conditions.length) return { matched: true, results: [] };
  const results = conditions.map(cond => evaluateSingleCondition(cond, payload));
  const matched = logic === 'any' ? results.some(r => r.passed) : results.every(r => r.passed);
  return { matched, results };
}

export function evaluateAutomationConditions(
  conditions: AutomationCondition[],
  payload: Record<string, unknown>,
  logic: AutomationConditionLogic = 'all',
): boolean {
  return evaluateAutomationConditionsDetailed(conditions, payload, logic).matched;
}

export interface FlowProgress {
  id: string;
  ruleId: string;
  name: string;
  version: number;
  reviews?: StepReview[];
  state: 'approval' | 'waiting' | 'running' | 'completed' | 'cancelled' | 'review' | 'failed';
  cursor: number;
  path: number[];
  completed: string[];
  dueAt: string;
  startedAt: string;
  reason: string;
  revision: number;
}
export interface FlowExecution extends FlowProgress {
  reviewFingerprint?: string;
  emailDeliveries?: string[];
  publisherId: string;
  definition: Workflow;
  payload: Record<string, unknown>;
}
