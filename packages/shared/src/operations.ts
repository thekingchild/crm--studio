import { z } from 'zod';
import type { PortalTicketPriority, PortalTicketStatus } from './engagement.js';

// ============================================================================
// 6.1 & 6.2 — Unified Notification Dispatcher, Email Engine & Meta WhatsApp
// ============================================================================

export const EMAIL_PROVIDERS = ['smtp', 'resend', 'postmark', 'ses'] as const;
export type EmailProviderType = (typeof EMAIL_PROVIDERS)[number];

export const NOTIFICATION_CHANNELS = ['email', 'whatsapp'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_STATUSES = ['queued', 'sent', 'delivered', 'read', 'failed'] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_STATUSES)[number];

export const NOTIFICATION_EVENT_TYPES = [
  'invoice.sent',
  'invoice.overdue',
  'estimate.sent',
  'proposal.sent',
  'credit_note.sent',
  'contract.sent',
  'payment.receipt',
  'ticket.created',
  'ticket.replied',
  'portal.magic_link',
  'auth.password_reset',
  'auth.staff_invite',
  'contract.renewal_alert',
  'custom',
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export const upsertEmailProviderConfigSchema = z.object({
  provider: z.enum(EMAIL_PROVIDERS),
  enabled: z.boolean().default(false),
  fromName: z.string().trim().min(1).max(140).default('CRM Studio'),
  fromEmail: z.string().trim().email('Valid sender email is required').or(z.literal('')).default(''),
  replyTo: z.string().trim().email('Valid reply-to email is required').or(z.literal('')).optional().default(''),
  smtpHost: z.string().trim().max(200).optional().default(''),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional().default(587),
  smtpSecure: z.boolean().optional().default(false),
  smtpUser: z.string().trim().max(200).optional().default(''),
  smtpPass: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
  sesRegion: z.string().trim().max(60).optional().default('us-east-1'),
  sesAccessKeyId: z.string().trim().max(200).optional().default(''),
  sesSecretAccessKey: z.string().max(500).optional(),
});

export interface EmailProviderConfigDto {
  id: string;
  provider: EmailProviderType;
  enabled: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasSmtpPass: boolean;
  smtpPassMasked: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  sesRegion: string;
  sesAccessKeyId: string;
  hasSesSecretAccessKey: boolean;
  sesSecretMasked: string;
  updatedAt: string;
}

export const upsertWhatsappConfigSchema = z.object({
  enabled: z.boolean().default(false),
  phoneNumberId: z.string().trim().max(120).default(''),
  wabaId: z.string().trim().max(120).default(''),
  apiVersion: z.string().trim().max(24).optional().default('v21.0'),
  accessToken: z.string().max(1000).optional(),
  webhookVerifyToken: z.string().max(240).optional(),
  appSecret: z.string().max(500).optional(),
  defaultLanguage: z.string().trim().max(16).optional().default('en_US'),
  sendPdfDocuments: z.boolean().optional().default(true),
});

export interface WhatsappConfigDto {
  id: string;
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  apiVersion: string;
  defaultLanguage: string;
  sendPdfDocuments: boolean;
  hasAccessToken: boolean;
  accessTokenMasked: string;
  hasWebhookVerifyToken: boolean;
  webhookVerifyTokenMasked: string;
  hasAppSecret: boolean;
  appSecretMasked: string;
  webhookUrl: string;
  updatedAt: string;
}

export const upsertNotificationTemplateSchema = z.object({
  eventType: z.enum(NOTIFICATION_EVENT_TYPES),
  channel: z.enum(NOTIFICATION_CHANNELS),
  name: z.string().trim().min(1).max(160),
  subject: z.string().max(240).optional().default(''),
  bodyHtml: z.string().max(30_000).optional().default(''),
  bodyText: z.string().max(10_000).optional().default(''),
  whatsappTemplateName: z.string().trim().max(140).optional().default(''),
  whatsappLanguage: z.string().trim().max(16).optional().default('en_US'),
  whatsappCtaLabel: z.string().trim().max(60).optional().default('View Document'),
  attachPdf: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

export interface NotificationTemplateDto {
  id: string;
  eventType: NotificationEventType;
  channel: NotificationChannel;
  name: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  whatsappTemplateName: string;
  whatsappLanguage: string;
  whatsappCtaLabel: string;
  attachPdf: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface NotificationDeliveryLogDto {
  id: string;
  customerId: string | null;
  contactId: string | null;
  channel: NotificationChannel;
  provider: string;
  eventType: NotificationEventType;
  documentType: string | null;
  documentId: string | null;
  recipient: string;
  subject: string;
  bodyPreview: string;
  status: NotificationDeliveryStatus;
  providerMessageId: string | null;
  attachmentName: string | null;
  publicUrl: string | null;
  attempts: number;
  maxAttempts: number;
  errorMessage: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  failedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export const previewNotificationTemplateSchema = z.object({
  eventType: z.enum(NOTIFICATION_EVENT_TYPES),
  channel: z.enum(NOTIFICATION_CHANNELS),
  subject: z.string().max(240).optional().default(''),
  bodyHtml: z.string().max(30_000).optional().default(''),
  bodyText: z.string().max(10_000).optional().default(''),
  variables: z.record(z.string(), z.string()).optional(),
});

export const sendTestNotificationSchema = z.object({
  channel: z.enum(NOTIFICATION_CHANNELS),
  recipient: z.string().trim().min(3, 'Recipient email or WhatsApp phone number is required'),
  eventType: z.enum(NOTIFICATION_EVENT_TYPES).optional().default('invoice.sent'),
});

export const dispatchDocumentNotificationSchema = z.object({
  channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).default(['email']),
  recipientEmail: z.string().trim().email().optional(),
  recipientPhone: z.string().trim().min(6).max(30).optional(),
  customMessage: z.string().max(2000).optional(),
  attachPdf: z.boolean().optional(),
});

export const NOTIFICATION_MERGE_VARIABLES = [
  'workspace_name',
  'customer_name',
  'contact_name',
  'document_number',
  'document_title',
  'amount_formatted',
  'balance_due_formatted',
  'due_date',
  'public_url',
  'receipt_number',
  'ticket_number',
  'ticket_subject',
  'reply_body',
  'days_overdue',
] as const;

export function getSampleNotificationVariables(workspaceName = 'CRM Studio'): Record<string, string> {
  return {
    workspace_name: workspaceName,
    customer_name: 'Lagos Design Collective',
    contact_name: 'Adaeze Okafor',
    document_number: 'INV-2026-000142',
    document_title: 'Brand Identity & Web Platform Retainer',
    amount_formatted: '₦850,000.00',
    balance_due_formatted: '₦850,000.00',
    due_date: '2026-12-22',
    public_url: 'https://studio.example.com/p/invoice/sample-token',
    receipt_number: 'RCPT-2026-000089',
    ticket_number: 'TKT-00104',
    ticket_subject: 'SSL certificate renewal on staging',
    reply_body: 'We have renewed the SSL certificate and verified HTTPS across all endpoints.',
    days_overdue: '7',
  };
}

export function renderNotificationTemplate(template: string, variables: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = variables[key];
    return val === undefined || val === null ? '' : String(val);
  });
}

export interface DefaultNotificationTemplateSeed {
  eventType: NotificationEventType;
  channel: NotificationChannel;
  name: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  whatsappTemplateName: string;
  whatsappLanguage: string;
  whatsappCtaLabel: string;
  attachPdf: boolean;
}

export const DEFAULT_NOTIFICATION_TEMPLATES: DefaultNotificationTemplateSeed[] = [
  {
    eventType: 'invoice.sent',
    channel: 'email',
    name: 'Invoice Issued (Email)',
    subject: 'Invoice {{document_number}} from {{workspace_name}} — {{amount_formatted}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Please find attached invoice <strong>{{document_number}}</strong> for <strong>{{amount_formatted}}</strong> (due {{due_date}}).</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">View &amp; Pay Invoice</a></p><p>Thank you,<br/>{{workspace_name}}</p>',
    bodyText: 'Hello {{contact_name}}, Invoice {{document_number}} for {{amount_formatted}} (due {{due_date}}) is ready: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View & Pay Invoice',
    attachPdf: true,
  },
  {
    eventType: 'invoice.sent',
    channel: 'whatsapp',
    name: 'Invoice Issued (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText:
      'Hello {{contact_name}}, invoice {{document_number}} for {{amount_formatted}} (due {{due_date}}) from {{workspace_name}} is ready. View & pay: {{public_url}}',
    whatsappTemplateName: 'crm_invoice_sent',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View & Pay Invoice',
    attachPdf: true,
  },
  {
    eventType: 'invoice.overdue',
    channel: 'email',
    name: 'Invoice Overdue Reminder (Email)',
    subject: 'Reminder: Invoice {{document_number}} is {{days_overdue}} day(s) overdue',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>This is a friendly reminder that invoice <strong>{{document_number}}</strong> has an outstanding balance of <strong>{{balance_due_formatted}}</strong> and is now <strong>{{days_overdue}} day(s)</strong> past due ({{due_date}}).</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#c53030;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Pay Balance Online</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Reminder: Invoice {{document_number}} ({{balance_due_formatted}}) is {{days_overdue}} day(s) overdue. Pay here: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Pay Overdue Invoice',
    attachPdf: true,
  },
  {
    eventType: 'invoice.overdue',
    channel: 'whatsapp',
    name: 'Invoice Overdue Reminder (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText:
      'Hi {{contact_name}}, invoice {{document_number}} ({{balance_due_formatted}}) is {{days_overdue}} day(s) overdue. Please settle via {{public_url}}',
    whatsappTemplateName: 'crm_invoice_overdue',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View & Pay Invoice',
    attachPdf: true,
  },
  {
    eventType: 'estimate.sent',
    channel: 'email',
    name: 'Estimate Sent (Email)',
    subject: 'Estimate {{document_number}} from {{workspace_name}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>We prepared estimate <strong>{{document_number}}</strong> totaling <strong>{{amount_formatted}}</strong> (valid until {{due_date}}).</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Review &amp; Accept Estimate</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Hello {{contact_name}}, review estimate {{document_number}} ({{amount_formatted}}): {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Review Estimate',
    attachPdf: true,
  },
  {
    eventType: 'estimate.sent',
    channel: 'whatsapp',
    name: 'Estimate Sent (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: 'Hi {{contact_name}}, your estimate {{document_number}} ({{amount_formatted}}) from {{workspace_name}} is ready to review: {{public_url}}',
    whatsappTemplateName: 'crm_estimate_sent',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Review Estimate',
    attachPdf: true,
  },
  {
    eventType: 'proposal.sent',
    channel: 'email',
    name: 'Proposal Sent (Email)',
    subject: 'Proposal {{document_number}}: {{document_title}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Your interactive proposal <strong>{{document_title}}</strong> ({{document_number}}) for <strong>{{amount_formatted}}</strong> is ready for review and e-signature.</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Open Interactive Proposal</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Hello {{contact_name}}, open proposal {{document_number}} ({{document_title}}): {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Proposal',
    attachPdf: true,
  },
  {
    eventType: 'proposal.sent',
    channel: 'whatsapp',
    name: 'Proposal Sent (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: 'Hi {{contact_name}}, proposal {{document_number}} ("{{document_title}}") from {{workspace_name}} is ready: {{public_url}}',
    whatsappTemplateName: 'crm_proposal_sent',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Proposal',
    attachPdf: true,
  },
  {
    eventType: 'credit_note.sent',
    channel: 'email',
    name: 'Credit Note Issued (Email)',
    subject: 'Credit Note {{document_number}} from {{workspace_name}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Credit note <strong>{{document_number}}</strong> for <strong>{{amount_formatted}}</strong> has been issued to your account.</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">View Credit Note</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Credit note {{document_number}} ({{amount_formatted}}) issued by {{workspace_name}}: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Credit Note',
    attachPdf: true,
  },
  {
    eventType: 'credit_note.sent',
    channel: 'whatsapp',
    name: 'Credit Note Issued (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: 'Hi {{contact_name}}, credit note {{document_number}} for {{amount_formatted}} has been issued: {{public_url}}',
    whatsappTemplateName: 'crm_credit_note_sent',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Credit Note',
    attachPdf: true,
  },
  {
    eventType: 'contract.sent',
    channel: 'email',
    name: 'Contract Ready for E-Signature (Email)',
    subject: 'Please sign contract {{document_number}}: {{document_title}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Contract <strong>{{document_title}}</strong> ({{document_number}}) is ready for your legal review and e-signature.</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Review &amp; Sign Contract</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Contract {{document_number}} ("{{document_title}}") is ready for signature: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Sign Contract',
    attachPdf: true,
  },
  {
    eventType: 'contract.sent',
    channel: 'whatsapp',
    name: 'Contract Ready for E-Signature (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: 'Hi {{contact_name}}, contract {{document_number}} ("{{document_title}}") is ready for signature: {{public_url}}',
    whatsappTemplateName: 'crm_contract_sent',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Sign Contract',
    attachPdf: true,
  },
  {
    eventType: 'payment.receipt',
    channel: 'email',
    name: 'Payment Receipt (Email)',
    subject: 'Payment Receipt {{receipt_number}} — {{amount_formatted}} received',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Thank you! We received your payment of <strong>{{amount_formatted}}</strong> for invoice <strong>{{document_number}}</strong> (Receipt <strong>{{receipt_number}}</strong>).</p><p>Remaining balance: <strong>{{balance_due_formatted}}</strong>.</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#1e8e5a;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">View Invoice &amp; Receipt</a></p><p>{{workspace_name}}</p>',
    bodyText: 'Payment receipt {{receipt_number}}: {{amount_formatted}} received for invoice {{document_number}}. View: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Receipt',
    attachPdf: true,
  },
  {
    eventType: 'payment.receipt',
    channel: 'whatsapp',
    name: 'Payment Receipt (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: 'Thank you {{contact_name}}! Payment of {{amount_formatted}} received for {{document_number}} (Receipt {{receipt_number}}). View: {{public_url}}',
    whatsappTemplateName: 'crm_payment_receipt',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Receipt',
    attachPdf: true,
  },
  {
    eventType: 'ticket.created',
    channel: 'email',
    name: 'Support Ticket Received (Email)',
    subject: '[#{{ticket_number}}] {{ticket_subject}} — Support ticket received',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>We received your support request <strong>#{{ticket_number}}</strong>: <em>{{ticket_subject}}</em>.</p><p>Our team will respond shortly. You can reply directly to this email or check status in the Client Portal.</p><p>{{workspace_name}} Support</p>',
    bodyText: 'Ticket #{{ticket_number}} ("{{ticket_subject}}") received. Reply to this email to add updates.',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Portal',
    attachPdf: false,
  },
  {
    eventType: 'ticket.replied',
    channel: 'email',
    name: 'Support Ticket Reply (Email)',
    subject: 'Re: [#{{ticket_number}}] {{ticket_subject}}',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>There is a new update on ticket <strong>#{{ticket_number}}</strong>:</p><blockquote style="border-left:3px solid #4b5bd6;padding-left:12px;color:#333;">{{reply_body}}</blockquote><p><a href="{{public_url}}">View Ticket in Portal</a></p>',
    bodyText: 'Update on ticket #{{ticket_number}}: {{reply_body}} — {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Ticket',
    attachPdf: false,
  },
  {
    eventType: 'portal.magic_link',
    channel: 'email',
    name: 'Client Portal Magic Sign-In Link (Email)',
    subject: 'Your sign-in link for {{workspace_name}} Client Portal',
    bodyHtml:
      '<p>Hello {{contact_name}},</p><p>Click the link below to sign into your {{workspace_name}} Client Portal (valid for 30 minutes):</p><p><a href="{{public_url}}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Sign in to Client Portal</a></p>',
    bodyText: 'Sign in to {{workspace_name}} Client Portal: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Portal',
    attachPdf: false,
  },
];

// ============================================================================
// 6.3 — Support Tickets (Helpdesk), SLA Timers, Canned Replies & Knowledge Base
// ============================================================================

export const TICKET_SOURCES = ['portal', 'email', 'staff', 'api'] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

export const KB_VISIBILITIES = ['public', 'internal'] as const;
export type KbVisibility = (typeof KB_VISIBILITIES)[number];

export const KB_ARTICLE_STATUSES = ['draft', 'published'] as const;
export type KbArticleStatus = (typeof KB_ARTICLE_STATUSES)[number];

export const createTicketDepartmentSchema = z.object({
  name: z.string().trim().min(1, 'Department name is required').max(120),
  email: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  description: z.string().max(400).optional().default(''),
  slaFirstResponseMinutes: z.coerce.number().int().min(5).max(43_200).optional().default(240), // 4 hours
  slaResolutionMinutes: z.coerce.number().int().min(15).max(129_600).optional().default(2880), // 48 hours
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
});
export const updateTicketDepartmentSchema = createTicketDepartmentSchema.partial();

export interface TicketDepartmentDto {
  id: string;
  name: string;
  email: string;
  description: string;
  slaFirstResponseMinutes: number;
  slaResolutionMinutes: number;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
}

export const createCannedReplySchema = z.object({
  departmentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Title is required').max(140),
  shortcut: z.string().trim().max(40).optional().default(''),
  body: z.string().trim().min(1, 'Reply body is required').max(8000),
});
export const updateCannedReplySchema = createCannedReplySchema.partial();

export interface CannedReplyDto {
  id: string;
  departmentId: string | null;
  title: string;
  shortcut: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export const upsertEmailPipingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  inboundAddress: z.string().trim().max(200).optional().default(''),
  webhookSecret: z.string().max(240).optional(),
  imapHost: z.string().trim().max(200).optional().default(''),
  imapPort: z.coerce.number().int().min(1).max(65535).optional().default(993),
  imapSecure: z.boolean().optional().default(true),
  imapUser: z.string().trim().max(200).optional().default(''),
  imapPassword: z.string().max(500).optional(),
  defaultDepartmentId: z.string().uuid().nullable().optional(),
});

export interface EmailPipingConfigDto {
  id: string;
  enabled: boolean;
  inboundAddress: string;
  hasWebhookSecret: boolean;
  webhookSecretMasked: string;
  webhookUrl: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  hasImapPassword: boolean;
  defaultDepartmentId: string | null;
  updatedAt: string;
}

export const createStaffTicketSchema = z.object({
  customerId: z.string().uuid('Customer is required'),
  contactId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  department: z.string().trim().max(80).optional(),
  assignedToId: z.string().uuid().nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional().default('medium'),
  subject: z.string().trim().min(2, 'Subject is required').max(200),
  description: z.string().trim().min(2, 'Description is required').max(10_000),
  tags: z.array(z.string().trim().max(40)).optional().default([]),
});

export const updateStaffTicketSchema = z.object({
  status: z.enum(['open', 'in_progress', 'answered', 'on_hold', 'closed']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  departmentId: z.string().uuid().nullable().optional(),
  department: z.string().trim().max(80).optional(),
  assignedToId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  linkedTaskId: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().trim().max(40)).optional(),
});

export const createStaffTicketReplySchema = z.object({
  body: z.string().trim().min(1, 'Reply body is required').max(8000),
  isInternal: z.boolean().optional().default(false),
  nextStatus: z.enum(['open', 'in_progress', 'answered', 'on_hold', 'closed']).optional(),
});

export const createTicketLinkedTaskSchema = z.object({
  projectId: z.string().uuid('Project is required'),
  title: z.string().trim().min(1).max(200).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z.string().nullable().optional(),
});

export const emailPipeInboundSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  fromEmail: z.string().trim().email('Valid sender email is required'),
  fromName: z.string().trim().max(160).optional().default(''),
  toEmail: z.string().trim().max(240).optional().default(''),
  subject: z.string().trim().min(1, 'Subject is required').max(300),
  bodyText: z.string().max(30_000).optional().default(''),
  bodyHtml: z.string().max(60_000).optional().default(''),
  messageId: z.string().max(300).optional(),
  inReplyTo: z.string().max(300).optional(),
});

