import { audienceNameSchema } from './crm.js';
import { z } from 'zod';
import type { EmailLayoutStyle } from './email-layout.js';
import { EMAIL_PROVIDERS, type EmailProviderType } from './operations.js';
import { partialSchema } from './zod-helpers.js';

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled', 'failed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_RECIPIENT_STATUSES = ['pending', 'sent', 'failed', 'skipped', 'unsubscribed'] as const;
export type CampaignRecipientStatus = (typeof CAMPAIGN_RECIPIENT_STATUSES)[number];

export const CAMPAIGN_LAYOUT_STYLES = ['simple', 'branded', 'plain'] as const;
export type CampaignLayoutStyle = (typeof CAMPAIGN_LAYOUT_STYLES)[number];

export const CAMPAIGN_TRANSPORT_MODES = ['dedicated', 'workspace_default'] as const;
export type CampaignTransportMode = (typeof CAMPAIGN_TRANSPORT_MODES)[number];

export const CAMPAIGN_AUDIENCE_SOURCES = ['customers', 'leads', 'customers_and_leads', 'manual'] as const;
export type CampaignAudienceSource = (typeof CAMPAIGN_AUDIENCE_SOURCES)[number];

export const CAMPAIGN_MERGE_VARIABLES = ['first_name', 'name', 'company', 'email', 'workspace_name', 'unsubscribe_url'] as const;
export const MAX_MANUAL_CAMPAIGN_EMAILS = 500;

