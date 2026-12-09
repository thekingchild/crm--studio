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

export const AUTOMATION_CONDITION_OPERATORS = ['equals', 'not_equals', 'contains', 'gt', 'gte', 'lt', 'lte', 'in'] as const;
export type AutomationConditionOperator = (typeof AUTOMATION_CONDITION_OPERATORS)[number];

export const AUTOMATION_ACTION_TYPES = [
  'notify_staff',
  'send_email',
  'send_whatsapp',
  'create_task',
  'update_ticket',
  'trigger_webhook',
] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export const automationConditionSchema = z.object({
  field: z.string().trim().min(1).max(80),
  operator: z.enum(AUTOMATION_CONDITION_OPERATORS).default('equals'),
  value: z.string().max(300),
});
export type AutomationCondition = z.infer<typeof automationConditionSchema>;

export const automationActionSchema = z.object({
  type: z.enum(AUTOMATION_ACTION_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const createAutomationRuleSchema = z.object({
  name: z.string().trim().min(2, 'Rule name is required').max(140),
  description: z.string().max(500).optional().default(''),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: z.array(automationConditionSchema).optional().default([]),
  actions: z.array(automationActionSchema).min(1, 'At least one action is required'),
  isActive: z.boolean().optional().default(true),
});

export const updateAutomationRuleSchema = partialSchema(createAutomationRuleSchema);

export interface AutomationRuleDto {
  id: string;
  name: string;
  description: string;
  trigger: AutomationTrigger;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  isActive: boolean;
  runCount: number;
  lastRunAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRunDto {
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

function readPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((cur, seg) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[seg] : undefined), obj);
}

export function evaluateAutomationConditions(conditions: AutomationCondition[], payload: Record<string, unknown>): boolean {
  for (const cond of conditions) {
    const raw = readPath(payload, cond.field);
    const actualStr = raw === undefined || raw === null ? '' : String(raw).toLowerCase();
    const expectedStr = cond.value.toLowerCase();
    const actualNum = Number(raw);
    const expectedNum = Number(cond.value);

    switch (cond.operator) {
      case 'equals':
        if (actualStr !== expectedStr) return false;
        break;
      case 'not_equals':
        if (actualStr === expectedStr) return false;
        break;
      case 'contains':
        if (!actualStr.includes(expectedStr)) return false;
        break;
      case 'gt':
        if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum) || !(actualNum > expectedNum)) return false;
        break;
      case 'gte':
        if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum) || !(actualNum >= expectedNum)) return false;
        break;
      case 'lt':
        if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum) || !(actualNum < expectedNum)) return false;
        break;
      case 'lte':
        if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum) || !(actualNum <= expectedNum)) return false;
        break;
      case 'in': {
        const list = expectedStr
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
        if (!list.includes(actualStr)) return false;
        break;
      }
    }
  }
  return true;
}
