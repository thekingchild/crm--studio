import { z } from 'zod';

export function perfexImportLockKey(workspaceId: string) {
  return `perfex-import:${workspaceId}`;
}

export function parseQueueRedisUrl(redisUrl: string) {
  try {
    const parsed = new URL(redisUrl);
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') throw new Error();
    const db = Number.parseInt(parsed.pathname.slice(1), 10);
    return {
      host: parsed.hostname || '127.0.0.1',
      port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      db: Number.isFinite(db) ? db : 0,
      tls: parsed.protocol === 'rediss:' ? {} : undefined,
    };
  } catch {
    throw new Error('REDIS_URL must be a valid Redis URL with URL-encoded credentials.');
  }
}
import { partialSchema } from './zod-helpers.js';
import type { PortalTicketPriority, PortalTicketStatus } from './engagement.js';

// ============================================================================
// 6.1 & 6.2 — Unified Notification Dispatcher, Email Engine & Meta WhatsApp
// ============================================================================

export const EMAIL_PROVIDERS = ['smtp', 'resend', 'postmark', 'ses'] as const;
export type EmailProviderType = (typeof EMAIL_PROVIDERS)[number];

export const NOTIFICATION_CHANNELS = ['email', 'whatsapp'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_STATUSES = ['queued', 'sending', 'sent', 'held', 'delivered', 'read', 'failed', 'uncertain', 'throttled', 'skipped'] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_STATUSES)[number];
export const COUNTED_WHATSAPP_STATUSES: NotificationDeliveryStatus[] = ['queued', 'sending', 'sent', 'held', 'delivered', 'read', 'uncertain'];