export interface HelpdeskTicketReplyDto {
  id: string;
  ticketId: string;
  authorType: 'staff' | 'client';
  authorName: string;
  body: string;
  isInternal: boolean;
  source: TicketSource;
  createdAt: string;
}

export interface TicketSlaState {
  firstResponseStatus: 'met' | 'on_track' | 'at_risk' | 'breached' | 'none';
  resolutionStatus: 'met' | 'on_track' | 'at_risk' | 'breached' | 'none';
  firstResponseRemainingMinutes: number | null;
  resolutionRemainingMinutes: number | null;
}

export interface HelpdeskTicketDto {
  id: string;
  ticketNumber: string;
  customerId: string;
  customerName: string;
  contactId: string | null;
  contactName: string | null;
  contactEmail: string | null;
  projectId: string | null;
  departmentId: string | null;
  department: string;
  assignedToId: string | null;
  linkedTaskId: string | null;
  source: TicketSource;
  priority: PortalTicketPriority;
  status: PortalTicketStatus;
  subject: string;
  description: string;
  tags: string[];
  slaFirstResponseDueAt: string | null;
  slaResolutionDueAt: string | null;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  slaBreached: boolean;
  sla: TicketSlaState;
  replies: HelpdeskTicketReplyDto[];
  createdAt: string;
  updatedAt: string;
}