export function hasCampaignContent(html: string, text = ''): boolean {
  return Boolean(text.trim() || html.replace(/<[^>]+>|&nbsp;|&#160;|&#xA0;/gi, '').trim() || /<img\s+[^>]*\bsrc\s*=/i.test(html));
}

export const campaignAudienceSchema = z.object({
  source: z.enum(CAMPAIGN_AUDIENCE_SOURCES).default('customers'),
  customerTypes: z.array(z.enum(['company', 'individual'])).default([]),
  customerStatuses: z.array(z.enum(['active', 'inactive', 'archived'])).default(['active']),
  customerGroupIds: z.array(z.string().uuid()).default([]),
  includeCustomerEmail: z.boolean().default(true),
  includeContacts: z.boolean().default(true),
  onlyEmailOptIn: z.boolean().default(true),
  leadStageIds: z.array(z.string().uuid()).default([]),
  leadStatuses: z.array(z.enum(['open', 'won', 'lost'])).default(['open']),
  manualEmails: z.array(z.string().trim().email('Invalid manual recipient email')).max(MAX_MANUAL_CAMPAIGN_EMAILS).default([]),
});
export type CampaignAudienceFilterDto = z.infer<typeof campaignAudienceSchema>;

export const DEFAULT_CAMPAIGN_AUDIENCE: CampaignAudienceFilterDto = {
  source: 'customers',
  customerTypes: [],
  customerStatuses: ['active'],
  customerGroupIds: [],
  includeCustomerEmail: true,
  includeContacts: true,
  onlyEmailOptIn: true,
  leadStageIds: [],
  leadStatuses: ['open'],
  manualEmails: [],
};

export const campaignListSchema = z.object({ name: audienceNameSchema, audience: campaignAudienceSchema });
export type CampaignListInput = z.infer<typeof campaignListSchema>;
export type CampaignListDto = CampaignListInput & { id: string };

export const createCampaignSenderSchema = z.object({
  name: z.string().trim().min(1, 'Profile name is required').max(120),
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  transportMode: z.enum(CAMPAIGN_TRANSPORT_MODES).optional().default('dedicated'),
  provider: z.enum(EMAIL_PROVIDERS).optional().default('smtp'),
  fromName: z.string().trim().min(1, 'Sender name is required').max(120),
  fromEmail: z.string().trim().email('Valid sender email is required').max(180),
  replyTo: z.string().trim().email('Valid reply-to email required').or(z.literal('')).optional().default(''),
  smtpHost: z.string().trim().max(200).optional().default(''),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional().default(587),
  smtpSecure: z.boolean().optional().default(false),
  smtpUser: z.string().trim().max(200).optional().default(''),
  smtpPass: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
  sesRegion: z.string().trim().max(60).optional().default('us-east-1'),
  sesAccessKeyId: z.string().trim().max(200).optional().default(''),
  sesSecretAccessKey: z.string().max(500).optional(),
  dailyLimit: z.coerce.number().int().min(0).max(500_000).optional().default(2000),
  hourlyLimit: z.coerce.number().int().min(0).max(100_000).optional().default(300),
  batchSize: z.coerce.number().int().min(1).max(500).optional().default(50),
  throttleMs: z.coerce.number().int().min(0).max(10_000).optional().default(150),
  companyAddress: z.string().max(500).optional().default(''),
  unsubscribeFooterText: z.string().max(300).optional().default('You are receiving this email because you are a valued contact.'),
  trackOpensDefault: z.boolean().optional().default(true),
  trackClicksDefault: z.boolean().optional().default(true),
});
export const updateCampaignSenderSchema = partialSchema(createCampaignSenderSchema);

export const testCampaignSenderSchema = z.object({
  toEmail: z.string().trim().email('Valid test recipient email required'),
  smtpHost: z.string().trim().max(200).optional(),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional(),
  smtpSecure: z.boolean().optional(),
  smtpUser: z.string().trim().max(200).optional(),
  smtpPass: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
  sesRegion: z.string().trim().max(60).optional(),
  sesAccessKeyId: z.string().trim().max(200).optional(),
  sesSecretAccessKey: z.string().max(500).optional(),
  fromName: z.string().trim().max(120).optional(),
  fromEmail: z.string().trim().email().optional(),
  replyTo: z.string().trim().email().or(z.literal('')).optional(),
  provider: z.enum(EMAIL_PROVIDERS).optional(),
  transportMode: z.enum(CAMPAIGN_TRANSPORT_MODES).optional(),
});

export interface CampaignSenderProfileDto {
  id: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  transportMode: CampaignTransportMode;
  provider: EmailProviderType;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasSmtpPass: boolean;
  hasApiKey: boolean;
  sesRegion: string;
  sesAccessKeyId: string;
  hasSesSecretAccessKey: boolean;
  dailyLimit: number;
  hourlyLimit: number;
  batchSize: number;
  throttleMs: number;
  companyAddress: string;
  unsubscribeFooterText: string;
  trackOpensDefault: boolean;
  trackClicksDefault: boolean;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
  sentToday?: number;
  sentThisHour?: number;
  createdAt: string;
  updatedAt: string;
}

export const createCampaignTemplateSchema = z.object({
  name: z.string().trim().min(1, 'Template name is required').max(140),
  category: z.string().trim().max(60).optional().default('General'),
  description: z.string().max(300).optional().default(''),
  subject: z.string().trim().min(1, 'Subject is required').max(220),
  previewText: z.string().max(220).optional().default(''),
  bodyHtml: z.string().min(1, 'Email body is required').max(150_000),
  bodyText: z.string().max(100_000).optional().default(''),
  layoutStyle: z.enum(CAMPAIGN_LAYOUT_STYLES).optional().default('simple'),
});
export const updateCampaignTemplateSchema = partialSchema(createCampaignTemplateSchema);

export interface CampaignTemplateDto {
  id: string;
  name: string;
  category: string;
  description: string;
  subject: string;
  previewText: string;
  bodyHtml: string;
  bodyText: string;
  layoutStyle: EmailLayoutStyle;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1, 'Campaign name is required').max(160),
  subject: z.string().trim().min(1, 'Email subject is required').max(220),
  previewText: z.string().max(220).optional().default(''),
  senderProfileId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
  bodyHtml: z.string().min(1, 'Campaign content is required').max(150_000),
  bodyText: z.string().max(100_000).optional().default(''),
  layoutStyle: z.enum(CAMPAIGN_LAYOUT_STYLES).optional().default('simple'),
  audience: campaignAudienceSchema.optional().default(DEFAULT_CAMPAIGN_AUDIENCE),
  trackOpens: z.boolean().optional().default(true),
  trackClicks: z.boolean().optional().default(true),
});
export const updateCampaignSchema = partialSchema(createCampaignSchema);

