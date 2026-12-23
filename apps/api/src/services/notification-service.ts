import { todayIso } from './billing-helpers.js';
import { openTerm } from '@crm-studio/shared';
import type { PdfCustomerStatementRenderInput } from '@crm-studio/pdf-templates';
import {
  COUNTED_WHATSAPP_STATUSES,
  allowsPortalNotice,
  allowsPortalEmail,
  DEFAULT_NOTIFICATION_TEMPLATES,
  formatMoney,
  getSampleNotificationVariables,
  renderBrandedEmailHtml,
  renderNotificationTemplate,
  resolveEmailLogoUrl,
  WHATSAPP_EVENT_FIELDS,
  type AcceptedSubscriptionChange,
  type CustomerStatementDto,
  type EmailProviderConfigDto,
  type EmailProviderType,
  type InvoiceDto,
  type NotificationChannel,
  type NotificationDeliveryLogDto,
  type NotificationDeliveryStatus,
  type NotificationEventType,
  type NotificationPolicyDto,
  type NotificationTemplateDto,
  type NotificationUsageStatsDto,
  type SendTestNotificationInput,
  type WhatsappTemplateMapping,
  type WhatsappConnectionCheckDto,
  type WhatsappConfigDto,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { escapeHtmlText, sanitizeHtml } from '../lib/sanitize.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import { EmailTransportRegistry, type DecryptedEmailConfig, type EmailAttachment, type EmailSendResult } from './email-providers.js';
import type { EngagementStore } from './engagement-store.js';
import type { PaymentService } from './payment-service.js';
import type { PdfService } from './pdf-service.js';
import type { PmStore } from './pm-store.js';
import {
  PRIVATE_AUTH_EMAIL_EVENTS,
  type NotificationStore,
  type StoredEmailConfig,
  type StoredWhatsappConfig,
  type UpdateDeliveryLogInput,
} from './notification-store.js';
import {
  MetaWhatsAppProvider,
  normalizeWhatsAppPhone,
  WhatsAppSendError,
  type DecryptedWhatsappConfig,
  type WhatsAppProviderAdapter,
  type WhatsAppSendResult,
} from './whatsapp-provider.js';
import { buildWhatsAppTemplate, validateWhatsAppMapping, WhatsAppTemplateError, type WhatsAppMergeValues } from './whatsapp-template.js';

export class NotificationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface NotificationQueueDispatcher {
  enqueue(channel: NotificationChannel, jobName: string, data: Record<string, unknown>): Promise<void>;
}

function maskSecret(plaintext: string | null): string {
  if (!plaintext) return '';
  if (plaintext.length <= 6) return '••••••';
  return `${plaintext.slice(0, 4)}••••${plaintext.slice(-4)}`;
}

export interface DispatchEventInput {
  workspaceId: string;
  eventType: NotificationEventType;
  channels: NotificationChannel[];
  customerId?: string | null;
  contactId?: string | null;
  recipientEmail?: string;
  ccEmails?: string[];
  bccEmails?: string[];
  recipientPhone?: string;
  documentType?: 'invoice' | 'estimate' | 'proposal' | 'credit_note' | 'contract' | 'payment_receipt' | 'ticket' | 'statement' | null;
  documentId?: string | null;
  publicUrl?: string | null;
  variables: Record<string, string | number | null | undefined>;
  subjectOverride?: string;
  customMessage?: string;
  attachPdf?: boolean;
  attachment?: EmailAttachment | null;
  attachmentError?: string;
  pdfLinkUrl?: string | null;
  fromNameOverride?: string;
  replyToOverride?: string;
  inReplyTo?: string;
  htmlVariableOverrides?: Record<string, string>;
  bypassThrottle?: boolean;
  inline?: boolean;
  whatsappTest?: boolean;
  whatsappTestTemplate?: SendTestNotificationInput['whatsappTemplate'];
  whatsappTestMapping?: WhatsappTemplateMapping;
}

const AUTOMATED_REMINDER_EVENTS = new Set<NotificationEventType>(['reminder.due', 'invoice.upcoming', 'invoice.overdue', 'contract.renewal_alert']);
const DOCUMENT_SEND_EVENTS = new Set<NotificationEventType>(['invoice.sent', 'estimate.sent', 'proposal.sent', 'credit_note.sent', 'contract.sent']);
const COUNTED_SEND_STATUSES: NotificationDeliveryStatus[] = ['queued', 'sent', 'delivered', 'read'];
const WHATSAPP_LINK_EXAMPLES: Partial<Record<NotificationEventType, string>> = {
  'invoice.sent': '/p/invoice/crm-studio-preview',
  'invoice.upcoming': '/p/invoice/crm-studio-preview',
  'invoice.overdue': '/p/invoice/crm-studio-preview',
  'estimate.sent': '/p/estimate/crm-studio-preview',
  'proposal.sent': '/p/proposal/crm-studio-preview',
  'credit_note.sent': '/p/credit-note/crm-studio-preview',
  'contract.sent': '/p/contract/crm-studio-preview',
  'payment.receipt': '/api/v1/public/invoice/crm-studio-preview/payments/00000000-0000-4000-8000-000000000000/receipt/pdf',
  'ticket.created': '/portal',
  'insurance.document': '/portal',
};

function whatsappSamplePdfPath(eventType: NotificationEventType) {
  const pathname = WHATSAPP_LINK_EXAMPLES[eventType];
  if (!pathname) return undefined;
  if (eventType === 'payment.receipt') return pathname;
  if (pathname.startsWith('/p/')) return `/api/v1/public/${pathname.slice(3)}/pdf`;
  return undefined;
}

function validateWhatsappEventFields(eventType: NotificationEventType, mapping: WhatsappTemplateMapping) {
  const allowed = WHATSAPP_EVENT_FIELDS[eventType];
  if (
    allowed &&
    [...Object.values(mapping.fields), ...Object.values(mapping.buttons ?? {}).map(button => button.source)].some(field => !allowed.includes(field))
  ) {
    throw new WhatsAppTemplateError('Choose fields that are available for this CRM event.');
  }
}

function isWithinQuietHours(policy: NotificationPolicyDto, now = new Date()): boolean {
  if (!policy.quietHoursEnabled) return false;
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: policy.quietHoursTimezone || 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = fmt.format(now).split(':');
    const currentMin = parseInt(parts[0] ?? '0', 10) * 60 + parseInt(parts[1] ?? '0', 10);
    const [sh, sm] = policy.quietHoursStart.split(':').map(Number);
    const [eh, em] = policy.quietHoursEnd.split(':').map(Number);
    const startMin = (sh ?? 21) * 60 + (sm ?? 0);
    const endMin = (eh ?? 8) * 60 + (em ?? 0);
    if (startMin === endMin) return false;
    if (startMin < endMin) return currentMin >= startMin && currentMin < endMin;
    return currentMin >= startMin || currentMin < endMin;
  } catch {
    return false;
  }
}

export class NotificationService {
  constructor(
    private readonly store: NotificationStore,
    private readonly env: Env,
    private readonly emailTransports: EmailTransportRegistry,
    private readonly whatsappProvider: WhatsAppProviderAdapter = new MetaWhatsAppProvider(),
    private readonly deps: {
      crmStore?: CrmStore;
      pmStore?: PmStore;
      billingStore?: BillingStore;
      paymentService?: PaymentService;
      engagementStore?: EngagementStore;
      pdfService?: PdfService;
      queueDispatcher?: NotificationQueueDispatcher;
    } = {},
  ) {}

  private decryptSafe(enc: string | null): string {
    if (!enc) return '';
    try {
      return decryptSecret(enc, this.env.ENCRYPTION_KEY);
    } catch {
      return '';
    }
  }

  private toEmailDto(row: StoredEmailConfig | null): EmailProviderConfigDto {
    if (!row) {
      return {
        id: '',
        provider: 'smtp',
        enabled: false,
        fromName: this.env.APP_NAME,
        fromEmail: '',
        replyTo: '',
        smtpHost: '',
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: '',
        hasSmtpPass: false,
        smtpPassMasked: '',
        hasApiKey: false,
        apiKeyMasked: '',
        sesRegion: 'us-east-1',
        sesAccessKeyId: '',
        hasSesSecretAccessKey: false,
        sesSecretMasked: '',
        updatedAt: new Date(0).toISOString(),
      };
    }
    const smtpPass = this.decryptSafe(row.smtpPassEnc);
    const apiKey = this.decryptSafe(row.apiKeyEnc);
    const sesSecret = this.decryptSafe(row.sesSecretAccessKeyEnc);
    return {
      id: row.id,
      provider: row.provider,
      enabled: row.enabled,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      replyTo: row.replyTo,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpSecure: row.smtpSecure,
      smtpUser: row.smtpUser,
      hasSmtpPass: Boolean(row.smtpPassEnc),
      smtpPassMasked: maskSecret(smtpPass),
      hasApiKey: Boolean(row.apiKeyEnc),
      apiKeyMasked: maskSecret(apiKey),
      sesRegion: row.sesRegion,
      sesAccessKeyId: row.sesAccessKeyId,
      hasSesSecretAccessKey: Boolean(row.sesSecretAccessKeyEnc),
      sesSecretMasked: maskSecret(sesSecret),
      updatedAt: row.updatedAt,
    };
  }

  private toWhatsappDto(row: StoredWhatsappConfig | null): WhatsappConfigDto {
    const webhookUrl = `${this.env.APP_URL.replace(/\/$/, '')}/api/v1/webhooks/whatsapp`;
    if (!row) {
      return {
        id: '',
        enabled: false,
        phoneNumberId: '',
        wabaId: '',
        apiVersion: 'v21.0',
        defaultLanguage: 'en_US',
        sendPdfDocuments: false,
        hasAccessToken: false,
        accessTokenMasked: '',
        hasWebhookVerifyToken: false,
        webhookVerifyTokenMasked: '',
        hasAppSecret: false,
        appSecretMasked: '',
        webhookUrl,
        updatedAt: new Date(0).toISOString(),
      };
    }
    const accessToken = this.decryptSafe(row.accessTokenEnc);
    const verifyToken = this.decryptSafe(row.webhookVerifyTokenEnc);
    const appSecret = this.decryptSafe(row.appSecretEnc);
    return {
      id: row.id,
      enabled: row.enabled,
      phoneNumberId: row.phoneNumberId,
      wabaId: row.wabaId,
      apiVersion: row.apiVersion,
      defaultLanguage: row.defaultLanguage,
      sendPdfDocuments: row.sendPdfDocuments,
      hasAccessToken: Boolean(row.accessTokenEnc),
      accessTokenMasked: maskSecret(accessToken),
      hasWebhookVerifyToken: Boolean(row.webhookVerifyTokenEnc),
      webhookVerifyTokenMasked: maskSecret(verifyToken),
      hasAppSecret: Boolean(row.appSecretEnc),
      appSecretMasked: maskSecret(appSecret),
      webhookUrl,
      updatedAt: row.updatedAt,
    };
  }

  async getEmailConfig(workspaceId: string): Promise<EmailProviderConfigDto> {
    return this.toEmailDto(await this.store.getEmailConfig(workspaceId));
  }