export function computeTicketSlaState(
  ticket: {
    status: string;
    slaFirstResponseDueAt: string | null;
    slaResolutionDueAt: string | null;
    firstResponseAt: string | null;
    resolvedAt: string | null;
  },
  nowMs = Date.now(),
): TicketSlaState {
  const evalMetric = (dueIso: string | null, doneIso: string | null) => {
    if (!dueIso) return { state: 'none' as const, remainingMinutes: null };
    const dueMs = Date.parse(dueIso);
    if (doneIso) {
      const doneMs = Date.parse(doneIso);
      return {
        state: doneMs <= dueMs ? ('met' as const) : ('breached' as const),
        remainingMinutes: Math.round((dueMs - doneMs) / 60_000),
      };
    }
    const remMin = Math.round((dueMs - nowMs) / 60_000);
    if (remMin < 0) return { state: 'breached' as const, remainingMinutes: remMin };
    if (remMin <= 60) return { state: 'at_risk' as const, remainingMinutes: remMin };
    return { state: 'on_track' as const, remainingMinutes: remMin };
  };

  const fr = evalMetric(ticket.slaFirstResponseDueAt, ticket.firstResponseAt);
  const resDone = ticket.resolvedAt ?? (ticket.status === 'closed' ? new Date(nowMs).toISOString() : null);
  const res = evalMetric(ticket.slaResolutionDueAt, resDone);

  return {
    firstResponseStatus: fr.state,
    resolutionStatus: res.state,
    firstResponseRemainingMinutes: fr.remainingMinutes,
    resolutionRemainingMinutes: res.remainingMinutes,
  };
}