export const NOTIFICATION_EVENT_TYPES = [
  'invoice.sent',
  'invoice.upcoming',
  'invoice.overdue',
  'estimate.sent',
  'proposal.sent',
  'credit_note.sent',
  'contract.sent',
  'payment.receipt',
  'reminder.due',
  'insurance.document',
  'ticket.created',
  'ticket.replied',
  'ticket.sla_warning',
  'ticket.sla_breached',
  'portal.magic_link',
  'auth.password_reset',
  'auth.staff_invite',
  'contract.renewal_alert',
  'expense.approved',
  'custom',
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

// ============================================================================
// Anti-Spam, Reminder Cadence & WhatsApp API Cost Regulation Policy
// ============================================================================

export interface NotificationPolicyDto {
  emailEnabled: boolean;
  whatsappEnabled: boolean;
  respectContactOptIn: boolean;
  // Email anti-spam limits
  emailMaxPerRecipientPerDay: number;
  emailMaxPerWorkspacePerHour: number;
  emailCooldownMinutesSameEvent: number;
  // WhatsApp anti-spam & API cost limits
  whatsappMaxPerRecipientPerDay: number;
  whatsappMaxPerRecipientPerWeek: number;
  whatsappMaxPerWorkspacePerDay: number;
  whatsappMaxPerWorkspacePerMonth: number;
  whatsappCooldownMinutesSameEvent: number;
  whatsappAllowedEventTypes: NotificationEventType[];
  // Billing & transaction reminder cadence
  upcomingInvoiceRemindersEnabled: boolean;
  upcomingInvoiceDaysBefore: number[];
  overdueInvoiceRemindersEnabled: boolean;
  overdueReminderDaysAfter: number[];
  maxRemindersPerInvoice: number;
  minDaysBetweenInvoiceReminders: number;
  invoiceReminderChannels: NotificationChannel[];
  maxContractRenewalReminders: number;
  documentSendCooldownMinutes: number;
  // Quiet hours for automated reminders (transactional auth/receipts bypass)
  quietHoursEnabled: boolean;
  quietHoursStart: string; // HH:mm
  quietHoursEnd: string; // HH:mm
  quietHoursTimezone: string;
  updatedAt?: string;
}

export const DEFAULT_WHATSAPP_ALLOWED_EVENTS: NotificationEventType[] = ['invoice.sent', 'invoice.overdue', 'payment.receipt'];

export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicyDto = {
  emailEnabled: true,
  whatsappEnabled: true,
  respectContactOptIn: true,
  emailMaxPerRecipientPerDay: 10,
  emailMaxPerWorkspacePerHour: 200,
  emailCooldownMinutesSameEvent: 30,
  whatsappMaxPerRecipientPerDay: 2,
  whatsappMaxPerRecipientPerWeek: 6,
  whatsappMaxPerWorkspacePerDay: 100,
  whatsappMaxPerWorkspacePerMonth: 1000,
  whatsappCooldownMinutesSameEvent: 180,
  whatsappAllowedEventTypes: [...DEFAULT_WHATSAPP_ALLOWED_EVENTS],
  upcomingInvoiceRemindersEnabled: true,
  upcomingInvoiceDaysBefore: [3],
  overdueInvoiceRemindersEnabled: true,
  overdueReminderDaysAfter: [1, 7, 14, 30],
  maxRemindersPerInvoice: 4,
  minDaysBetweenInvoiceReminders: 3,
  invoiceReminderChannels: ['email', 'whatsapp'],
  maxContractRenewalReminders: 2,
  documentSendCooldownMinutes: 15,
  quietHoursEnabled: false,
  quietHoursStart: '21:00',
  quietHoursEnd: '08:00',
  quietHoursTimezone: 'UTC',
};

export const notificationPolicySchema = z.object({
  emailEnabled: z.boolean().optional(),
  whatsappEnabled: z.boolean().optional(),
  respectContactOptIn: z.boolean().optional(),
  emailMaxPerRecipientPerDay: z.coerce.number().int().min(1).max(200).optional(),
  emailMaxPerWorkspacePerHour: z.coerce.number().int().min(1).max(10_000).optional(),
  emailCooldownMinutesSameEvent: z.coerce.number().int().min(0).max(10_080).optional(),
  whatsappMaxPerRecipientPerDay: z.coerce.number().int().min(0).max(50).optional(),
  whatsappMaxPerRecipientPerWeek: z.coerce.number().int().min(0).max(200).optional(),
  whatsappMaxPerWorkspacePerDay: z.coerce.number().int().min(0).max(50_000).optional(),
  whatsappMaxPerWorkspacePerMonth: z.coerce.number().int().min(0).max(1_000_000).optional(),
  whatsappCooldownMinutesSameEvent: z.coerce.number().int().min(0).max(43_200).optional(),
  whatsappAllowedEventTypes: z.array(z.enum(NOTIFICATION_EVENT_TYPES)).optional(),
  upcomingInvoiceRemindersEnabled: z.boolean().optional(),
  upcomingInvoiceDaysBefore: z.array(z.coerce.number().int().min(1).max(60)).max(10).optional(),
  overdueInvoiceRemindersEnabled: z.boolean().optional(),
  overdueReminderDaysAfter: z.array(z.coerce.number().int().min(1).max(365)).max(12).optional(),
  maxRemindersPerInvoice: z.coerce.number().int().min(0).max(20).optional(),
  minDaysBetweenInvoiceReminders: z.coerce.number().int().min(1).max(90).optional(),
  invoiceReminderChannels: z.array(z.enum(NOTIFICATION_CHANNELS)).max(2).optional(),
  maxContractRenewalReminders: z.coerce.number().int().min(0).max(10).optional(),
  documentSendCooldownMinutes: z.coerce.number().int().min(0).max(1440).optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  quietHoursEnd: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  quietHoursTimezone: z.string().trim().min(2).max(64).optional(),
});

export function normalizeNotificationPolicy(raw?: Record<string, unknown> | null): NotificationPolicyDto {
  const s = raw && typeof raw === 'object' ? raw : {};
  const clamp = (v: unknown, min: number, max: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fb;
  };
  const normDays = (v: unknown, min: number, max: number, fb: number[]) => {
    if (!Array.isArray(v)) return fb;
    const nums = Array.from(
      new Set(
        v
          .map(Number)
          .filter(n => Number.isFinite(n) && n >= min && n <= max)
          .map(n => Math.round(n)),
      ),
    ).sort((a, b) => a - b);
    return nums;
  };
  const waEvents = Array.isArray(s.whatsappAllowedEventTypes)
    ? s.whatsappAllowedEventTypes.filter((e): e is NotificationEventType => NOTIFICATION_EVENT_TYPES.includes(e as NotificationEventType))
    : DEFAULT_NOTIFICATION_POLICY.whatsappAllowedEventTypes;
  const invChannels = Array.isArray(s.invoiceReminderChannels)
    ? s.invoiceReminderChannels.filter((c): c is NotificationChannel => NOTIFICATION_CHANNELS.includes(c as NotificationChannel))
    : DEFAULT_NOTIFICATION_POLICY.invoiceReminderChannels;

  return {
    emailEnabled: typeof s.emailEnabled === 'boolean' ? s.emailEnabled : DEFAULT_NOTIFICATION_POLICY.emailEnabled,
    whatsappEnabled: typeof s.whatsappEnabled === 'boolean' ? s.whatsappEnabled : DEFAULT_NOTIFICATION_POLICY.whatsappEnabled,
    respectContactOptIn: typeof s.respectContactOptIn === 'boolean' ? s.respectContactOptIn : DEFAULT_NOTIFICATION_POLICY.respectContactOptIn,
    emailMaxPerRecipientPerDay: clamp(s.emailMaxPerRecipientPerDay, 1, 200, DEFAULT_NOTIFICATION_POLICY.emailMaxPerRecipientPerDay),
    emailMaxPerWorkspacePerHour: clamp(s.emailMaxPerWorkspacePerHour, 1, 10_000, DEFAULT_NOTIFICATION_POLICY.emailMaxPerWorkspacePerHour),
    emailCooldownMinutesSameEvent: clamp(s.emailCooldownMinutesSameEvent, 0, 10_080, DEFAULT_NOTIFICATION_POLICY.emailCooldownMinutesSameEvent),
    whatsappMaxPerRecipientPerDay: clamp(s.whatsappMaxPerRecipientPerDay, 0, 50, DEFAULT_NOTIFICATION_POLICY.whatsappMaxPerRecipientPerDay),
    whatsappMaxPerRecipientPerWeek: clamp(s.whatsappMaxPerRecipientPerWeek, 0, 200, DEFAULT_NOTIFICATION_POLICY.whatsappMaxPerRecipientPerWeek),
    whatsappMaxPerWorkspacePerDay: clamp(s.whatsappMaxPerWorkspacePerDay, 0, 50_000, DEFAULT_NOTIFICATION_POLICY.whatsappMaxPerWorkspacePerDay),
    whatsappMaxPerWorkspacePerMonth: clamp(s.whatsappMaxPerWorkspacePerMonth, 0, 1_000_000, DEFAULT_NOTIFICATION_POLICY.whatsappMaxPerWorkspacePerMonth),
    whatsappCooldownMinutesSameEvent: clamp(s.whatsappCooldownMinutesSameEvent, 0, 43_200, DEFAULT_NOTIFICATION_POLICY.whatsappCooldownMinutesSameEvent),
    whatsappAllowedEventTypes: waEvents,
    upcomingInvoiceRemindersEnabled:
      typeof s.upcomingInvoiceRemindersEnabled === 'boolean' ? s.upcomingInvoiceRemindersEnabled : DEFAULT_NOTIFICATION_POLICY.upcomingInvoiceRemindersEnabled,
    upcomingInvoiceDaysBefore: normDays(s.upcomingInvoiceDaysBefore, 1, 60, DEFAULT_NOTIFICATION_POLICY.upcomingInvoiceDaysBefore),
    overdueInvoiceRemindersEnabled:
      typeof s.overdueInvoiceRemindersEnabled === 'boolean' ? s.overdueInvoiceRemindersEnabled : DEFAULT_NOTIFICATION_POLICY.overdueInvoiceRemindersEnabled,
    overdueReminderDaysAfter: normDays(s.overdueReminderDaysAfter, 1, 365, DEFAULT_NOTIFICATION_POLICY.overdueReminderDaysAfter),
    maxRemindersPerInvoice: clamp(s.maxRemindersPerInvoice, 0, 20, DEFAULT_NOTIFICATION_POLICY.maxRemindersPerInvoice),
    minDaysBetweenInvoiceReminders: clamp(s.minDaysBetweenInvoiceReminders, 1, 90, DEFAULT_NOTIFICATION_POLICY.minDaysBetweenInvoiceReminders),
    invoiceReminderChannels: invChannels,
    maxContractRenewalReminders: clamp(s.maxContractRenewalReminders, 0, 10, DEFAULT_NOTIFICATION_POLICY.maxContractRenewalReminders),
    documentSendCooldownMinutes: clamp(s.documentSendCooldownMinutes, 0, 1440, DEFAULT_NOTIFICATION_POLICY.documentSendCooldownMinutes),
    quietHoursEnabled: typeof s.quietHoursEnabled === 'boolean' ? s.quietHoursEnabled : DEFAULT_NOTIFICATION_POLICY.quietHoursEnabled,
    quietHoursStart:
      typeof s.quietHoursStart === 'string' && /^\d{2}:\d{2}$/.test(s.quietHoursStart) ? s.quietHoursStart : DEFAULT_NOTIFICATION_POLICY.quietHoursStart,
    quietHoursEnd: typeof s.quietHoursEnd === 'string' && /^\d{2}:\d{2}$/.test(s.quietHoursEnd) ? s.quietHoursEnd : DEFAULT_NOTIFICATION_POLICY.quietHoursEnd,
    quietHoursTimezone:
      typeof s.quietHoursTimezone === 'string' && s.quietHoursTimezone.trim().length >= 2
        ? s.quietHoursTimezone.trim().slice(0, 64)
        : DEFAULT_NOTIFICATION_POLICY.quietHoursTimezone,
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
  };
}

export interface NotificationUsageStatsDto {
  emailSentLastHour: number;
  emailSentToday: number;
  whatsappSentToday: number;
  whatsappSentThisMonth: number;
  whatsappDailyResetAt: string;
  whatsappMonthlyResetAt: string;
  throttledLast24h: number;
  throttledThisMonth: number;
  policy: NotificationPolicyDto;
}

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

export const whatsappGraphVersionPattern = /^v\d+\.\d+$/;
export const whatsappMetaIdPattern = /^\d+$/;

const whatsappMetaIdSchema = z
  .string()
  .trim()
  .max(120)
  .refine(value => !value || whatsappMetaIdPattern.test(value), {
    message: 'Use the numeric ID from Meta.',
  });

export const upsertWhatsappConfigSchema = z.object({
  enabled: z.boolean().default(false),
  phoneNumberId: whatsappMetaIdSchema.default(''),
  wabaId: whatsappMetaIdSchema.default(''),
  apiVersion: z.string().trim().max(24).regex(whatsappGraphVersionPattern, 'Use a version such as v21.0.').default('v21.0'),
  accessToken: z.string().trim().max(1000).optional(),
  webhookVerifyToken: z.string().max(240).optional(),
  appSecret: z.string().max(500).optional(),
  defaultLanguage: z.string().trim().max(16).optional().default('en_US'),
  sendPdfDocuments: z.boolean().optional(),
});

export interface WhatsappConnectionCheckDto {
  sender: { state: 'verified' | 'failed'; detail: string };
  templates: { state: 'verified' | 'failed' | 'not_configured'; detail: string };
}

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

export const NOTIFICATION_MERGE_VARIABLES = [
  'workspace_name',
  'customer_name',
  'contact_name',
  'document_number',
  'document_title',
  'amount_formatted',
  'balance_due_formatted',
  'issue_date',
  'due_date',
  'payment_date',
  'public_url',
  'pdf_url',
  'receipt_number',
  'ticket_number',
  'ticket_subject',
  'sla_tier',
  'sla_due_at',
  'reply_body',
  'days_overdue',
] as const;

export const whatsappButtonSources = ['public_url', 'pdf_url'] as const;
export const whatsappTemplateMappingSchema = z.object({
  buttons: z
    .record(
      z.string().regex(/^(0|[1-9][0-9]?)$/),
      z.object({
        source: z.enum(whatsappButtonSources),
        urlPrefix: z.string().startsWith('https://').max(2000),
      }),
    )
    .optional(),
  templateId: z.string().regex(whatsappMetaIdPattern).max(120),
  name: z
    .string()
    .min(1)
    .max(140)
    .regex(/^[a-z0-9_]+$/),
  language: z
    .string()
    .min(2)
    .max(16)
    .regex(/^[a-zA-Z_]+$/),
  fields: z.record(
    z
      .string()
      .regex(/^(body|header):[a-zA-Z0-9_]+$/)
      .max(90),
    z.enum(NOTIFICATION_MERGE_VARIABLES),
  ),
});
export type WhatsappTemplateMapping = z.infer<typeof whatsappTemplateMappingSchema>;
export type WhatsappMergeField = WhatsappTemplateMapping['fields'][string];

const whatsappCommonFields = ['workspace_name', 'customer_name', 'contact_name', 'public_url'] as const;
const whatsappInvoiceFields = ['pdf_url', 'document_number', 'amount_formatted', 'balance_due_formatted', 'issue_date', 'due_date'] as const;
export const WHATSAPP_EVENT_FIELDS: Partial<Record<NotificationEventType, readonly WhatsappMergeField[]>> = {
  'invoice.sent': [...whatsappCommonFields, ...whatsappInvoiceFields],
  'invoice.overdue': [...whatsappCommonFields, ...whatsappInvoiceFields, 'days_overdue'],
  'estimate.sent': [...whatsappCommonFields, 'pdf_url', 'document_number', 'amount_formatted', 'issue_date', 'due_date'],
  'proposal.sent': [...whatsappCommonFields, 'pdf_url', 'document_number', 'document_title', 'amount_formatted', 'due_date'],
  'contract.sent': [...whatsappCommonFields, 'pdf_url', 'document_number', 'document_title', 'amount_formatted', 'due_date'],
  'credit_note.sent': [...whatsappCommonFields, 'pdf_url', 'document_number', 'amount_formatted', 'issue_date'],
  'payment.receipt': [...whatsappCommonFields, 'pdf_url', 'document_number', 'amount_formatted', 'balance_due_formatted', 'receipt_number', 'payment_date'],
  'insurance.document': ['contact_name', 'document_title', 'public_url', 'workspace_name'],
  'ticket.created': [...whatsappCommonFields, 'ticket_number', 'ticket_subject', 'sla_tier'],
};

export interface WhatsappCatalogTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  header: string;
  body: string;
  footer: string;
  parameters: Array<{ key: string; section: 'header' | 'body'; token: string }>;
  buttons: Array<{ index: number; type: string; label: string; url?: string }>;
  unsupported: string | null;
}