  async saveEmailConfig(
    workspaceId: string,
    input: {
      provider: EmailProviderType;
      enabled: boolean;
      fromName: string;
      fromEmail: string;
      replyTo?: string;
      smtpHost?: string;
      smtpPort?: number;
      smtpSecure?: boolean;
      smtpUser?: string;
      smtpPass?: string;
      apiKey?: string;
      sesRegion?: string;
      sesAccessKeyId?: string;
      sesSecretAccessKey?: string;
    },
  ): Promise<EmailProviderConfigDto> {
    const existing = await this.store.getEmailConfig(workspaceId);
    const sameSmtpTarget =
      existing?.provider === 'smtp' &&
      input.provider === 'smtp' &&
      existing.smtpHost === (input.smtpHost ?? '') &&
      existing.smtpPort === (input.smtpPort ?? 587) &&
      existing.smtpUser === (input.smtpUser ?? '') &&
      existing.smtpSecure === (input.smtpSecure ?? false);
    const saved = await this.store.upsertEmailConfig(workspaceId, {
      provider: input.provider,
      enabled: input.enabled,
      authMailApproved: true,
      fromName: input.fromName,
      fromEmail: input.fromEmail,
      replyTo: input.replyTo ?? '',
      smtpHost: input.smtpHost ?? '',
      smtpPort: input.smtpPort ?? 587,
      smtpSecure: input.smtpSecure ?? false,
      smtpUser: input.smtpUser ?? '',
      smtpPassEnc: input.smtpPass ? encryptSecret(input.smtpPass, this.env.ENCRYPTION_KEY) : sameSmtpTarget ? existing.smtpPassEnc : null,
      apiKeyEnc: input.apiKey ? encryptSecret(input.apiKey, this.env.ENCRYPTION_KEY) : (existing?.apiKeyEnc ?? null),
      sesRegion: input.sesRegion ?? 'us-east-1',
      sesAccessKeyId: input.sesAccessKeyId ?? '',
      sesSecretAccessKeyEnc: input.sesSecretAccessKey
        ? encryptSecret(input.sesSecretAccessKey, this.env.ENCRYPTION_KEY)
        : (existing?.sesSecretAccessKeyEnc ?? null),
    });
    return this.toEmailDto(saved);
  }

  async getWhatsappConfig(workspaceId: string): Promise<WhatsappConfigDto> {
    return this.toWhatsappDto(await this.store.getWhatsappConfig(workspaceId));
  }

  async checkWhatsappConnection(workspaceId: string): Promise<WhatsappConnectionCheckDto> {
    const config = await this.getDecryptedWhatsappConfig(workspaceId);
    if (!config) throw new NotificationError(400, 'WHATSAPP_CONFIG_MISSING', 'Save your WhatsApp connection settings first.');
    return this.whatsappProvider.checkConnection(config);
  }

  async saveWhatsappConfig(
    workspaceId: string,
    input: {
      enabled: boolean;
      phoneNumberId: string;
      wabaId: string;
      apiVersion?: string;
      accessToken?: string;
      webhookVerifyToken?: string;
      appSecret?: string;
      defaultLanguage?: string;
      sendPdfDocuments?: boolean;
    },
  ): Promise<WhatsappConfigDto> {
    const existing = await this.store.getWhatsappConfig(workspaceId);
    if (input.enabled && (!input.phoneNumberId || !(input.accessToken || this.decryptSafe(existing?.accessTokenEnc ?? null)))) {
      throw new NotificationError(400, 'WHATSAPP_CONFIG_INCOMPLETE', 'Add a Phone Number ID and access token before enabling WhatsApp.');
    }
    const saved = await this.store.upsertWhatsappConfig(workspaceId, {
      enabled: input.enabled,
      phoneNumberId: input.phoneNumberId,
      wabaId: input.wabaId,
      apiVersion: input.apiVersion ?? 'v21.0',
      defaultLanguage: input.defaultLanguage ?? 'en_US',
      sendPdfDocuments: input.sendPdfDocuments ?? existing?.sendPdfDocuments ?? false,
      accessTokenEnc: input.accessToken ? encryptSecret(input.accessToken, this.env.ENCRYPTION_KEY) : (existing?.accessTokenEnc ?? null),
      webhookVerifyTokenEnc: input.webhookVerifyToken
        ? encryptSecret(input.webhookVerifyToken, this.env.ENCRYPTION_KEY)
        : (existing?.webhookVerifyTokenEnc ?? null),
      appSecretEnc: input.appSecret ? encryptSecret(input.appSecret, this.env.ENCRYPTION_KEY) : (existing?.appSecretEnc ?? null),
    });
    return this.toWhatsappDto(saved);
  }

  async listTemplates(workspaceId: string): Promise<NotificationTemplateDto[]> {
    return this.store.listTemplates(workspaceId);
  }

  async listWhatsappCatalog(workspaceId: string, after?: string) {
    const config = await this.getDecryptedWhatsappConfig(workspaceId);
    if (!config) throw new NotificationError(400, 'WHATSAPP_CONFIG_MISSING', 'Save your WhatsApp connection settings first.');
    return this.whatsappProvider.listTemplates(config, { after });
  }