export const createKbCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(120),
  slug: z.string().trim().max(120).optional(),
  description: z.string().max(400).optional().default(''),
  icon: z.string().trim().max(40).optional().default('book-open'),
  visibility: z.enum(KB_VISIBILITIES).optional().default('public'),
  sortOrder: z.coerce.number().int().optional().default(0),
});
export const updateKbCategorySchema = createKbCategorySchema.partial();

export interface KbCategoryDto {
  id: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
  visibility: KbVisibility;
  sortOrder: number;
  articleCount: number;
  createdAt: string;
}

export const createKbArticleSchema = z.object({
  categoryId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(2, 'Article title is required').max(200),
  slug: z.string().trim().max(180).optional(),
  summary: z.string().max(500).optional().default(''),
  bodyHtml: z.string().min(1, 'Article content is required').max(80_000),
  visibility: z.enum(KB_VISIBILITIES).optional().default('public'),
  status: z.enum(KB_ARTICLE_STATUSES).optional().default('published'),
  tags: z.array(z.string().trim().max(40)).optional().default([]),
});
export const updateKbArticleSchema = createKbArticleSchema.partial();

export const voteKbArticleSchema = z.object({
  helpful: z.boolean(),
});

export interface KbArticleDto {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  title: string;
  slug: string;
  summary: string;
  bodyHtml: string;
  visibility: KbVisibility;
  status: KbArticleStatus;
  tags: string[];
  viewCount: number;
  helpfulYes: number;
  helpfulNo: number;
  authorId: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function slugifyText(input: string): string {
  return (
    input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || 'item'
  );
}

// ============================================================================
// 6.4 — Financial, CRM & Productivity Reports
// ============================================================================

export const REPORT_TYPES = [
  'revenue_mrr',
  'ar_aging',
  'tax_summary',
  'income_expenses',
  'project_profitability',
  'timesheet_utilization',
  'sales_pipeline',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface ReportDateRange {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
}

export interface RevenueMrrReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    invoicedMinor: number;
    collectedMinor: number;
    refundedMinor: number;
    netCollectedMinor: number;
    mrrMinor: number;
    arrMinor: number;
    activeRecurringCount: number;
    invoicesIssuedCount: number;
  };
  monthlySeries: Array<{
    month: string; // YYYY-MM
    invoicedMinor: number;
    collectedMinor: number;
    refundedMinor: number;
    netCollectedMinor: number;
  }>;
  recurringBreakdown: Array<{
    id: string;
    title: string;
    customerName: string;
    frequency: string;
    intervalCount: number;
    cycleAmountMinor: number;
    mrrMinor: number;
    currency: string;
    nextRunDate: string;
  }>;
}