export interface WhatsappTemplatePreview {
  header: string;
  body: string;
  footer: string;
  buttons: Array<{ label: string; url?: string }>;
}

export const whatsappMappingPreviewSchema = z.object({
  eventType: z.enum(NOTIFICATION_EVENT_TYPES),
  mapping: whatsappTemplateMappingSchema,
  recipient: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, 'Use an international WhatsApp number with a leading +.')
    .optional(),
});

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
  whatsappMapping: whatsappTemplateMappingSchema.nullable().optional(),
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
  whatsappMapping?: WhatsappTemplateMapping | null;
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
  whatsappTemplate: z
    .object({
      name: z
        .string()
        .trim()
        .min(1)
        .max(140)
        .regex(/^[a-z0-9_]+$/, 'Use the exact approved Meta template name.'),
      language: z
        .string()
        .trim()
        .min(2)
        .max(16)
        .regex(/^[a-zA-Z_]+$/),
      bodyParameters: z.array(z.string().trim().min(1).max(1024)).max(20).default([]),
      buttonSuffix: z.string().trim().min(1).max(1024).optional(),
    })
    .optional(),
});
export type SendTestNotificationInput = z.infer<typeof sendTestNotificationSchema>;

export const dispatchDocumentNotificationSchema = z.object({
  channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).default(['email']),
  recipientEmail: z.string().trim().email().optional(),
  recipientPhone: z.string().trim().min(6).max(30).optional(),
  customMessage: z.string().max(2000).optional(),
  attachPdf: z.boolean().optional(),
});