  private async getMappedWhatsappTemplate(config: DecryptedWhatsappConfig, mapping: WhatsappTemplateMapping) {
    let after: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.whatsappProvider.listTemplates(config, { name: mapping.name, after });
      const template = page.templates.find(row => row.id === mapping.templateId && row.name === mapping.name && row.language === mapping.language);
      if (template) return template;
      after = page.next ?? undefined;
      if (after && seen.has(after)) break;
      if (after) seen.add(after);
    } while (after && seen.size < 10);
    throw new WhatsAppTemplateError('The selected template and language are unavailable on the connected Meta account.');
  }

  async provisionWhatsappDocumentTemplates(workspaceId: string, expectedWabaId: string) {
    const config = await this.getDecryptedWhatsappConfig(workspaceId);
    if (!config || config.wabaId !== expectedWabaId || !this.whatsappProvider.createTemplate) {
      throw new WhatsAppTemplateError('Save and confirm the intended WhatsApp Business Account before submitting templates.');
    }
    const origin = new URL(this.env.APP_URL);
    if (origin.protocol !== 'https:' || origin.username || origin.password) {
      throw new WhatsAppTemplateError('A public HTTPS CRM Studio URL is required for template buttons.');
    }
    const templates = [
      { type: 'proposal', name: 'crm_proposal_sent', button: 'View Proposal' },
      { type: 'contract', name: 'crm_contract_sent', button: 'View Contract' },
      { type: 'estimate', name: 'crm_estimate_sent', button: 'View Estimate' },
    ];
    const results = [];
    for (const template of templates) {
      try {
        const { templates: catalog } = await this.whatsappProvider.listTemplates(config, { name: template.name });
        const existing = catalog.find(row => row.name === template.name && row.language === 'en_US');
        if (existing) {
          results.push({ name: template.name, status: existing.status, existing: true });
          continue;
        }
        const prefix = `${origin.origin}/p/${template.type}/`;
        const result = await this.whatsappProvider.createTemplate(config, {
          name: template.name,
          language: 'en_US',
          category: 'UTILITY',
          components: [
            {
              type: 'BODY',
              text: `Hi {{1}}, ${template.type} {{2}} from {{3}} is ready for your review.`,
              example: { body_text: [['Sample Customer', 'TEST-0001', 'Sample Business']] },
            },
            { type: 'BUTTONS', buttons: [{ type: 'URL', text: template.button, url: `${prefix}{{1}}`, example: ['crm-studio-preview'] }] },
          ],
        });
        results.push({ name: template.name, status: result.status, existing: false });
      } catch (error) {
        results.push({
          name: template.name,
          status: 'FAILED',
          error: error instanceof WhatsAppTemplateError ? error.message : 'Could not submit this template.',
        });
      }
    }
    return results;
  }

  async previewWhatsappMapping(workspaceId: string, eventType: NotificationEventType, mapping: WhatsappTemplateMapping, requireApproved = false) {
    const config = await this.getDecryptedWhatsappConfig(workspaceId);
    if (!config) throw new NotificationError(400, 'WHATSAPP_CONFIG_MISSING', 'Save your WhatsApp connection settings first.');
    validateWhatsappEventFields(eventType, mapping);
    const template = await this.getMappedWhatsappTemplate(config, mapping);
    const variables = await this.getWhatsappMappingSamples(workspaceId, eventType);
    return buildWhatsAppTemplate(template, mapping, variables, !mapping.buttons, requireApproved).preview;
  }

  private async getWhatsappMappingSamples(workspaceId: string, eventType: NotificationEventType): Promise<WhatsAppMergeValues> {
    const pathname = WHATSAPP_LINK_EXAMPLES[eventType];
    const pdfPath = whatsappSamplePdfPath(eventType);
    return {
      ...getSampleNotificationVariables(await this.getWorkspaceName(workspaceId)),
      contact_name: 'CRM Studio test recipient',
      customer_name: 'CRM Studio sample customer',
      document_number: 'TEST-0001',
      amount_formatted: '₦0.00',
      balance_due_formatted: '₦0.00',
      ...(pathname ? { public_url: new URL(pathname, this.env.APP_URL).href } : {}),
      ...(pdfPath ? { pdf_url: new URL(pdfPath, this.env.APP_URL).href } : {}),
    };
  }

  async upsertTemplate(workspaceId: string, data: Omit<NotificationTemplateDto, 'id' | 'updatedAt'>): Promise<NotificationTemplateDto> {
    let mapping = data.whatsappMapping;
    if (data.channel === 'whatsapp') {
      const existing = await this.store.getTemplate(workspaceId, data.eventType, data.channel);
      if (mapping === undefined) mapping = existing?.whatsappMapping ?? null;
      if (data.isActive && existing?.whatsappMapping && !mapping) {
        throw new WhatsAppTemplateError('Pause this notification before removing its Meta template mapping.');
      }
      if (data.isActive && data.eventType === 'ticket.created' && !mapping) {
        throw new WhatsAppTemplateError('Choose an approved Meta template before activating WhatsApp ticket acknowledgments.');
      }
      if (mapping && (data.whatsappMapping !== undefined || data.isActive)) {
        const config = await this.getDecryptedWhatsappConfig(workspaceId);
        if (!config) throw new NotificationError(400, 'WHATSAPP_CONFIG_MISSING', 'Save your WhatsApp connection settings first.');
        const template = await this.getMappedWhatsappTemplate(config, mapping);
        validateWhatsappEventFields(data.eventType, mapping);
        validateWhatsAppMapping(template, mapping, data.isActive);
        const pathname = WHATSAPP_LINK_EXAMPLES[data.eventType];
        if (data.isActive && pathname) {
          const sample = await this.getWhatsappMappingSamples(workspaceId, data.eventType);
          buildWhatsAppTemplate(template, mapping, { ...sample, public_url: new URL(pathname, this.env.APP_URL).href });
        }
      }
    } else {
      mapping = null;
    }
    return this.store.upsertTemplate(workspaceId, {
      ...data,
      whatsappMapping: mapping,
      ...(mapping ? { whatsappTemplateName: mapping.name, whatsappLanguage: mapping.language } : {}),
      bodyHtml: data.bodyHtml ? sanitizeHtml(data.bodyHtml) : data.bodyHtml,
    });
  }

  async resetTemplate(workspaceId: string, eventType: NotificationEventType, channel: NotificationChannel): Promise<NotificationTemplateDto | null> {
    const seed = DEFAULT_NOTIFICATION_TEMPLATES.find(t => t.eventType === eventType && t.channel === channel);
    if (!seed) return null;
    return this.store.upsertTemplate(workspaceId, {
      ...seed,
      isActive: seed.isActive ?? true,
      whatsappMapping: null,
    });
  }

  async resetAllTemplates(workspaceId: string): Promise<NotificationTemplateDto[]> {
    const out: NotificationTemplateDto[] = [];
    for (const seed of DEFAULT_NOTIFICATION_TEMPLATES) {
      out.push(await this.store.upsertTemplate(workspaceId, { ...seed, isActive: seed.isActive ?? true, whatsappMapping: null }));
    }
    return out;
  }

  private async getWorkspaceBranding(workspaceId: string): Promise<{
    workspaceName: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
  }> {
    const [boot, branding] = await Promise.all([
      this.deps.pmStore ? this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null) : Promise.resolve(null),
      this.deps.billingStore ? this.deps.billingStore.getBillingBranding(workspaceId).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      workspaceName: boot?.workspace.name || this.env.APP_NAME,
      brandColor: branding?.brandColor || boot?.workspace.brandColor || '#4b5bd6',
      logoUrl: resolveEmailLogoUrl(branding?.logoUrl, this.env.APP_URL),
      companyAddress: branding?.companyAddress || '',
    };
  }

  private getEmailBadgeMeta(eventType: NotificationEventType): { badgeText: string; badgeTone: 'accent' | 'green' | 'amber' | 'red' } {
    switch (eventType) {
      case 'invoice.sent':
        return { badgeText: 'Invoice', badgeTone: 'accent' };
      case 'invoice.overdue':
        return { badgeText: 'Payment Reminder', badgeTone: 'amber' };
      case 'estimate.sent':
        return { badgeText: 'Estimate', badgeTone: 'accent' };
      case 'proposal.sent':
        return { badgeText: 'Proposal', badgeTone: 'accent' };
      case 'credit_note.sent':
        return { badgeText: 'Credit Note', badgeTone: 'green' };
      case 'contract.sent':
        return { badgeText: 'Contract & Signature', badgeTone: 'accent' };
      case 'payment.receipt':
        return { badgeText: 'Payment Confirmed', badgeTone: 'green' };
      case 'ticket.created':
      case 'ticket.replied':
        return { badgeText: 'Support Helpdesk', badgeTone: 'accent' };
      case 'ticket.sla_warning':
        return { badgeText: 'SLA Warning', badgeTone: 'amber' };
      case 'ticket.sla_breached':
        return { badgeText: 'SLA Escalation', badgeTone: 'red' };
      case 'expense.approved':
        return { badgeText: 'Expense Update', badgeTone: 'green' };
      case 'portal.magic_link':
      case 'auth.password_reset':
      case 'auth.staff_invite':
        return { badgeText: 'Account Security', badgeTone: 'accent' };
      default:
        return { badgeText: 'Notification', badgeTone: 'accent' };
    }
  }

  private async wrapBrandedEmail(
    workspaceId: string,
    opts: { eventType: NotificationEventType; subject: string; bodyHtml: string; preheader?: string },
  ): Promise<string> {
    const trimmed = opts.bodyHtml.trim();
    if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
      return trimmed;
    }
    const branding = await this.getWorkspaceBranding(workspaceId);
    const badge = this.getEmailBadgeMeta(opts.eventType);
    return renderBrandedEmailHtml({
      workspaceName: branding.workspaceName,
      brandColor: branding.brandColor,
      logoUrl: branding.logoUrl,
      companyAddress: branding.companyAddress,
      preheader: opts.preheader || opts.subject,
      badgeText: badge.badgeText,
      badgeTone: badge.badgeTone,
      headline: opts.subject,
      showHeadline: false,
      layoutStyle: 'simple',
      bodyHtml: trimmed,
      footerNote: `Sent automatically by ${branding.workspaceName}.`,
    });
  }

  // Only a sign-in link leaves the service. The outbox owns retries and
  // revalidates the exact release immediately before the provider call.
  async insuranceMessage(workspaceId: string, channel: 'email' | 'whatsapp', recipient: string, name: string, title: string, documentId: string) {
    const eventType = 'insurance.document' as const;
    const portal = new URL('/portal', this.env.APP_URL).href;
    if (channel === 'email') {
      const message = 'Hello ' + name + ', your ' + title + ' is available in the Insurance section of your client portal. Sign in at ' + portal;
      return {
        message,
        send: (authorize: () => Promise<boolean>) =>
          this.sendTransactionalEmail(workspaceId, {
            eventType,
            to: recipient,
            documentId,
            subject: 'New document in your client portal',
            text: message,
            html: '<p>' + escapeHtmlText(message) + '</p>',
            enforcePolicy: true,
            authorizeTransientSend: authorize,
          }),
      };
    }
    const cfg = await this.getDecryptedWhatsappConfig(workspaceId);
    const template = await this.store.getTemplate(workspaceId, eventType, 'whatsapp');
    const mapping = template?.whatsappMapping;
    if (!cfg?.enabled || !template?.isActive || !mapping) throw new WhatsAppTemplateError('Configure a private document template.');
    validateWhatsappEventFields(eventType, mapping);
    const { components, preview } = buildWhatsAppTemplate(await this.getMappedWhatsappTemplate(cfg, mapping), mapping, {
      workspace_name: await this.getWorkspaceName(workspaceId),
      contact_name: name,
      document_title: title,
      public_url: portal,
    });
    const message = [preview.header, preview.body, preview.footer, ...preview.buttons.map(b => b.label + ' ' + (b.url ?? ''))].filter(Boolean).join('\n');
    return {
      message,
      send: async (authorize: () => Promise<boolean>) => {
        const { dto } = await this.store.withWhatsappSendLock(workspaceId, async store => {
          const policy = await store.getNotificationPolicy(workspaceId);
          const guard = await this.evaluatePolicyGuard(
            workspaceId,
            'whatsapp',
            recipient,
            { workspaceId, eventType, channels: ['whatsapp'], documentId, variables: {} },
            policy,
            { store, units: 1 },
          );
          return store.createDeliveryLog({
            workspaceId,
            eventType,
            channel: 'whatsapp',
            documentId,
            recipient,
            subject: 'Private portal message',
            bodyPreview: '',
            provider: 'meta_whatsapp',
            maxAttempts: 1,
            status: guard.blocked ? guard.status : 'sending',
            metadataJson: { whatsappUnits: 1 },
          });
        });
        if (dto.status !== 'sending') return dto;
        let patch: UpdateDeliveryLogInput;
        if (!(await authorize())) patch = { status: 'skipped' };
        else
          try {
            const result = await this.whatsappProvider.send(cfg, {
              toPhone: recipient,
              templateName: mapping.name,
              languageCode: mapping.language,
              templateComponents: components,
              bodyParams: [],
              fallbackText: message,
            });
            patch = { status: result.status ?? 'sent', providerMessageId: result.messageId, sentAt: new Date(), attempts: 1 };
          } catch (error) {
            patch = { status: error instanceof WhatsAppSendError ? error.status : 'uncertain', attempts: 1 };
          }
        return (await this.store.updateDeliveryLog(workspaceId, dto.id, patch))?.dto ?? dto;
      },
    };
  }

  /**
   * Sends a transactional system email (e.g., password reset, staff invite, portal magic link)
   * using the workspace's configured email provider and records a full delivery audit entry.
   */
  async sendTransactionalEmail(
    workspaceId: string,
    input: {
      eventType: NotificationEventType;
      to: string;
      subject: string;
      html: string;
      text: string;
      publicUrl?: string | null;
      customerId?: string | null;
      contactId?: string | null;
      enforcePolicy?: boolean;
      autoReply?: boolean;
      deliveryId?: string;
      documentId?: string | null;
      documentType?: string | null;
      inReplyTo?: string;
      replyToOverride?: string;
      inline?: boolean;
      // A scheduled link is short-lived and must never enter the queue or the retry log.
      authorizeTransientSend?: () => Promise<boolean>;
    },
  ): Promise<NotificationDeliveryLogDto> {
    const emailCfg = await this.getDecryptedEmailConfig(workspaceId);
    const providerName = emailCfg?.provider ?? 'smtp';
    const guard = input.enforcePolicy
      ? await this.evaluatePolicyGuard(
          workspaceId,
          'email',
          input.to.trim(),
          {
            workspaceId,
            eventType: input.eventType,
            channels: ['email'],
            variables: {},
            documentId: input.eventType === 'insurance.document' ? input.documentId : undefined,
          },
          await this.store.getNotificationPolicy(workspaceId),
        )
      : { blocked: false as const };
    const safeInnerHtml = sanitizeHtml(input.html);
    const wrappedHtml = await this.wrapBrandedEmail(workspaceId, {
      eventType: input.eventType,
      subject: input.subject,
      bodyHtml: safeInnerHtml,
      preheader: input.text.slice(0, 140),
    });
    const privateAuthEmail = PRIVATE_AUTH_EMAIL_EVENTS.has(input.eventType);
    const transient = input.authorizeTransientSend;
    const payload = {
      autoReply: input.autoReply,
      inReplyTo: input.inReplyTo,
      replyToOverride: input.replyToOverride,
      to: input.to.trim(),
      subject: input.subject,
      html: wrappedHtml,
      text: input.text,
    };
    const created = await this.store.createDeliveryLog({
      workspaceId,
      customerId: input.customerId ?? null,
      contactId: input.contactId ?? null,
      channel: 'email',
      provider: providerName,
      eventType: input.eventType,
      deliveryId: input.deliveryId,
      documentType: input.documentType ?? null,
      documentId: input.documentId ?? null,
      recipient: input.to.trim(),
      subject: input.subject,
      bodyPreview: transient || privateAuthEmail ? '' : input.text.slice(0, 260),
      status: guard.blocked ? guard.status : 'queued',
      attachmentName: null,
      publicUrl: transient || privateAuthEmail ? null : (input.publicUrl ?? null),
      maxAttempts: transient ? 1 : undefined,
      payloadJson: transient ? {} : privateAuthEmail ? { emailPayloadEnc: encryptSecret(JSON.stringify(payload), this.env.ENCRYPTION_KEY) } : payload,
      metadataJson: { eventType: input.eventType, transactional: true },
    });

    if (guard.blocked) {
      return (await this.store.updateDeliveryLog(workspaceId, created.dto.id, { status: guard.status, errorMessage: guard.reason }))?.dto ?? created.dto;
    }
    if (this.deps.queueDispatcher && !input.inline && !transient) {
      try {
        await this.deps.queueDispatcher.enqueue('email', 'email:send', {
          workspaceId,
          logId: created.dto.id,
        });
        return created.dto;
      } catch {
        // Fallback to inline delivery when Redis queue is temporarily unavailable
      }
    }

    return this.executeEmailDelivery(workspaceId, created.dto.id, emailCfg, false, transient ? { payload, authorize: transient } : undefined);
  }

  async previewTemplate(
    workspaceId: string,
    input: {
      eventType: NotificationEventType;
      channel: NotificationChannel;
      subject?: string;
      bodyHtml?: string;
      bodyText?: string;
      variables?: Record<string, string>;
    },
  ) {
    const branding = await this.getWorkspaceBranding(workspaceId);
    const sample = { ...getSampleNotificationVariables(branding.workspaceName), ...(input.variables ?? {}) };
    const existing = await this.store.getTemplate(workspaceId, input.eventType, input.channel);
    const subjTpl = input.subject || existing?.subject || '';
    const htmlTpl = input.bodyHtml || existing?.bodyHtml || '';
    const textTpl = input.bodyText || existing?.bodyText || '';
    const renderedSubject = renderNotificationTemplate(subjTpl, sample);
    const renderedInnerHtml = sanitizeHtml(renderNotificationTemplate(htmlTpl, sample));
    const renderedText = renderNotificationTemplate(textTpl, sample);
    const bodyHtml =
      input.channel === 'email'
        ? await this.wrapBrandedEmail(workspaceId, {
            eventType: input.eventType,
            subject: renderedSubject || branding.workspaceName,
            bodyHtml: renderedInnerHtml,
            preheader: renderedText.slice(0, 140),
          })
        : renderedInnerHtml;
    return {
      subject: renderedSubject,
      bodyHtml,
      bodyText: renderedText,
      variables: sample,
    };
  }

  async listDeliveryLogs(
    workspaceId: string,
    filter?: { customerId?: string; channel?: NotificationChannel; status?: NotificationDeliveryStatus; limit?: number },
  ): Promise<NotificationDeliveryLogDto[]> {
    return this.store.listDeliveryLogs(workspaceId, filter);
  }

  async getNotificationPolicy(workspaceId: string): Promise<NotificationPolicyDto> {
    return this.store.getNotificationPolicy(workspaceId);
  }

  async saveNotificationPolicy(workspaceId: string, patch: Partial<NotificationPolicyDto>): Promise<NotificationPolicyDto> {
    return this.store.saveNotificationPolicy(workspaceId, patch);
  }

  async getUsageStats(workspaceId: string): Promise<NotificationUsageStatsDto> {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [policy, emailSentLastHour, emailSentToday, whatsappSentToday, whatsappSentThisMonth, throttledLast24h, throttledThisMonth] = await Promise.all([
      this.store.getNotificationPolicy(workspaceId),
      this.store.countDeliveryLogs(workspaceId, { channel: 'email', statuses: COUNTED_SEND_STATUSES, since: oneHourAgo }),
      this.store.countDeliveryLogs(workspaceId, { channel: 'email', statuses: COUNTED_SEND_STATUSES, since: startOfDay }),
      this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_WHATSAPP_STATUSES, since: startOfDay }),
      this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_WHATSAPP_STATUSES, since: startOfMonth }),
      this.store.countDeliveryLogs(workspaceId, { statuses: ['throttled', 'skipped'], since: last24h }),
      this.store.countDeliveryLogs(workspaceId, { statuses: ['throttled', 'skipped'], since: startOfMonth }),
    ]);
    return {
      emailSentLastHour,
      emailSentToday,
      whatsappSentToday,
      whatsappSentThisMonth,
      whatsappDailyResetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
      whatsappMonthlyResetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
      throttledLast24h,
      throttledThisMonth,
      policy,
    };
  }

  private async evaluatePolicyGuard(
    workspaceId: string,
    channel: NotificationChannel,
    recipient: string,
    input: DispatchEventInput,
    policy: NotificationPolicyDto,
    reservation?: { store: NotificationStore; units: number },
  ): Promise<{ blocked: false } | { blocked: true; status: 'throttled' | 'skipped'; reason: string }> {
    if (!reservation && (input.bypassThrottle || PRIVATE_AUTH_EMAIL_EVENTS.has(input.eventType))) {
      return { blocked: false };
    }

    if (channel === 'email' && !policy.emailEnabled) {
      return { blocked: true, status: 'skipped', reason: 'Email channel is paused by workspace Notification Limits policy.' };
    }
    if (channel === 'whatsapp' && !policy.whatsappEnabled) {
      return { blocked: true, status: 'skipped', reason: 'WhatsApp channel is paused by workspace Notification Limits policy.' };
    }
    if (AUTOMATED_REMINDER_EVENTS.has(input.eventType) && isWithinQuietHours(policy)) {
      return {
        blocked: true,
        status: 'skipped',
        reason: `Skipped automated reminder during configured Quiet Hours (${policy.quietHoursStart}–${policy.quietHoursEnd} ${policy.quietHoursTimezone}).`,
      };
    }

    const now = new Date();
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    if (channel === 'whatsapp') {
      if (!policy.whatsappAllowedEventTypes.includes(input.eventType)) {
        return {
          blocked: true,
          status: 'skipped',
          reason: `Event "${input.eventType}" is restricted from WhatsApp to control WhatsApp API costs.`,
        };
      }
      if (policy.whatsappMaxPerWorkspacePerMonth === 0 || policy.whatsappMaxPerWorkspacePerDay === 0 || policy.whatsappMaxPerRecipientPerDay === 0) {
        return { blocked: true, status: 'throttled', reason: 'WhatsApp quota is set to 0 in Notification Limits policy.' };
      }
      const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const store = reservation?.store ?? this.store;
      const units = reservation?.units ?? 1;
      const statuses = reservation ? COUNTED_WHATSAPP_STATUSES.filter(status => status !== 'queued') : COUNTED_WHATSAPP_STATUSES;
      const [wsMonth, wsDay, recDay, recWeek] = await Promise.all([
        store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses, since: startOfMonth }),
        store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses, since: startOfDay }),
        store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', recipient, statuses, since: startOfDay }),
        store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', recipient, statuses, since: sevenDaysAgo }),
      ]);
      if (wsMonth + units > policy.whatsappMaxPerWorkspacePerMonth) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Monthly WhatsApp send limit reached (${wsMonth}/${policy.whatsappMaxPerWorkspacePerMonth}). Resets at 00:00 UTC on the first day of the month.`,
        };
      }
      if (wsDay + units > policy.whatsappMaxPerWorkspacePerDay) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Daily WhatsApp send limit reached (${wsDay}/${policy.whatsappMaxPerWorkspacePerDay}). Resets at 00:00 UTC.`,
        };
      }
      if (recDay + units > policy.whatsappMaxPerRecipientPerDay) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Recipient daily WhatsApp limit reached (${recDay}/${policy.whatsappMaxPerRecipientPerDay}) to prevent spam.`,
        };
      }
      if (recWeek + units > policy.whatsappMaxPerRecipientPerWeek) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Recipient weekly WhatsApp limit reached (${recWeek}/${policy.whatsappMaxPerRecipientPerWeek}) to prevent spam.`,
        };
      }
      if (policy.whatsappCooldownMinutesSameEvent > 0) {
        const cooldownSince = new Date(now.getTime() - policy.whatsappCooldownMinutesSameEvent * 60_000);
        const recentSame = await store.countDeliveryLogs(workspaceId, {
          channel: 'whatsapp',
          recipient,
          eventType: input.eventType,
          ...(input.documentId ? { documentId: input.documentId } : {}),
          statuses,
          since: cooldownSince,
        });
        if (recentSame > 0) {
          return {
            blocked: true,
            status: 'throttled',
            reason: `WhatsApp cooldown active (${policy.whatsappCooldownMinutesSameEvent} min between identical "${input.eventType}" sends).`,
          };
        }
      }
    }

    if (channel === 'email') {
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      const [wsHour, recDay] = await Promise.all([
        this.store.countDeliveryLogs(workspaceId, { channel: 'email', statuses: COUNTED_SEND_STATUSES, since: oneHourAgo }),
        this.store.countDeliveryLogs(workspaceId, { channel: 'email', recipient, statuses: COUNTED_SEND_STATUSES, since: startOfDay }),
      ]);
      if (wsHour >= policy.emailMaxPerWorkspacePerHour) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Workspace hourly email limit reached (${wsHour}/${policy.emailMaxPerWorkspacePerHour}).`,
        };
      }
      if (recDay >= policy.emailMaxPerRecipientPerDay) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Recipient daily email limit reached (${recDay}/${policy.emailMaxPerRecipientPerDay}) to prevent spam.`,
        };
      }
      if (policy.emailCooldownMinutesSameEvent > 0 && input.documentId) {
        const cooldownSince = new Date(now.getTime() - policy.emailCooldownMinutesSameEvent * 60_000);
        const recentSame = await this.store.countDeliveryLogs(workspaceId, {
          channel: 'email',
          recipient,
          eventType: input.eventType,
          documentId: input.documentId,
          statuses: COUNTED_SEND_STATUSES,
          since: cooldownSince,
        });
        if (recentSame > 0) {
          return {
            blocked: true,
            status: 'throttled',
            reason: `Email cooldown active (${policy.emailCooldownMinutesSameEvent} min between duplicate "${input.eventType}" sends).`,
          };
        }
      }
    }

    if (DOCUMENT_SEND_EVENTS.has(input.eventType) && input.documentId && policy.documentSendCooldownMinutes > 0) {
      const docSince = new Date(now.getTime() - policy.documentSendCooldownMinutes * 60_000);
      const recentDoc = await (reservation?.store ?? this.store).countDeliveryLogs(workspaceId, {
        channel,
        recipient,
        documentId: input.documentId,
        statuses: reservation ? COUNTED_WHATSAPP_STATUSES.filter(status => status !== 'queued') : COUNTED_SEND_STATUSES,
        since: docSince,
      });
      if (recentDoc > 0) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Document resend cooldown (${policy.documentSendCooldownMinutes} min) prevented duplicate ${channel} delivery.`,
        };
      }
    }

    return { blocked: false };
  }

  private async getDecryptedEmailConfig(workspaceId: string): Promise<(DecryptedEmailConfig & { authMailApproved?: boolean }) | null> {
    const row = await this.store.getEmailConfig(workspaceId);
    if (!row) return null;
    return {
      provider: row.provider,
      enabled: row.enabled,
      authMailApproved: row.authMailApproved,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      replyTo: row.replyTo,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpSecure: row.smtpSecure,
      smtpUser: row.smtpUser,
      smtpPass: this.decryptSafe(row.smtpPassEnc),
      apiKey: this.decryptSafe(row.apiKeyEnc),
      sesRegion: row.sesRegion,
      sesAccessKeyId: row.sesAccessKeyId,
      sesSecretAccessKey: this.decryptSafe(row.sesSecretAccessKeyEnc),
    };
  }

  private async getDecryptedWhatsappConfig(workspaceId: string): Promise<DecryptedWhatsappConfig | null> {
    const row = await this.store.getWhatsappConfig(workspaceId);
    if (!row) return null;
    return {
      enabled: row.enabled,
      phoneNumberId: row.phoneNumberId,
      wabaId: row.wabaId,
      apiVersion: row.apiVersion,
      accessToken: this.decryptSafe(row.accessTokenEnc),
      webhookVerifyToken: this.decryptSafe(row.webhookVerifyTokenEnc),
      appSecret: this.decryptSafe(row.appSecretEnc),
      defaultLanguage: row.defaultLanguage,
      sendPdfDocuments: row.sendPdfDocuments,
    };
  }

  async dispatch(input: DispatchEventInput): Promise<NotificationDeliveryLogDto[]> {
    const results: NotificationDeliveryLogDto[] = [];
    const policy = await this.store.getNotificationPolicy(input.workspaceId);

    for (const channel of input.channels) {
      const template = await this.store.getTemplate(input.workspaceId, input.eventType, channel);
      if (template && !template.isActive && !(channel === 'whatsapp' && (input.whatsappTestTemplate || input.whatsappTestMapping))) continue;

      if (channel === 'email') {
        const to = input.recipientEmail?.trim();
        if (!to) continue;

        const emailCfg = await this.getDecryptedEmailConfig(input.workspaceId);
        const providerName = emailCfg?.provider ?? 'smtp';
        const privateAuthEmail = PRIVATE_AUTH_EMAIL_EVENTS.has(input.eventType);
        const subject = privateAuthEmail ? 'Your CRM Studio sign-in link' : input.subjectOverride?.trim() || this.renderEmailSubject(template, input.variables);
        const htmlVars = input.htmlVariableOverrides ? { ...input.variables, ...input.htmlVariableOverrides } : input.variables;
        const rawHtml = sanitizeHtml(renderNotificationTemplate(template?.bodyHtml || '<p>{{document_title}}</p>', htmlVars));
        const innerHtml = input.customMessage ? `<p>${escapeHtmlText(input.customMessage)}</p>${rawHtml}` : rawHtml;
        const rawText = renderNotificationTemplate(template?.bodyText || subject, input.variables);
        const text = input.customMessage ? `${input.customMessage}\n\n${rawText}` : rawText;

        const guard = await this.evaluatePolicyGuard(input.workspaceId, 'email', to, input, policy);
        const shouldAttach = input.attachPdf ?? template?.attachPdf ?? false;
        const failure = shouldAttach && input.attachmentError ? input.attachmentError : undefined;
        if (guard.blocked || failure) {
          const status = guard.blocked ? guard.status : 'failed';
          const reason = guard.blocked ? guard.reason : failure;
          const blockedLog = await this.store.createDeliveryLog({
            workspaceId: input.workspaceId,
            customerId: input.customerId ?? null,
            contactId: input.contactId ?? null,
            channel: 'email',
            provider: providerName,
            eventType: input.eventType,
            documentType: input.documentType ?? null,
            documentId: input.documentId ?? null,
            recipient: to,
            subject,
            bodyPreview: privateAuthEmail ? '' : text.slice(0, 260),
            status,
            publicUrl: privateAuthEmail ? null : (input.publicUrl ?? null),
            payloadJson: {},
            metadataJson: { eventType: input.eventType, blockedByPolicy: guard.blocked, needsInvoiceResend: Boolean(failure && !guard.blocked), reason },
          });
          const updated = await this.store.updateDeliveryLog(input.workspaceId, blockedLog.dto.id, {
            status,
            errorMessage: reason,
          });
          results.push(updated?.dto ?? blockedLog.dto);
          continue;
        }

        const html = await this.wrapBrandedEmail(input.workspaceId, {
          eventType: input.eventType,
          subject,
          bodyHtml: innerHtml,
          preheader: text.slice(0, 140),
        });
        const attachment = shouldAttach ? input.attachment : null;
        const payload = {
          to,
          cc: input.ccEmails?.filter(Boolean) ?? [],
          bcc: input.bccEmails?.filter(Boolean) ?? [],
          subject,
          html,
          text,
          fromNameOverride: input.fromNameOverride ?? null,
          replyToOverride: input.replyToOverride ?? null,
          inReplyTo: input.inReplyTo ?? null,
          attachmentFilename: attachment?.filename ?? null,
          attachmentBase64: attachment ? Buffer.from(attachment.content).toString('base64') : null,
          attachmentContentType: attachment?.contentType ?? null,
        };

        const created = await this.store.createDeliveryLog({
          workspaceId: input.workspaceId,
          customerId: input.customerId ?? null,
          contactId: input.contactId ?? null,
          channel: 'email',
          provider: providerName,
          eventType: input.eventType,
          documentType: input.documentType ?? null,
          documentId: input.documentId ?? null,
          recipient: to,
          subject,
          bodyPreview: privateAuthEmail ? '' : text.slice(0, 260),
          status: 'queued',
          attachmentName: attachment?.filename ?? null,
          publicUrl: privateAuthEmail ? null : (input.publicUrl ?? null),
          payloadJson: privateAuthEmail ? { emailPayloadEnc: encryptSecret(JSON.stringify(payload), this.env.ENCRYPTION_KEY) } : payload,
          metadataJson: { eventType: input.eventType },
        });

        if (this.deps.queueDispatcher && !input.inline) {
          try {
            await this.deps.queueDispatcher.enqueue('email', 'email:send', {
              workspaceId: input.workspaceId,
              logId: created.dto.id,
            });
            results.push(created.dto);
            continue;
          } catch {
            // Fallback to inline delivery when Redis queue is temporarily unavailable
          }
        }
        const delivered = await this.executeEmailDelivery(input.workspaceId, created.dto.id, emailCfg);
        results.push(delivered);
      }

      if (channel === 'whatsapp') {
        const toPhone = normalizeWhatsAppPhone(input.recipientPhone ?? '');
        if (!toPhone) continue;

        const waCfg = await this.getDecryptedWhatsappConfig(input.workspaceId);
        const text = renderNotificationTemplate(template?.bodyText || 'Document {{document_number}} is ready: {{public_url}}', input.variables);
        const finalText = input.customMessage ? `${input.customMessage}\n${text}` : text;

        const guard = await this.evaluatePolicyGuard(input.workspaceId, 'whatsapp', toPhone, input, policy);
        if (guard.blocked) {
          const blockedLog = await this.store.createDeliveryLog({
            workspaceId: input.workspaceId,
            customerId: input.customerId ?? null,
            contactId: input.contactId ?? null,
            channel: 'whatsapp',
            provider: 'meta_whatsapp',
            eventType: input.eventType,
            documentType: input.documentType ?? null,
            documentId: input.documentId ?? null,
            recipient: toPhone,
            subject: template?.whatsappTemplateName || input.eventType,
            bodyPreview: finalText.slice(0, 260),
            status: guard.status,
            publicUrl: input.publicUrl ?? null,
            payloadJson: {},
            metadataJson: { eventType: input.eventType, blockedByPolicy: true, reason: guard.reason },
          });
          const updated = await this.store.updateDeliveryLog(input.workspaceId, blockedLog.dto.id, {
            status: guard.status,
            errorMessage: guard.reason,
          });
          results.push(updated?.dto ?? blockedLog.dto);
          continue;
        }

        const shouldAttach = (input.attachPdf ?? template?.attachPdf ?? false) && Boolean(waCfg?.sendPdfDocuments);
        const attachment = shouldAttach ? input.attachment : null;

        const testTemplate = input.whatsappTestTemplate;
        const mapping = input.whatsappTestMapping ?? (testTemplate ? null : template?.whatsappMapping);
        const templateName = mapping?.name ?? testTemplate?.name ?? template?.whatsappTemplateName ?? '';
        const mappedVariables = mapping
          ? {
              ...Object.fromEntries(Object.values(mapping.fields).map(field => [field, input.variables[field]])),
              pdf_url: input.pdfLinkUrl ?? input.variables.pdf_url,
              public_url: input.documentType === 'payment_receipt' ? (input.pdfLinkUrl ?? input.variables.public_url) : input.variables.public_url,
            }
          : undefined;
        const bodyParams =
          testTemplate?.bodyParameters ??
          [
            String(input.variables.contact_name || input.variables.customer_name || 'Customer'),
            String(input.variables.document_number || input.variables.receipt_number || input.variables.ticket_number || ''),
            String(input.variables.amount_formatted || input.variables.balance_due_formatted || input.variables.document_title || ''),
          ].filter(Boolean);

        const created = await this.store.createDeliveryLog({
          workspaceId: input.workspaceId,
          customerId: input.customerId ?? null,
          contactId: input.contactId ?? null,
          channel: 'whatsapp',
          provider: 'meta_whatsapp',
          eventType: input.eventType,
          documentType: input.documentType ?? null,
          documentId: input.documentId ?? null,
          recipient: toPhone,
          subject: templateName || input.eventType,
          bodyPreview: finalText.slice(0, 260),
          status: 'queued',
          attachmentName: attachment?.filename ?? null,
          publicUrl: input.publicUrl ?? null,
          payloadJson: {
            toPhone,
            templateName,
            languageCode: mapping?.language || testTemplate?.language || template?.whatsappLanguage || waCfg?.defaultLanguage || 'en_US',
            ctaLabel: template?.whatsappCtaLabel || 'View Document',
            ctaUrl: testTemplate ? undefined : (input.publicUrl ?? undefined),
            ctaSuffix: testTemplate?.buttonSuffix,
            bodyParams,
            fallbackText: finalText,
            whatsappMapping: mapping,
            whatsappVariables: mappedVariables,
            whatsappSample: Boolean(input.whatsappTestMapping),
            pdfLinkUrl: input.pdfLinkUrl ?? undefined,
            attachmentFilename: attachment?.filename ?? null,
            attachmentBase64: attachment ? Buffer.from(attachment.content).toString('base64') : null,
          },
          metadataJson: {
            eventType: input.eventType,
            whatsappTemplateName: templateName,
            ...(input.whatsappTest || testTemplate || input.whatsappTestMapping ? { test: true } : {}),
          },
        });

        if (this.deps.queueDispatcher && !input.inline) {
          try {
            await this.deps.queueDispatcher.enqueue('whatsapp', 'whatsapp:send', {
              workspaceId: input.workspaceId,
              logId: created.dto.id,
            });
            results.push(created.dto);
            continue;
          } catch {
            // Fallback to inline delivery when Redis queue is temporarily unavailable
          }
        }
        const delivered = await this.executeWhatsappDelivery(input.workspaceId, created.dto.id, waCfg);
        results.push(delivered);
      }
    }

    return results;
  }

  private async reminderExpired(workspaceId: string, log: NotificationDeliveryLogDto) {
    if (log.eventType !== 'invoice.overdue' || !log.documentId || log.metadata.test === true) return false;
    const invoice = await this.deps.billingStore?.getInvoice(workspaceId, log.documentId);
    return !invoice || !openTerm(invoice) || invoice.dueDate >= todayIso();
  }

  async executeEmailDelivery(
    workspaceId: string,
    logId: string,
    preloadedCfg?: (DecryptedEmailConfig & { authMailApproved?: boolean }) | null,
    retry = false,
    transient?: { payload: Record<string, unknown>; authorize: () => Promise<boolean> },
  ): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (rec?.dto.eventType === 'reminder.due' && !transient) throw new NotificationError(409, 'PRIVATE_DELIVERY', 'Open the original reminder to reschedule.');
    if (rec?.dto.eventType === 'insurance.document' && !transient) throw new NotificationError(409, 'PRIVATE_DELIVERY', 'Review this delivery in Brokerage.');
    if (!rec || rec.dto.channel !== 'email') throw new NotificationError(404, 'LOG_NOT_FOUND', 'Email delivery log not found');
    const log = rec.dto;
    const expected = { status: log.status, attempts: log.attempts };
    if (log.status === 'sending' && Date.now() - Date.parse(log.updatedAt) > 120_000) {
      const updated = await this.store.updateDeliveryLog(
        workspaceId,
        logId,
        {
          status: 'uncertain',
          errorMessage: 'The previous send ended without a recorded result. Check the provider before sending again.',
        },
        expected,
      );
      return updated?.dto ?? log;
    }
    if (retry && (log.status !== 'failed' || log.providerMessageId || log.attempts >= log.maxAttempts)) {
      throw new NotificationError(409, 'EMAIL_RETRY_UNAVAILABLE', 'Only failed email deliveries with attempts remaining can be retried.');
    }
    if (!retry && log.status !== 'queued') return log;

    const cfg = preloadedCfg === undefined ? await this.getDecryptedEmailConfig(workspaceId) : preloadedCfg;
    const attempts = log.attempts + 1;
    const claimed = await this.store.updateDeliveryLog(workspaceId, logId, { status: 'sending', attempts, failedAt: null, errorMessage: null }, expected);
    if (!claimed) return (await this.store.getDeliveryLog(workspaceId, logId))?.dto ?? log;
    const sending = { status: 'sending' as const, attempts };

    const isAuthEmail = PRIVATE_AUTH_EMAIL_EVENTS.has(log.eventType);
    const authEmailUnsafe = isAuthEmail && (!cfg?.authMailApproved || typeof rec.payload.emailPayloadEnc !== 'string');
    if (!cfg?.enabled || authEmailUnsafe) {
      const updated = await this.store.updateDeliveryLog(
        workspaceId,
        logId,
        {
          status: 'failed',
          attempts,
          errorMessage: authEmailUnsafe
            ? 'An owner must approve the authentication email provider and request a fresh link.'
            : 'Email provider is not enabled or configured in Settings → Email & WhatsApp',
          failedAt: new Date(),
        },
        sending,
      );
      return updated?.dto ?? claimed.dto;
    }

    let delivery: EmailSendResult;
    try {
      const transport = this.emailTransports.get(cfg.provider);
      const payloadData: Record<string, unknown> =
        transient?.payload ??
        (typeof rec.payload.emailPayloadEnc === 'string' ? JSON.parse(decryptSecret(rec.payload.emailPayloadEnc, this.env.ENCRYPTION_KEY)) : rec.payload);
      const payload = payloadData as {
        to: string;
        cc?: string[];
        bcc?: string[];
        subject: string;
        html: string;
        text: string;
        fromNameOverride?: string | null;
        replyToOverride?: string | null;
        autoReply?: boolean;
        inReplyTo?: string | null;
        attachmentFilename?: string | null;
        attachmentBase64?: string | null;
        attachmentContentType?: string | null;
      };
      const attachments: EmailAttachment[] =
        payload.attachmentFilename && payload.attachmentBase64
          ? [
              {
                filename: payload.attachmentFilename,
                contentType: payload.attachmentContentType || 'application/pdf',
                content: new Uint8Array(Buffer.from(payload.attachmentBase64, 'base64')),
              },
            ]
          : [];

      if (log.documentType === 'subscription_change' || (log.customerId && log.contactId && this.deps.crmStore)) {
        const detail = log.customerId && log.contactId ? await this.deps.crmStore?.getCustomer360(workspaceId, log.customerId) : null;
        const recipients = [payload.to, ...(payload.cc ?? []), ...(payload.bcc ?? [])];
        if (!detail || !allowsPortalEmail(detail.contacts, detail.customer.customFields, log, recipients)) {
          const skipped = await this.store.updateDeliveryLog(
            workspaceId,
            logId,
            { status: 'skipped', errorMessage: 'Contact access or notification preferences prevent delivery.' },
            sending,
          );
          return skipped?.dto ?? claimed.dto;
        }
      }
      if ((await this.reminderExpired(workspaceId, log)) || (transient && !(await transient.authorize()))) {
        const skipped = await this.store.updateDeliveryLog(workspaceId, logId, { status: 'skipped' }, sending);
        return skipped?.dto ?? claimed.dto;
      }
      delivery = await transport.send(
        { ...cfg, smtpRequireTls: isAuthEmail },
        {
          fromName: payload.fromNameOverride || cfg.fromName,
          fromEmail: cfg.fromEmail,
          replyTo: payload.replyToOverride || cfg.replyTo || undefined,
          cc: payload.cc,
          bcc: payload.bcc,
          headers: payload.autoReply ? { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } : undefined,
          inReplyTo: payload.inReplyTo || undefined,
          references: payload.inReplyTo || undefined,
          to: payload.to,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          attachments,
        },
      );
    } catch (err) {
      const updated = await this.store.updateDeliveryLog(
        workspaceId,
        logId,
        {
          status: log.eventType === 'insurance.document' ? 'uncertain' : 'failed',
          errorMessage:
            log.eventType === 'insurance.document'
              ? 'Check provider evidence before retrying.'
              : transient
                ? 'Scheduled report delivery failed.'
                : isAuthEmail
                  ? 'Authentication email delivery failed.'
                  : err instanceof Error
                    ? err.message
                    : String(err),
          failedAt: log.eventType === 'insurance.document' ? null : new Date(),
        },
        sending,
      );
      return updated?.dto ?? claimed.dto;
    }
    const updated = await this.store.updateDeliveryLog(
      workspaceId,
      logId,
      {
        status: 'sent',
        provider: delivery.provider,
        providerMessageId: delivery.messageId,
        sentAt: new Date(),
      },
      sending,
    );
    return updated?.dto ?? claimed.dto;
  }

  async executeWhatsappDelivery(
    workspaceId: string,
    logId: string,
    preloadedCfg?: DecryptedWhatsappConfig | null,
    retry = false,
  ): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (rec?.dto.eventType === 'insurance.document') throw new NotificationError(409, 'PRIVATE_DELIVERY', 'Review this delivery in Brokerage.');
    if (!rec || rec.dto.channel !== 'whatsapp') throw new NotificationError(404, 'LOG_NOT_FOUND', 'WhatsApp delivery log not found.');
    const log = rec.dto;
    const expected = { status: log.status, attempts: log.attempts };
    if (retry && (log.status !== 'failed' || log.providerMessageId || log.attempts >= log.maxAttempts)) {
      throw new NotificationError(409, 'WHATSAPP_RETRY_UNAVAILABLE', 'This WhatsApp message cannot be retried safely from the delivery log.');
    }
    if (!retry && log.status !== 'queued') {
      if (log.status === 'sending' && Date.now() - Date.parse(log.updatedAt) > 120_000) {
        const updated = await this.store.updateDeliveryLog(
          workspaceId,
          logId,
          {
            status: 'uncertain',
            errorMessage: 'The previous send ended without a recorded result. Check for delivery before sending again.',
          },
          expected,
        );
        return updated?.dto ?? log;
      }
      return log;
    }

    const policy = await this.store.getNotificationPolicy(workspaceId);
    const cfg = preloadedCfg === undefined ? await this.getDecryptedWhatsappConfig(workspaceId) : preloadedCfg;
    const isTest = log.metadata.test === true;
    const customer = log.customerId && !isTest ? await this.deps.crmStore?.getCustomer360(workspaceId, log.customerId) : null;
    const address = normalizeWhatsAppPhone(log.recipient);
    const matchingContacts = customer?.contacts.filter(contact => normalizeWhatsAppPhone(contact.whatsappPhone) === address) ?? [];
    const contact = matchingContacts.find(row => row.id === log.contactId) ?? matchingContacts[0];
    const consent = log.eventType === 'ticket.created' ? contact?.id === log.contactId && contact?.whatsappVerified : contact?.whatsappConsentAt;
    const policyReason = (await this.reminderExpired(workspaceId, log))
      ? 'Invoice is no longer overdue.'
      : !isTest && customer && contact && !allowsPortalNotice(contact, customer.customer.customFields, log)
        ? 'Contact access or notification preferences prevent delivery.'
        : !isTest && (!consent || !contact?.whatsappOptIn)
          ? 'This WhatsApp destination has no active, recorded consent for this notification.'
          : !policy.whatsappEnabled || !policy.whatsappAllowedEventTypes.includes(log.eventType)
            ? 'WhatsApp or this event is disabled in Notification Limits.'
            : null;
    if (policyReason) {
      const updated = await this.store.updateDeliveryLog(workspaceId, logId, { status: 'skipped', errorMessage: policyReason }, expected);
      return updated?.dto ?? log;
    }

    const attempts = log.attempts + 1;
    const wantsDocument = Boolean(cfg?.sendPdfDocuments && rec.payload.attachmentFilename && (rec.payload.attachmentBase64 || rec.payload.pdfLinkUrl));
    const reservation = await this.store.withWhatsappSendLock(workspaceId, async store => {
      const input: DispatchEventInput = { workspaceId, eventType: log.eventType, channels: ['whatsapp'], documentId: log.documentId, variables: {} };
      const recipient = normalizeWhatsAppPhone(log.recipient);
      const guard = await this.evaluatePolicyGuard(workspaceId, 'whatsapp', recipient, input, policy, { store, units: 1 });
      if (guard.blocked) {
        if (retry) throw new NotificationError(409, 'WHATSAPP_RETRY_BLOCKED', guard.reason);
        const blocked = await store.updateDeliveryLog(workspaceId, logId, { status: guard.status, errorMessage: guard.reason }, expected);
        return { claimed: null, log: blocked?.dto, allowDocument: false };
      }
      const allowDocument = wantsDocument && !(await this.evaluatePolicyGuard(workspaceId, 'whatsapp', recipient, input, policy, { store, units: 2 })).blocked;
      const claimed = await store.updateDeliveryLog(
        workspaceId,
        logId,
        {
          status: 'sending',
          attempts,
          errorMessage: null,
          failedAt: null,
          metadataJson: { whatsappUnits: allowDocument ? 2 : 1, whatsappReservedAt: new Date().toISOString() },
        },
        expected,
      );
      return { claimed, log: undefined, allowDocument };
    });
    const { claimed, allowDocument } = reservation;
    if (!claimed) return reservation.log ?? (await this.store.getDeliveryLog(workspaceId, logId))?.dto ?? log;

    let res: WhatsAppSendResult;
    let mappedBody: string | undefined;
    try {
      if (!cfg?.enabled) throw new WhatsAppSendError('Enable and configure Meta WhatsApp Cloud API in Settings → Email, WhatsApp & Limits.', 'failed');
      const payload = rec.payload as {
        toPhone: string;
        templateName: string;
        languageCode: string;
        ctaLabel?: string;
        ctaUrl?: string;
        ctaSuffix?: string;
        bodyParams: string[];
        fallbackText: string;
        pdfLinkUrl?: string;
        attachmentFilename?: string | null;
        attachmentBase64?: string | null;
        whatsappMapping?: WhatsappTemplateMapping | null;
        whatsappVariables?: WhatsAppMergeValues;
        whatsappSample?: boolean;
      };
      const current = payload.whatsappVariables && !payload.whatsappSample ? await this.store.getTemplate(workspaceId, log.eventType, 'whatsapp') : null;
      if (current && !current.isActive) throw new WhatsAppTemplateError('This WhatsApp notification has been paused in CRM Studio.');
      const mapping = payload.whatsappMapping ?? current?.whatsappMapping;
      const values = payload.whatsappVariables ?? {};
      if (mapping && Object.values(mapping.fields).includes('workspace_name') && !values.workspace_name) {
        values.workspace_name = await this.getWorkspaceName(workspaceId);
      }
      const resolved = mapping
        ? buildWhatsAppTemplate(await this.getMappedWhatsappTemplate(cfg, mapping), mapping, values, Boolean(payload.whatsappSample && !mapping.buttons))
        : undefined;
      mappedBody = resolved?.preview.body;

      res = await this.whatsappProvider.send(cfg, {
        toPhone: payload.toPhone || log.recipient,
        templateName: mapping?.name ?? payload.templateName,
        languageCode: mapping?.language || payload.languageCode || cfg.defaultLanguage,
        templateComponents: resolved?.components,
        bodyParams: payload.bodyParams ?? [],
        ctaUrl: payload.ctaUrl,
        ctaSuffix: payload.ctaSuffix,
        ctaLabel: payload.ctaLabel,
        fallbackText: payload.fallbackText || log.bodyPreview,
        document:
          allowDocument && payload.attachmentFilename && (payload.attachmentBase64 || payload.pdfLinkUrl)
            ? {
                filename: payload.attachmentFilename,
                caption: `${payload.ctaLabel || 'Document'} — ${payload.attachmentFilename}`,
                linkUrl: payload.pdfLinkUrl,
                bytes: payload.attachmentBase64 ? new Uint8Array(Buffer.from(payload.attachmentBase64, 'base64')) : undefined,
              }
            : undefined,
      });
    } catch (err) {
      const status = err instanceof WhatsAppSendError ? err.status : err instanceof WhatsAppTemplateError ? 'failed' : 'uncertain';
      const updated = await this.store.updateDeliveryLog(
        workspaceId,
        logId,
        {
          status,
          errorMessage:
            err instanceof WhatsAppSendError || err instanceof WhatsAppTemplateError
              ? err.message
              : 'The send ended unexpectedly. Check for delivery before sending again.',
          failedAt: status === 'failed' ? new Date() : null,
        },
        { status: 'sending', attempts },
      );
      return updated?.dto ?? claimed.dto;
    }
    const status = res.status ?? 'sent';
    const updated = await this.store.updateDeliveryLog(
      workspaceId,
      logId,
      {
        status,
        provider: 'meta_whatsapp',
        providerMessageId: res.messageId,
        sentAt: status === 'sent' ? new Date() : null,
        ...(mappedBody ? { bodyPreview: mappedBody.slice(0, 260) } : {}),
        metadataJson: log.attachmentName
          ? {
              documentStatus: res.documentStatus ?? (res.documentMessageId ? 'sent' : 'skipped'),
              documentMessageId: res.documentMessageId,
              documentError:
                res.documentError ?? (wantsDocument && !allowDocument ? 'The message link was sent. The separate PDF would exceed the send limit.' : undefined),
              whatsappUnits: res.documentMessageId || res.documentStatus === 'uncertain' ? 2 : 1,
            }
          : undefined,
      },
      { status: 'sending', attempts },
    );
    return updated?.dto ?? claimed.dto;
  }

  async retryDelivery(workspaceId: string, logId: string): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (!rec) throw new NotificationError(404, 'LOG_NOT_FOUND', 'Delivery log not found');
    if (rec.dto.channel === 'email') {
      if (rec.dto.metadata.needsInvoiceResend === true) {
        throw new NotificationError(409, 'INVOICE_PDF_RESEND_REQUIRED', 'Open the invoice and send it again after the PDF renderer is available.');
      }
      return this.executeEmailDelivery(workspaceId, logId, undefined, true);
    }
    return this.executeWhatsappDelivery(workspaceId, logId, undefined, true);
  }

  async sendTestNotification(workspaceId: string, input: SendTestNotificationInput): Promise<NotificationDeliveryLogDto> {
    if (input.channel === 'whatsapp' && !/^\+[1-9]\d{6,14}$/.test(input.recipient.trim())) {
      throw new NotificationError(400, 'WHATSAPP_TEST_RECIPIENT_INVALID', 'Use an international WhatsApp number such as +2348012345678.');
    }
    const boot = this.deps.pmStore ? await this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null) : null;
    const vars = getSampleNotificationVariables(boot?.workspace.name || this.env.APP_NAME);
    const logs = await this.dispatch({
      workspaceId,
      eventType: input.eventType,
      channels: [input.channel],
      recipientEmail: input.channel === 'email' ? input.recipient : undefined,
      recipientPhone: input.channel === 'whatsapp' ? input.recipient : undefined,
      publicUrl: input.whatsappTemplate ? undefined : vars.public_url,
      variables: vars,
      attachPdf: false,
      bypassThrottle: input.channel === 'email',
      whatsappTest: input.channel === 'whatsapp',
      whatsappTestTemplate: input.channel === 'whatsapp' ? input.whatsappTemplate : undefined,
    });
    if (!logs[0]) throw new NotificationError(400, 'DISPATCH_SKIPPED', 'Notification template is disabled or recipient is invalid');
    return logs[0];
  }

  async sendWhatsappMappingTest(workspaceId: string, eventType: NotificationEventType, mapping: WhatsappTemplateMapping, recipient: string) {
    await this.previewWhatsappMapping(workspaceId, eventType, mapping, true);
    const samples = await this.getWhatsappMappingSamples(workspaceId, eventType);
    const [log] = await this.dispatch({
      workspaceId,
      eventType,
      channels: ['whatsapp'],
      recipientPhone: recipient,
      variables: samples,
      attachPdf: false,
      whatsappTestMapping: mapping,
    });
    if (!log) throw new NotificationError(400, 'DISPATCH_SKIPPED', 'The WhatsApp test could not be queued.');
    return log;
  }

  // ---- Meta WhatsApp Cloud API Webhooks ----

  async verifyMetaWebhook(mode: string | undefined, verifyToken: string | undefined, challenge: string | undefined): Promise<string | null> {
    if (mode !== 'subscribe' || !verifyToken || !challenge) return null;
    const configs = await this.store.listAllWhatsappConfigs();
    for (const cfg of configs) {
      const expected = this.decryptSafe(cfg.webhookVerifyTokenEnc);
      if (expected && expected === verifyToken) {
        return challenge;
      }
    }
    return null;
  }

  async handleMetaWebhook(rawBody: string, signatureHeader: string | undefined): Promise<{ processed: number; updatedIds: string[] }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new NotificationError(400, 'INVALID_JSON', 'Invalid JSON webhook body');
    }

    const events = this.whatsappProvider.parseStatusWebhook(parsed);
    const updatedIds: string[] = [];

    const configs = await this.store.listAllWhatsappConfigs();
    const authorizedConfigs = configs.filter(config => {
      const secret = this.decryptSafe(config.appSecretEnc);
      return secret && this.whatsappProvider.verifyWebhookSignature(rawBody, signatureHeader, secret);
    });
    if (!authorizedConfigs.length) {
      throw new NotificationError(401, 'INVALID_SIGNATURE', 'WhatsApp receipts require a valid Meta signature and configured app secret.');
    }

    for (const evt of events) {
      const log = await this.store.findDeliveryLogByProviderMessageId(evt.providerMessageId);
      if (!log || log.dto.channel !== 'whatsapp') continue;
      if (!authorizedConfigs.some(config => config.workspaceId === log.workspaceId && (!evt.phoneNumberId || config.phoneNumberId === evt.phoneNumberId)))
        continue;

      const ts = new Date(evt.timestampIso);
      const isDocument = log.dto.metadata.documentMessageId === evt.providerMessageId;
      const previousStatus = isDocument ? log.dto.metadata.documentStatus : log.dto.status;
      if (previousStatus === 'read' || (previousStatus === 'delivered' && evt.status !== 'read') || (previousStatus === 'failed' && evt.status === 'sent'))
        continue;

      const patch: UpdateDeliveryLogInput = {};
      if (isDocument) {
        patch.metadataJson = { documentStatus: evt.status, documentError: evt.status === 'failed' ? (evt.errorMessage ?? 'PDF delivery failed.') : null };
      } else {
        patch.status = evt.status;
        if (evt.status === 'sent') patch.sentAt = ts;
        if (evt.status === 'delivered') patch.deliveredAt = ts;
        if (evt.status === 'read') patch.readAt = ts;
        if (evt.status === 'failed') {
          patch.failedAt = ts;
          patch.errorMessage = evt.errorMessage || 'WhatsApp delivery failed';
        } else {
          patch.errorMessage = null;
          patch.failedAt = null;
        }
      }
      const updated = await this.store.updateDeliveryLog(log.workspaceId, log.dto.id, patch, { status: log.dto.status, attempts: log.dto.attempts });
      if (updated) updatedIds.push(updated.dto.id);
    }

    return { processed: events.length, updatedIds };
  }

  // ---- High-level Document & Event Dispatchers ----

  private async resolveCustomerRecipients(
    workspaceId: string,
    customerId: string,
    overrideEmail?: string,
    overridePhone?: string,
  ): Promise<{ customerName: string; contactId: string | null; contactName: string; email: string; whatsappPhone: string }> {
    const detail = this.deps.crmStore ? await this.deps.crmStore.getCustomer360(workspaceId, customerId) : null;
    const primaryContact = detail?.contacts.find(c => c.isPrimary) ?? detail?.contacts[0] ?? null;
    const contactName = primaryContact ? `${primaryContact.firstName} ${primaryContact.lastName}`.trim() : detail?.customer.companyName || 'Customer';
    const email = overrideEmail || (primaryContact?.emailOptIn ? primaryContact.email : '') || detail?.customer.email || primaryContact?.email || '';
    const whatsappPhone =
      overridePhone ||
      (primaryContact?.whatsappOptIn ? primaryContact.whatsappPhone || primaryContact.phone : '') ||
      detail?.customer.whatsappPhone ||
      detail?.customer.phone ||
      '';
    return {
      customerName: detail?.customer.companyName || 'Customer',
      contactId: primaryContact?.id ?? null,
      contactName,
      email,
      whatsappPhone,
    };
  }

  private async getWorkspaceName(workspaceId: string): Promise<string> {
    const boot = this.deps.pmStore ? await this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null) : null;
    return boot?.workspace.name || this.env.APP_NAME;
  }

  private async resolveActiveChannels(workspaceId: string, requested?: NotificationChannel[]): Promise<NotificationChannel[]> {
    if (requested && requested.length > 0) return requested;
    const [emailCfg, waCfg] = await Promise.all([this.store.getEmailConfig(workspaceId), this.store.getWhatsappConfig(workspaceId)]);
    const channels: NotificationChannel[] = [];
    if (emailCfg?.enabled) channels.push('email');
    if (waCfg?.enabled) channels.push('whatsapp');
    return channels;
  }

  private renderEmailSubject(template: NotificationTemplateDto | null, variables: DispatchEventInput['variables']) {
    return renderNotificationTemplate(template?.subject || `Update from ${this.env.APP_NAME}`, variables);
  }

  private async invoiceNotificationContext(
    workspaceId: string,
    invoice: InvoiceDto,
    opts?: { recipientEmail?: string; recipientPhone?: string; daysOverdue?: number },
  ) {
    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, invoice.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);
    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/invoice/${invoice.publicToken}`;
    return {
      recipient,
      baseUrl,
      publicUrl,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: invoice.invoiceNumber,
        document_title: `Invoice ${invoice.invoiceNumber}`,
        amount_formatted: formatMoney(invoice.totalMinor, invoice.currency),
        balance_due_formatted: formatMoney(invoice.balanceDueMinor, invoice.currency),
        issue_date: invoice.issueDate,
        due_date: invoice.dueDate,
        public_url: publicUrl,
        days_overdue: opts?.daysOverdue ?? 0,
      },
    };
  }

  async previewInvoiceEmail(workspaceId: string, invoiceId: string) {
    const invoice = await this.deps.billingStore?.getInvoice(workspaceId, invoiceId);
    if (!invoice) return null;
    const [template, { variables }] = await Promise.all([
      this.store.getTemplate(workspaceId, 'invoice.sent', 'email'),
      this.invoiceNotificationContext(workspaceId, invoice),
    ]);
    return { subject: this.renderEmailSubject(template, variables), attachPdf: template?.attachPdf ?? false };
  }

  async notifySubscriptionChange(workspaceId: string, customerId: string, change: AcceptedSubscriptionChange) {
    const detail = await this.deps.crmStore?.getCustomer360(workspaceId, customerId);
    if (!detail) return;
    const { current, target, effectiveDate, nextAmountMinor } = change;
    const text = target
      ? current.name +
        ' changes to ' +
        target.name +
        ' v' +
        target.version +
        ' on ' +
        effectiveDate +
        '. Estimated next invoice on that date is ' +
        formatMoney(nextAmountMinor, target.currency) +
        ' ' +
        target.currency +
        '.'
      : current.name + ' will be canceled on ' + effectiveDate + '. No further invoices are scheduled.';
    const sent = new Set<string>();
    for (const contact of detail.contacts) {
      const recipient = contact.email.trim().toLowerCase();
      const notice = { contactId: contact.id, recipient, eventType: 'custom' as const, documentType: 'subscription_change' };
      if (!recipient || sent.has(recipient) || !allowsPortalEmail(detail.contacts, detail.customer.customFields, notice, [recipient])) continue;
      sent.add(recipient);
      await this.sendTransactionalEmail(workspaceId, {
        ...notice,
        customerId,
        documentId: change.scheduleId,
        to: recipient,
        enforcePolicy: true,
        subject: 'Subscription change confirmed',
        text,
        html: '<p>' + escapeHtmlText(text) + '</p>',
      }).catch(() => console.warn('[portal] Failed to log subscription email', change.requestId, contact.id));
    }
  }

  async notifyInvoice(
    workspaceId: string,
    invoiceId: string,
    opts?: {
      eventType?: 'invoice.sent' | 'invoice.overdue';
      daysOverdue?: number;
      channels?: NotificationChannel[];
      recipientEmail?: string;
      ccEmails?: string[];
      bccEmails?: string[];
      recipientPhone?: string;
      subject?: string;
      customMessage?: string;
      attachPdf?: boolean;
    },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.billingStore) return [];
    const invoice = await this.deps.billingStore.getInvoice(workspaceId, invoiceId);
    if (!invoice || (opts?.eventType === 'invoice.overdue' && (!openTerm(invoice) || invoice.dueDate >= todayIso()))) return [];

    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const { recipient, baseUrl, publicUrl, variables } = await this.invoiceNotificationContext(workspaceId, invoice, opts);
    const pdfLinkUrl = `${baseUrl}/api/v1/public/invoice/${invoice.publicToken}/pdf`;
    const eventType = opts?.eventType ?? 'invoice.sent';
    const emailTemplate = channels.includes('email') ? await this.store.getTemplate(workspaceId, eventType, 'email') : null;
    const emailNeedsPdf = channels.includes('email') && (opts?.attachPdf ?? emailTemplate?.attachPdf ?? false);
    const whatsappMayNeedPdf = channels.includes('whatsapp') && opts?.attachPdf !== false;

    let attachment: EmailAttachment | null = null;
    if (emailNeedsPdf || whatsappMayNeedPdf) {
      try {
        const envelope = await this.deps.billingStore.getPublicDocumentRenderEnvelope('invoice', invoice.publicToken, baseUrl);
        if (envelope && this.deps.pdfService) {
          const pdf = await this.deps.pdfService.renderPdf(envelope);
          if (!pdf.bytes.byteLength) throw new Error('Empty PDF');
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Dispatch records the failure without sending an attachment-free invoice email.
      }
    }

    return this.dispatch({
      workspaceId,
      eventType,
      channels,
      customerId: invoice.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      ccEmails: opts?.ccEmails,
      bccEmails: opts?.bccEmails,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'invoice',
      documentId: invoice.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachmentError: !attachment ? 'Invoice PDF could not be generated. Try again after the PDF service is available.' : undefined,
      attachPdf: opts?.attachPdf,
      subjectOverride: opts?.subject,
      customMessage: opts?.customMessage,
      variables,
    });
  }

  async notifyEstimate(
    workspaceId: string,
    estimateId: string,
    opts?: {
      channels?: NotificationChannel[];
      recipientEmail?: string;
      ccEmails?: string[];
      bccEmails?: string[];
      recipientPhone?: string;
      subject?: string;
      customMessage?: string;
      attachPdf?: boolean;
    },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.billingStore) return [];
    const estimate = await this.deps.billingStore.getEstimate(workspaceId, estimateId);
    if (!estimate) return [];
    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, estimate.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/estimate/${estimate.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/estimate/${estimate.publicToken}/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.billingStore.getPublicDocumentRenderEnvelope('estimate', estimate.publicToken, baseUrl);
        if (env) {
          const pdf = await this.deps.pdfService.renderPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: 'estimate.sent',
      channels,
      customerId: estimate.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      ccEmails: opts?.ccEmails,
      bccEmails: opts?.bccEmails,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'estimate',
      documentId: estimate.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      subjectOverride: opts?.subject,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: estimate.estimateNumber,
        document_title: `Estimate ${estimate.estimateNumber}`,
        amount_formatted: formatMoney(estimate.totalMinor, estimate.currency),
        due_date: estimate.expiryDate,
        public_url: publicUrl,
      },
    });
  }

  async notifyCreditNote(
    workspaceId: string,
    creditNoteId: string,
    opts?: {
      channels?: NotificationChannel[];
      recipientEmail?: string;
      ccEmails?: string[];
      bccEmails?: string[];
      recipientPhone?: string;
      subject?: string;
      customMessage?: string;
      attachPdf?: boolean;
    },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.billingStore) return [];
    const cn = await this.deps.billingStore.getCreditNote(workspaceId, creditNoteId);
    if (!cn) return [];
    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, cn.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/credit-note/${cn.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/credit-note/${cn.publicToken}/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.billingStore.getPublicDocumentRenderEnvelope('credit_note', cn.publicToken, baseUrl);
        if (env) {
          const pdf = await this.deps.pdfService.renderPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: 'credit_note.sent',
      channels,
      customerId: cn.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      ccEmails: opts?.ccEmails,
      bccEmails: opts?.bccEmails,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'credit_note',
      documentId: cn.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      subjectOverride: opts?.subject,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: cn.creditNoteNumber,
        document_title: `Credit Note ${cn.creditNoteNumber}`,
        amount_formatted: formatMoney(cn.totalMinor, cn.currency),
        balance_due_formatted: formatMoney(cn.remainingMinor, cn.currency),
        due_date: cn.issueDate,
        public_url: publicUrl,
      },
    });
  }

  async notifyProposal(
    workspaceId: string,
    proposalId: string,
    opts?: { channels?: NotificationChannel[]; recipientEmail?: string; recipientPhone?: string; customMessage?: string; attachPdf?: boolean },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.engagementStore) return [];
    const proposal = await this.deps.engagementStore.getProposal(workspaceId, proposalId);
    if (!proposal) return [];
    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, proposal.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/proposal/${proposal.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/proposal/${proposal.publicToken}/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.engagementStore.getProposalRenderEnvelope(workspaceId, proposal.id, baseUrl);
        if (env) {
          const pdf = await this.deps.pdfService.renderProposalPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: 'proposal.sent',
      channels,
      customerId: proposal.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'proposal',
      documentId: proposal.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: proposal.proposalNumber,
        document_title: proposal.title,
        amount_formatted: formatMoney(proposal.totalMinor, proposal.currency),
        due_date: proposal.expiryDate,
        public_url: publicUrl,
      },
    });
  }

  async notifyContract(
    workspaceId: string,
    contractId: string,
    opts?: { channels?: NotificationChannel[]; recipientEmail?: string; recipientPhone?: string; customMessage?: string; attachPdf?: boolean },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.engagementStore) return [];
    const contract = await this.deps.engagementStore.getContract(workspaceId, contractId);
    if (!contract) return [];
    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, contract.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/contract/${contract.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/contract/${contract.publicToken}/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.engagementStore.getContractRenderEnvelope(workspaceId, contract.id, baseUrl);
        if (env) {
          const pdf = await this.deps.pdfService.renderContractPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: 'contract.sent',
      channels,
      customerId: contract.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'contract',
      documentId: contract.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: contract.contractNumber,
        document_title: contract.title,
        amount_formatted: formatMoney(contract.valueMinor, contract.currency),
        due_date: contract.endDate || contract.startDate,
        public_url: publicUrl,
      },
    });
  }

  async notifyPaymentReceipt(
    workspaceId: string,
    paymentId: string,
    opts?: { channels?: NotificationChannel[]; recipientEmail?: string; recipientPhone?: string; customMessage?: string; attachPdf?: boolean },
  ): Promise<NotificationDeliveryLogDto[]> {
    if (!this.deps.paymentService || !this.deps.billingStore) return [];
    const payment = await this.deps.paymentService.getPayment(workspaceId, paymentId);
    if (!payment || payment.status !== 'succeeded') return [];
    const invoice = await this.deps.billingStore.getInvoice(workspaceId, payment.invoiceId);
    if (!invoice) return [];

    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, payment.customerId, opts?.recipientEmail || payment.payerEmail || undefined, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/invoice/${invoice.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/invoice/${invoice.publicToken}/payments/${payment.id}/receipt/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.paymentService.getReceiptRenderEnvelope(workspaceId, payment.id, baseUrl, 'public');
        if (env) {
          const pdf = await this.deps.pdfService.renderReceiptPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: 'payment.receipt',
      channels,
      customerId: payment.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'payment_receipt',
      documentId: payment.id,
      publicUrl,
      pdfLinkUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: payment.payerName || recipient.contactName,
        document_number: invoice.invoiceNumber,
        receipt_number: payment.receiptNumber || payment.reference,
        payment_date: payment.paymentDate,
        amount_formatted: formatMoney(payment.amountMinor, payment.currency),
        balance_due_formatted: formatMoney(invoice.balanceDueMinor, invoice.currency),
        public_url: publicUrl,
      },
    });
  }

  async notifyCustomerStatement(
    workspaceId: string,
    statement: CustomerStatementDto,
    renderInput: PdfCustomerStatementRenderInput,
    opts?: {
      channels?: NotificationChannel[];
      recipientEmail?: string;
      ccEmails?: string[];
      bccEmails?: string[];
      recipientPhone?: string;
      subject?: string;
      customMessage?: string;
      attachPdf?: boolean;
    },
  ): Promise<NotificationDeliveryLogDto[]> {
    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels ?? ['email']);
    const emailOnly = channels.filter(c => c === 'email');
    if (emailOnly.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, statement.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/portal`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const pdf = await this.deps.pdfService.renderCustomerStatementPdf(
          renderInput,
          `Statement_${statement.customerName}_${statement.fromDate}_${statement.toDate}`,
        );
        attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
      } catch {
        // Non-fatal if Gotenberg isn't reachable
      }
    }

    const defaultMsg =
      `Statement of Account (${statement.fromDate} to ${statement.toDate})\n` +
      `Opening Balance: ${formatMoney(statement.openingBalanceMinor, statement.currency)}\n` +
      `Invoiced: ${formatMoney(statement.invoicedMinor, statement.currency)}\n` +
      `Payments Received: ${formatMoney(statement.paidMinor ?? statement.paymentsMinor, statement.currency)}\n` +
      `Credits issued ${formatMoney(statement.creditsIssuedMinor, statement.currency)}\n` +
      `Refunds ${formatMoney(statement.totalRefundedMinor ?? statement.refundsMinor, statement.currency)}\n` +
      `Closing balance ${formatMoney(statement.closingBalanceMinor, statement.currency)}`;

    return this.dispatch({
      workspaceId,
      eventType: 'invoice.sent',
      channels: emailOnly,
      customerId: statement.customerId,
      contactId: recipient.contactId,
      recipientEmail: recipient.email,
      ccEmails: opts?.ccEmails,
      bccEmails: opts?.bccEmails,
      recipientPhone: recipient.whatsappPhone,
      documentType: 'statement',
      documentId: statement.customerId,
      publicUrl,
      attachment,
      attachPdf: opts?.attachPdf,
      subjectOverride: opts?.subject?.trim() || `Statement of Account (${statement.fromDate} – ${statement.toDate}) — ${workspaceName}`,
      customMessage: opts?.customMessage?.trim() || defaultMsg,
      bypassThrottle: true,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: `STMT-${statement.fromDate}`,
        document_title: `Statement of Account (${statement.fromDate} – ${statement.toDate})`,
        amount_formatted: formatMoney(statement.invoicedMinor, statement.currency),
        balance_due_formatted: formatMoney(statement.closingBalanceMinor, statement.currency),
        due_date: statement.toDate,
        public_url: publicUrl,
      },
    });
  }

  async notifyTicket(
    workspaceId: string,
    eventType: 'ticket.created' | 'ticket.replied',
    info: {
      ticketId: string;
      ticketNumber: string;
      ticketSubject: string;
      customerId: string;
      contactId?: string | null;
      replyBody?: string;
      replyBodyHtml?: string;
      fromNameOverride?: string;
      replyToOverride?: string;
      inReplyTo?: string;
      slaTier?: string;
    },
  ): Promise<NotificationDeliveryLogDto[]> {
    const channels = await this.resolveActiveChannels(workspaceId);
    if (channels.length === 0) return [];
    const [recipient, workspaceName, whatsappTemplate, customer] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, info.customerId),
      this.getWorkspaceName(workspaceId),
      eventType === 'ticket.created' && channels.includes('whatsapp') ? this.store.getTemplate(workspaceId, eventType, 'whatsapp') : null,
      this.deps.crmStore?.getCustomer360(workspaceId, info.customerId),
    ]);
    const contactId = info.contactId ?? recipient.contactId;
    const ticketContact = customer?.contacts.find(contact => contact.id === contactId);
    const whatsappPhone =
      whatsappTemplate?.isActive && whatsappTemplate.whatsappMapping && ticketContact?.whatsappOptIn && ticketContact.whatsappVerified
        ? ticketContact.whatsappPhone
        : '';
    const publicUrl = `${this.env.APP_URL.replace(/\/$/, '')}/portal`;
    return this.dispatch({
      workspaceId,
      eventType,
      channels: channels.filter(c => c === 'email' || Boolean(whatsappPhone)),
      customerId: info.customerId,
      contactId,
      recipientEmail: ticketContact?.email ?? recipient.email,
      recipientPhone: whatsappPhone,
      documentType: 'ticket',
      documentId: info.ticketId,
      publicUrl,
      attachPdf: false,
      fromNameOverride: info.fromNameOverride,
      replyToOverride: info.replyToOverride,
      inReplyTo: info.inReplyTo,
      htmlVariableOverrides: info.replyBodyHtml ? { reply_body: info.replyBodyHtml } : undefined,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: ticketContact ? `${ticketContact.firstName} ${ticketContact.lastName}`.trim() : recipient.contactName,
        ticket_number: info.ticketNumber,
        ticket_subject: info.ticketSubject,
        reply_body: info.replyBody ?? '',
        sla_tier: info.slaTier ?? 'Standard',
        public_url: publicUrl,
      },
    });
  }
}