export interface ArAgingBucketTotals {
  currentMinor: number;
  days1To30Minor: number;
  days31To60Minor: number;
  days61To90Minor: number;
  days90PlusMinor: number;
  totalOutstandingMinor: number;
}

export interface ArAgingReportDto {
  asOfDate: string;
  currency: string;
  totals: ArAgingBucketTotals;
  byCustomer: Array<
    ArAgingBucketTotals & {
      customerId: string;
      customerName: string;
      invoiceCount: number;
    }
  >;
  invoices: Array<{
    invoiceId: string;
    invoiceNumber: string;
    customerId: string;
    customerName: string;
    issueDate: string;
    dueDate: string;
    daysPastDue: number;
    bucket: 'current' | '1_30' | '31_60' | '61_90' | '90_plus';
    totalMinor: number;
    balanceDueMinor: number;
    currency: string;
    status: string;
  }>;
}

export interface TaxSummaryReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    taxableSalesMinor: number;
    standardTaxMinor: number;
    withholdingTaxMinor: number;
    netTaxMinor: number;
    invoiceCount: number;
  };
  byTaxRate: Array<{
    taxRateId: string;
    name: string;
    code: string;
    taxType: 'standard' | 'compound' | 'withholding';
    rateBps: number;
    taxableMinor: number;
    taxAmountMinor: number;
    invoiceCount: number;
  }>;
}