export function getSampleNotificationVariables(workspaceName = 'CRM Studio'): Record<string, string> {
  return {
    workspace_name: workspaceName,
    customer_name: 'Lagos Design Collective',
    contact_name: 'Adaeze Okafor',
    document_number: 'INV-2026-000142',
    document_title: 'Brand Identity & Web Platform Retainer',
    amount_formatted: '₦850,000.00',
    balance_due_formatted: '₦850,000.00',
    issue_date: '2026-12-11',
    due_date: '2026-12-22',
    payment_date: '2026-12-12',
    public_url: 'https://studio.example.com/p/invoice/sample-token',
    receipt_number: 'RCPT-2026-000089',
    ticket_number: 'TKT-2026-0104',
    ticket_subject: 'SSL certificate renewal on staging',
    sla_tier: 'Enterprise 24×7 Mission-Critical',
    sla_due_at: '2026-12-09 16:30 UTC',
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
  isActive?: boolean;
}

export const DEFAULT_NOTIFICATION_TEMPLATES: DefaultNotificationTemplateSeed[] = [
  {
    eventType: 'invoice.sent',
    channel: 'email',
    name: 'Invoice Issued (Email)',
    subject: 'Invoice {{document_number}} from {{workspace_name}} — {{amount_formatted}}',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Your invoice <strong>{{document_number}}</strong> from {{workspace_name}} is ready. You can review the line items, download the PDF, or settle the balance online using the link below.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Invoice</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{document_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Amount due</td><td align="right" style="padding:10px 0;font-size:14.5px;font-weight:700;color:#111827;border-top:1px solid #f3f4f6;">{{amount_formatted}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Due date</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{due_date}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View &amp; pay invoice</a></p>',
    bodyText: 'Hi {{contact_name}}, Invoice {{document_number}} for {{amount_formatted}} (due {{due_date}}) is ready: {{public_url}}',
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
    eventType: 'invoice.upcoming',
    channel: 'email',
    name: 'Invoice Due Soon Reminder (Email)',
    subject: 'Friendly Reminder: Invoice {{document_number}} is due on {{due_date}}',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">This is a quick reminder that invoice <strong>{{document_number}}</strong> with an open balance of <strong>{{balance_due_formatted}}</strong> is due on <strong>{{due_date}}</strong>.</p><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View &amp; pay invoice</a></p>',
    bodyText: 'Friendly reminder: Invoice {{document_number}} ({{balance_due_formatted}}) is due on {{due_date}}. View & pay: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View & Pay Invoice',
    attachPdf: true,
  },
  {
    eventType: 'invoice.upcoming',
    channel: 'whatsapp',
    name: 'Invoice Due Soon Reminder (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText:
      'Hi {{contact_name}}, friendly reminder that invoice {{document_number}} ({{balance_due_formatted}}) is due on {{due_date}}. Pay online: {{public_url}}',
    whatsappTemplateName: 'crm_invoice_upcoming',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View & Pay Invoice',
    attachPdf: false,
  },
  {
    eventType: 'invoice.overdue',
    channel: 'email',
    name: 'Invoice Overdue Reminder (Email)',
    subject: 'Reminder: Invoice {{document_number}} is {{days_overdue}} day(s) overdue',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">This is a polite reminder that invoice <strong>{{document_number}}</strong> has an open balance of <strong>{{balance_due_formatted}}</strong> and is now <strong>{{days_overdue}} day(s)</strong> past due.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Invoice</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{document_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Outstanding balance</td><td align="right" style="padding:10px 0;font-size:14.5px;font-weight:700;color:#b23c30;border-top:1px solid #f3f4f6;">{{balance_due_formatted}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Original due date</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{due_date}} ({{days_overdue}}d overdue)</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#b23c30;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Pay balance online</a></p>',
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
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">We have prepared estimate <strong>{{document_number}}</strong> for your review. You can toggle optional items and approve online.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Estimate</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{document_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Estimated total</td><td align="right" style="padding:10px 0;font-size:14.5px;font-weight:700;color:#111827;border-top:1px solid #f3f4f6;">{{amount_formatted}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Valid until</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{due_date}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Review &amp; accept estimate</a></p>',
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
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Your proposal <strong>{{document_title}}</strong> is ready. You can review deliverables, pricing, and sign directly online.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Proposal</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{document_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Proposed investment</td><td align="right" style="padding:10px 0;font-size:14.5px;font-weight:700;color:#111827;border-top:1px solid #f3f4f6;">{{amount_formatted}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Expires on</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{due_date}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Open proposal</a></p>',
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
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Credit note <strong>{{document_number}}</strong> for <strong>{{amount_formatted}}</strong> has been credited to your account with {{workspace_name}}.</p><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View credit note</a></p>',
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
    subject: 'Action Required: Sign contract {{document_number}} — {{document_title}}',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Agreement <strong>{{document_title}}</strong> ({{document_number}}) is ready for your review and electronic signature.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Contract</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{document_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Title</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{document_title}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Review &amp; sign contract</a></p>',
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
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Thank you for your payment. Your transaction has been verified and applied to invoice <strong>{{document_number}}</strong>.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Receipt</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">{{receipt_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Amount paid</td><td align="right" style="padding:10px 0;font-size:14.5px;font-weight:700;color:#1e6b43;border-top:1px solid #f3f4f6;">{{amount_formatted}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Remaining balance</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{balance_due_formatted}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#25754b;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View invoice &amp; receipt</a></p>',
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
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">We have logged your support request and assigned it to our team. You can reply directly to this email or follow live updates in the Client Portal.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;"><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;">Ticket</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:600;color:#111827;">#{{ticket_number}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">Subject</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{ticket_subject}}</td></tr><tr><td style="padding:10px 0;font-size:13.5px;color:#6b7280;border-top:1px solid #f3f4f6;">SLA tier</td><td align="right" style="padding:10px 0;font-size:13.5px;font-weight:500;color:#111827;border-top:1px solid #f3f4f6;">{{sla_tier}}</td></tr></table><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Track ticket in portal</a></p>',
    bodyText: 'Ticket #{{ticket_number}} ("{{ticket_subject}}") received under SLA {{sla_tier}}. Reply to this email to add updates.',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Portal',
    attachPdf: false,
  },
  {
    eventType: 'insurance.document',
    channel: 'whatsapp',
    name: 'Private insurance document (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: '',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open portal',
    attachPdf: false,
    isActive: false,
  },
  {
    eventType: 'ticket.created',
    channel: 'whatsapp',
    name: 'Support Ticket Received (WhatsApp)',
    subject: '',
    bodyHtml: '',
    bodyText: '',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View ticket',
    attachPdf: false,
    isActive: false,
  },
  {
    eventType: 'ticket.replied',
    channel: 'email',
    name: 'Support Ticket Reply (Email)',
    subject: 'Re: [#{{ticket_number}}] {{ticket_subject}}',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 14px;">There is a new response on support ticket <strong>#{{ticket_number}}</strong> (<em>{{ticket_subject}}</em>):</p><div style="margin:16px 0;padding:12px 16px;border-left:2px solid #d4d4d8;color:#1f2328;font-size:14.5px;line-height:1.65;">{{reply_body}}</div><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Reply in client portal</a></p>',
    bodyText: 'Update on ticket #{{ticket_number}}: {{reply_body}} — {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Ticket',
    attachPdf: false,
  },
  {
    eventType: 'ticket.sla_breached',
    channel: 'email',
    name: 'Ticket SLA Breach Alert (Email)',
    subject: '[SLA ALERT] Ticket #{{ticket_number}} breached SLA ({{sla_tier}})',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi Team,</p><p style="margin:0 0 16px;">Support ticket <strong>#{{ticket_number}}</strong> (<em>{{ticket_subject}}</em>) for <strong>{{customer_name}}</strong> has breached its <strong>{{sla_tier}}</strong> SLA deadline ({{sla_due_at}}). Immediate attention is required.</p><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#b23c30;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Open ticket</a></p>',
    bodyText: 'SLA ALERT: Ticket #{{ticket_number}} ({{ticket_subject}}) breached {{sla_tier}} SLA ({{sla_due_at}}): {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Ticket',
    attachPdf: false,
  },
  {
    eventType: 'portal.magic_link',
    channel: 'email',
    name: 'Client Portal Magic Sign-In Link (Email)',
    subject: 'Your sign-in link for {{workspace_name}} Client Portal',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Use the one-time sign-in button below to access your <strong>{{workspace_name}}</strong> Client Portal. This link expires in 30 minutes.</p><p style="margin:22px 0 8px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Sign in to client portal</a></p><p style="margin:12px 0 0;font-size:12.5px;color:#71717a;">If you did not request this link, you can safely ignore this email.</p>',
    bodyText: 'Sign in to {{workspace_name}} Client Portal: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'Open Portal',
    attachPdf: false,
  },
  {
    eventType: 'expense.approved',
    channel: 'email',
    name: 'Expense Approved Notification (Email)',
    subject: 'Expense Approved: {{document_title}} ({{amount_formatted}})',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{contact_name}},</p><p style="margin:0 0 16px;">Your expense submission <strong>{{document_title}}</strong> for <strong>{{amount_formatted}}</strong> has been approved.</p><p style="margin:22px 0 6px;"><a href="{{public_url}}" style="display:inline-block;padding:10px 20px;background:#25754b;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View expense record</a></p>',
    bodyText: 'Your expense "{{document_title}}" ({{amount_formatted}}) has been approved: {{public_url}}',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Expense',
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

export const DEPARTMENT_AUTO_ASSIGN_MODES = ['none', 'specific', 'round_robin', 'least_busy'] as const;
export type DepartmentAutoAssignMode = (typeof DEPARTMENT_AUTO_ASSIGN_MODES)[number];

export const createTicketDepartmentSchema = z.object({
  name: z.string().trim().min(1, 'Department name is required').max(120),
  email: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  fromName: z.string().trim().max(120).optional().default(''),
  replyToEmail: z.string().trim().email('Valid reply-to email required').or(z.literal('')).optional().default(''),
  description: z.string().max(400).optional().default(''),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default('#4b5bd6'),
  defaultPriority: z.enum(['low', 'medium', 'high', 'urgent']).optional().default('medium'),
  autoAssignMode: z.enum(DEPARTMENT_AUTO_ASSIGN_MODES).optional().default('none'),
  defaultAssigneeId: z.string().uuid().nullable().optional(),
  slaPolicyId: z.string().uuid().nullable().optional(),
  slaFirstResponseMinutes: z.coerce.number().int().min(5).max(43_200).optional().default(240), // 4 hours
  slaResolutionMinutes: z.coerce.number().int().min(15).max(129_600).optional().default(2880), // 48 hours
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  isPublic: z.boolean().optional().default(true),
  autoReplyEnabled: z.boolean().optional().default(true),
  imapEnabled: z.boolean().optional().default(false),
  imapHost: z.string().trim().max(200).optional().default(''),
  imapPort: z.coerce.number().int().min(1).max(65535).optional().default(993),
  imapSecure: z.boolean().optional().default(true),
  imapUser: z.string().trim().max(200).optional().default(''),
  imapPassword: z.string().max(500).optional(),
  imapFolder: z.string().trim().max(120).optional().default('INBOX'),
  imapDeleteAfterImport: z.boolean().optional().default(false),
});
export const updateTicketDepartmentSchema = partialSchema(createTicketDepartmentSchema);

export interface TicketDepartmentDto {
  id: string;
  name: string;
  email: string;
  fromName: string;
  replyToEmail: string;
  description: string;
  color: string;
  defaultPriority: PortalTicketPriority;
  autoAssignMode: DepartmentAutoAssignMode;
  defaultAssigneeId: string | null;
  slaPolicyId: string | null;
  slaFirstResponseMinutes: number;
  slaResolutionMinutes: number;
  isDefault: boolean;
  isActive: boolean;
  isPublic: boolean;
  autoReplyEnabled: boolean;
  imapEnabled: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  hasImapPassword: boolean;
  imapFolder: string;
  imapDeleteAfterImport: boolean;
  lastPolledAt: string | null;
  lastPollError: string | null;
  ticketCount?: number;
  createdAt: string;
  updatedAt: string;
}

export const createCannedReplySchema = z.object({
  departmentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Title is required').max(140),
  shortcut: z.string().trim().max(40).optional().default(''),
  body: z.string().trim().min(1, 'Reply body is required').max(8000),
});
export const updateCannedReplySchema = partialSchema(createCannedReplySchema);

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
  lastPolledAt: string | null;
  lastPollError: string | null;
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
  description: z.string().trim().min(1, 'Description is required').max(30_000),
  descriptionHtml: z.string().max(60_000).optional(),
  tags: z.array(z.string().trim().max(40)).optional().default([]),
  customFields: z.record(z.string(), z.unknown()).optional().default({}),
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
  customFields: z.record(z.string(), z.unknown()).optional(),
});

export const createStaffTicketReplySchema = z.object({
  body: z.string().trim().min(1, 'Reply body is required').max(30_000),
  bodyHtml: z.string().max(60_000).optional(),
  isInternal: z.boolean().optional().default(false),
  includeSignature: z.boolean().optional().default(false),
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
  references: z.string().max(2000).optional(),
});

export interface HelpdeskTicketReplyDto {
  id: string;
  ticketId: string;
  authorType: 'staff' | 'client';
  authorName: string;
  body: string;
  bodyHtml?: string | null;
  emailMessageId?: string | null;
  isInternal: boolean;
  source: TicketSource;
  createdAt: string;
}

export const ACTIVE_HELPDESK_TICKET_STATUSES = ['open', 'in_progress', 'on_hold'] as const;

export interface HelpdeskQueueCountsDto {
  active: number;
  waitingOnCustomer: number;
}

export interface TicketSlaState {
  firstResponseStatus: 'met' | 'on_track' | 'at_risk' | 'breached' | 'paused' | 'none';
  resolutionStatus: 'met' | 'on_track' | 'at_risk' | 'breached' | 'paused' | 'none';
  firstResponseRemainingMinutes: number | null;
  resolutionRemainingMinutes: number | null;
  isPaused?: boolean;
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
  descriptionHtml?: string | null;
  emailMessageId?: string | null;
  emailFrom?: string | null;
  emailTo?: string | null;
  tags: string[];
  slaPolicyId?: string | null;
  slaContractId?: string | null;
  slaTierName?: string;
  slaCoverage?: 'contact_contract' | 'customer_contract' | 'default_policy' | 'expired_contract_fallback' | 'none';
  slaPausedAt?: string | null;
  slaTotalPausedMinutes?: number;
  slaFirstResponseDueAt: string | null;
  slaResolutionDueAt: string | null;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  slaBreached: boolean;
  sla: TicketSlaState;
  customFields?: Record<string, unknown>;
  replies: HelpdeskTicketReplyDto[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export function computeTicketSlaState(
  ticket: {
    status: string;
    slaFirstResponseDueAt: string | null;
    slaResolutionDueAt: string | null;
    firstResponseAt: string | null;
    resolvedAt: string | null;
    slaPausedAt?: string | null;
  },
  nowMs = Date.now(),
): TicketSlaState {
  const isPaused = Boolean(ticket.slaPausedAt);
  const evalMetric = (dueIso: string | null, doneIso: string | null, respectPause: boolean) => {
    if (!dueIso) return { state: 'none' as const, remainingMinutes: null };
    const dueMs = Date.parse(dueIso);
    if (doneIso) {
      const doneMs = Date.parse(doneIso);
      return {
        state: doneMs <= dueMs ? ('met' as const) : ('breached' as const),
        remainingMinutes: Math.round((dueMs - doneMs) / 60_000),
      };
    }
    if (respectPause && isPaused && ticket.slaPausedAt) {
      const pausedMs = Date.parse(ticket.slaPausedAt);
      return {
        state: 'paused' as const,
        remainingMinutes: Math.round((dueMs - pausedMs) / 60_000),
      };
    }
    const remMin = Math.round((dueMs - nowMs) / 60_000);
    if (remMin < 0) return { state: 'breached' as const, remainingMinutes: remMin };
    if (remMin <= 60) return { state: 'at_risk' as const, remainingMinutes: remMin };
    return { state: 'on_track' as const, remainingMinutes: remMin };
  };

  const fr = evalMetric(ticket.slaFirstResponseDueAt, ticket.firstResponseAt, false);
  const resDone = ticket.resolvedAt ?? (ticket.status === 'closed' ? new Date(nowMs).toISOString() : null);
  const res = evalMetric(ticket.slaResolutionDueAt, resDone, true);

  return {
    firstResponseStatus: fr.state,
    resolutionStatus: res.state,
    firstResponseRemainingMinutes: fr.remainingMinutes,
    resolutionRemainingMinutes: res.remainingMinutes,
    isPaused,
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
export const updateKbCategorySchema = partialSchema(createKbCategorySchema);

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
export const updateKbArticleSchema = partialSchema(createKbArticleSchema);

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
  'collections',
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

export const collectionRangeSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to && 2 * Date.parse(from) - Date.parse(to) - 86_400_000 >= Date.parse('0001-01-01'));

export interface CollectionRow {
  period: 'current' | 'previous';
  currency: string;
  invoiceCount: number;
  invoicedMinor: number;
  collectedMinor: number;
  outstandingMinor: number;
  settledCount: number;
  totalDays: number;
  averageDays: number | null;
  excludedCount: number;
}

export interface CollectionsReportDto {
  range: ReportDateRange;
  observedThrough: string;
  requestedDays: number;
  comparableDays: number;
  current: ReportDateRange | null;
  previous: ReportDateRange | null;
  rows: CollectionRow[];
}

export interface SubscriptionMrrMovement {
  currency: string;
  openingMinor: number;
  newMinor: number;
  expansionMinor: number;
  contractionMinor: number;
  suspendedMinor: number;
  resumedMinor: number;
  churnMinor: number;
  closingMinor: number;
}

export interface RevenueMrrReportDto {
  missingRates?: string[];
  mrrAsOf: string;
  unconvertedCurrencies: string[];
  subscriptionMovements: SubscriptionMrrMovement[];
  recurringByCurrency: Array<{ currency: string; standaloneMinor: number; subscriptionMinor: number }>;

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
    reportMrrMinor: number;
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
  missingRates?: string[];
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
  missingRates?: string[];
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