export const dispatchCampaignSchema = z.object({
  reviewToken: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export const scheduleCampaignSchema = dispatchCampaignSchema.extend({
  scheduledAt: z.string().datetime('Valid ISO-8601 datetime required'),
});

export const sendTestCampaignSchema = z.object({
  toEmail: z.string().trim().email('Valid email address required'),
});

export const previewCampaignSchema = z.object({
  subject: z.string().max(220).optional(),
  previewText: z.string().max(220).optional(),
  bodyHtml: z.string().max(150_000).optional(),
  layoutStyle: z.enum(CAMPAIGN_LAYOUT_STYLES).optional(),
  senderProfileId: z.string().uuid().nullable().optional(),
  sampleRecipient: z
    .object({
      name: z.string().max(220),
      companyName: z.string().max(220),
      email: z.string().trim().email(),
    })
    .optional(),
});

export const addUnsubscribeSchema = z.object({
  email: z.string().trim().email('Valid email address required').toLowerCase(),
  reason: z.string().max(300).optional().default('Manual suppression'),
});

export interface EmailCampaignDto {
  id: string;
  name: string;
  subject: string;
  previewText: string;
  senderProfileId: string | null;
  senderProfileName?: string | null;
  senderFromEmail?: string | null;
  templateId: string | null;
  bodyHtml: string;
  bodyText: string;
  layoutStyle: EmailLayoutStyle;
  status: CampaignStatus;
  audience: CampaignAudienceFilterDto;
  trackOpens: boolean;
  trackClicks: boolean;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  uniqueOpenCount: number;
  openCount: number;
  uniqueClickCount: number;
  clickCount: number;
  unsubscribeCount: number;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignRecipientDto {
  id: string;
  campaignId: string;
  email: string;
  name: string;
  companyName: string;
  customerId: string | null;
  contactId: string | null;
  leadId: string | null;
  status: CampaignRecipientStatus;
  providerMessageId: string | null;
  errorMessage: string | null;
  sentAt: string | null;
  firstOpenedAt: string | null;
  lastOpenedAt: string | null;
  openCount: number;
  firstClickedAt: string | null;
  lastClickedAt: string | null;
  clickCount: number;
  clickedUrls: string[];
  unsubscribedAt: string | null;
  createdAt: string;
}

export interface CampaignUnsubscribeDto {
  id: string;
  email: string;
  reason: string;
  source: string;
  campaignId: string | null;
  createdAt: string;
}

export interface CampaignAudienceRecipientPreview {
  email: string;
  name: string;
  companyName: string;
  source: 'customer' | 'contact' | 'lead' | 'manual';
}

export interface CampaignAudiencePreviewDto {
  totalMatched: number;
  suppressedCount: number;
  optedOutCount: number;
  deliverableCount: number;
  reviewToken: string;
  sample: CampaignAudienceRecipientPreview[];
}

export interface CampaignOverviewStatsDto {
  totalCampaigns: number;
  sentCampaigns: number;
  scheduledCampaigns: number;
  totalEmailsSent: number;
  avgOpenRatePct: number;
  avgClickRatePct: number;
  suppressedCount: number;
  activeSendersCount: number;
}

export const DEFAULT_CAMPAIGN_TEMPLATES: Array<{
  name: string;
  category: string;
  description: string;
  subject: string;
  previewText: string;
  bodyHtml: string;
  bodyText: string;
  layoutStyle: EmailLayoutStyle;
}> = [
  {
    name: 'Simple Product Update (Tally Style)',
    category: 'Product Updates',
    description: 'Clean minimal update with greeting, concise paragraphs, section divider, and inline link.',
    subject: 'What’s new at {{workspace_name}} this month',
    previewText: 'New features, improvements, and upcoming Office Hours.',
    layoutStyle: 'simple',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{first_name}},</p>' +
      '<p style="margin:0 0 16px;">We have shipped a focused set of improvements this month to make your workflow faster and easier for your whole team.</p>' +
      '<p style="margin:0 0 22px;">Here is a quick look at what is live today and what is coming next.</p>' +
      '<hr style="border:none;border-top:1px solid #eceef2;margin:24px 0;" />' +
      '<h2 style="margin:0 0 10px;font-size:17px;line-height:1.35;font-weight:700;color:#111827;">Key highlight</h2>' +
      '<p style="margin:0 0 16px;">Your team can now collaborate seamlessly across projects, billing, and client communications in one place. <a href="https://example.com" style="color:#4b5bd6;text-decoration:underline;">Learn more</a> about how to enable it for {{company}}.</p>' +
      '<p style="margin:0 0 8px;">As always, just reply to this email if you have any questions or feedback.</p>' +
      '<p style="margin:0;">Best regards,<br />The {{workspace_name}} team</p>',
    bodyText:
      'Hi {{first_name}},\n\nWe have shipped a focused set of improvements this month at {{workspace_name}}.\n\nReply to this email if you have any questions.\n\nUnsubscribe: {{unsubscribe_url}}',
  },
  {
    name: 'Client Newsletter',
    category: 'Newsletter',
    description: 'Editorial single-column digest ideal for monthly client updates and insights.',
    subject: '{{workspace_name}} Monthly Digest — Insights & Updates',
    previewText: 'Curated tips, client stories, and key dates.',
    layoutStyle: 'simple',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{first_name}},</p>' +
      '<p style="margin:0 0 20px;">Welcome to this month’s edition of the {{workspace_name}} digest for {{company}}.</p>' +
      '<hr style="border:none;border-top:1px solid #eceef2;margin:22px 0;" />' +
      '<h2 style="margin:0 0 8px;font-size:16.5px;font-weight:700;color:#111827;">1. Quarterly planning checklist</h2>' +
      '<p style="margin:0 0 18px;">Review active milestones, align deliverables, and ensure upcoming renewals are on track ahead of next quarter.</p>' +
      '<h2 style="margin:0 0 8px;font-size:16.5px;font-weight:700;color:#111827;">2. Need a hand?</h2>' +
      '<p style="margin:0 0 18px;">You can always reach our team directly by replying to this email or opening a request in your client portal.</p>',
    bodyText: 'Hi {{first_name}}, welcome to the {{workspace_name}} monthly digest for {{company}}.\n\nUnsubscribe: {{unsubscribe_url}}',
  },
  {
    name: 'Service Announcement & Offer',
    category: 'Promotions',
    description: 'Focused announcement with clear value proposition and single call-to-action.',
    subject: 'Introducing our new retainer package for {{company}}',
    previewText: 'Priority turnaround, predictable monthly pricing, and dedicated support.',
    layoutStyle: 'simple',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{first_name}},</p>' +
      '<p style="margin:0 0 16px;">We are opening limited spots for our priority support and delivery retainer for {{company}}.</p>' +
      '<p style="margin:0 0 20px;">Clients on this plan receive guaranteed response times, monthly strategy reviews, and streamlined invoicing.</p>' +
      '<p style="margin:22px 0 8px;"><a href="https://example.com" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Book a 15-min call</a></p>',
    bodyText:
      'Hi {{first_name}}, we are opening spots for our priority retainer for {{company}}. Reply to schedule a quick call.\n\nUnsubscribe: {{unsubscribe_url}}',
  },
  {
    name: 'Follow-Up & Check-In',
    category: 'Retention',
    description: 'Warm personal check-in email that looks and reads like a 1-on-1 message.',
    subject: 'Quick check-in from {{workspace_name}}',
    previewText: 'Checking in to see how everything is going.',
    layoutStyle: 'plain',
    bodyHtml:
      '<p style="margin:0 0 16px;">Hi {{first_name}},</p>' +
      '<p style="margin:0 0 16px;">I wanted to check in briefly and see how things are progressing at {{company}}.</p>' +
      '<p style="margin:0 0 16px;">If there is anything our team can help unblock or clarify this week, simply hit reply and let me know.</p>' +
      '<p style="margin:0;">Warm regards,<br />{{workspace_name}}</p>',
    bodyText:
      'Hi {{first_name}}, checking in from {{workspace_name}} to see how things are going at {{company}}. Reply anytime.\n\nUnsubscribe: {{unsubscribe_url}}',
  },
];

function escapeHtmlValue(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderCampaignTokens(template: string, variables: Record<string, string | number | null | undefined>, opts?: { escapeHtml?: boolean }): string {
  const escape = opts?.escapeHtml ?? false;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    const val = variables[key] ?? variables[key.toLowerCase()];
    if (val === undefined || val === null) return '';
    const str = String(val);
    return escape ? escapeHtmlValue(str) : str;
  });
}