export interface IncomeVsExpensesReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    incomeMinor: number;
    expensesMinor: number;
    billableExpensesMinor: number;
    nonBillableExpensesMinor: number;
    netProfitMinor: number;
    profitMarginPct: number;
  };
  monthlySeries: Array<{
    month: string;
    incomeMinor: number;
    expensesMinor: number;
    netProfitMinor: number;
  }>;
  expensesByCategory: Array<{
    categoryId: string | null;
    categoryName: string;
    totalMinor: number;
    count: number;
  }>;
}

export interface ProjectProfitabilityReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    invoicedMinor: number;
    collectedMinor: number;
    laborValueMinor: number;
    expensesMinor: number;
    netProfitMinor: number;
    totalHours: number;
  };
  projects: Array<{
    projectId: string;
    projectKey: string;
    projectName: string;
    customerName: string;
    billingType: string;
    invoicedMinor: number;
    collectedMinor: number;
    billableHours: number;
    nonBillableHours: number;
    laborValueMinor: number;
    expensesMinor: number;
    netProfitMinor: number;
    marginPct: number;
  }>;
}

export interface TimesheetUtilizationReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    totalHours: number;
    billableHours: number;
    nonBillableHours: number;
    utilizationPct: number;
    billableValueMinor: number;
    unbilledHours: number;
  };
  byMember: Array<{
    userId: string;
    memberName: string;
    memberTitle: string;
    totalHours: number;
    billableHours: number;
    nonBillableHours: number;
    utilizationPct: number;
    billableValueMinor: number;
    unbilledHours: number;
  }>;
}

export interface SalesPipelineReportDto {
  range: ReportDateRange;
  currency: string;
  totals: {
    totalLeads: number;
    openLeads: number;
    wonLeads: number;
    lostLeads: number;
    convertedLeads: number;
    conversionRatePct: number;
    totalPipelineValueMinor: number;
    weightedPipelineValueMinor: number;
    wonValueMinor: number;
    averageDealMinor: number;
    proposalsSent: number;
    proposalsAccepted: number;
    estimatesSent: number;
    estimatesAccepted: number;
  };
  byStage: Array<{
    stageId: string;
    stageName: string;
    probability: number;
    leadCount: number;
    valueMinor: number;
    weightedValueMinor: number;
  }>;
  bySource: Array<{
    sourceName: string;
    leadCount: number;
    wonCount: number;
    conversionRatePct: number;
    valueMinor: number;
  }>;
}

const CSV_FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const PURE_SIGNED_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/;

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Neutralize OWASP CSV/Spreadsheet Formula Injection while keeping pure numeric literals intact
  if (typeof value === 'string' && CSV_FORMULA_TRIGGER_RE.test(str) && !PURE_SIGNED_NUMBER_RE.test(str.trim())) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
