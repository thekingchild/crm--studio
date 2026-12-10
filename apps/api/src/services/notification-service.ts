import type { PdfCustomerStatementRenderInput } from '@crm-studio/pdf-templates';
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  formatMoney,
  getSampleNotificationVariables,
  renderBrandedEmailHtml,
  renderNotificationTemplate,
  resolveEmailLogoUrl,
  type CustomerStatementDto,
  type EmailProviderConfigDto,
  type EmailProviderType,
  type NotificationChannel,
  type NotificationDeliveryLogDto,
  type NotificationDeliveryStatus,
  type NotificationEventType,
  type NotificationPolicyDto,
  type NotificationTemplateDto,
  type NotificationUsageStatsDto,
  type WhatsappConfigDto,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { escapeHtmlText, sanitizeHtml } from '../lib/sanitize.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import { EmailTransportRegistry, type DecryptedEmailConfig, type EmailAttachment } from './email-providers.js';
import type { EngagementStore } from './engagement-store.js';
import type { PaymentService } from './payment-service.js';
import type { PdfService } from './pdf-service.js';
import type { PmStore } from './pm-store.js';
import type { NotificationStore, StoredEmailConfig, StoredWhatsappConfig } from './notification-store.js';
import { MetaWhatsAppProvider, type DecryptedWhatsappConfig, type WhatsAppProviderAdapter } from './whatsapp-provider.js';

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
  pdfLinkUrl?: string | null;
  fromNameOverride?: string;
  replyToOverride?: string;
  inReplyTo?: string;
  htmlVariableOverrides?: Record<string, string>;
  bypassThrottle?: boolean;
}

const CRITICAL_BYPASS_EVENTS = new Set<NotificationEventType>(['auth.password_reset', 'auth.staff_invite', 'portal.magic_link']);
const AUTOMATED_REMINDER_EVENTS = new Set<NotificationEventType>(['invoice.upcoming', 'invoice.overdue', 'contract.renewal_alert']);
const DOCUMENT_SEND_EVENTS = new Set<NotificationEventType>(['invoice.sent', 'estimate.sent', 'proposal.sent', 'credit_note.sent', 'contract.sent']);
const COUNTED_SEND_STATUSES: NotificationDeliveryStatus[] = ['queued', 'sent', 'delivered', 'read'];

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
        sendPdfDocuments: true,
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
    const saved = await this.store.upsertEmailConfig(workspaceId, {
      provider: input.provider,
      enabled: input.enabled,
      fromName: input.fromName,
      fromEmail: input.fromEmail,
      replyTo: input.replyTo ?? '',
      smtpHost: input.smtpHost ?? '',
      smtpPort: input.smtpPort ?? 587,
      smtpSecure: input.smtpSecure ?? false,
      smtpUser: input.smtpUser ?? '',
      smtpPassEnc: input.smtpPass ? encryptSecret(input.smtpPass, this.env.ENCRYPTION_KEY) : (existing?.smtpPassEnc ?? null),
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
    const saved = await this.store.upsertWhatsappConfig(workspaceId, {
      enabled: input.enabled,
      phoneNumberId: input.phoneNumberId,
      wabaId: input.wabaId,
      apiVersion: input.apiVersion ?? 'v21.0',
      defaultLanguage: input.defaultLanguage ?? 'en_US',
      sendPdfDocuments: input.sendPdfDocuments ?? true,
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

  async upsertTemplate(workspaceId: string, data: Omit<NotificationTemplateDto, 'id' | 'updatedAt'>): Promise<NotificationTemplateDto> {
    return this.store.upsertTemplate(workspaceId, {
      ...data,
      bodyHtml: data.bodyHtml ? sanitizeHtml(data.bodyHtml) : data.bodyHtml,
    });
  }

  async resetTemplate(workspaceId: string, eventType: NotificationEventType, channel: NotificationChannel): Promise<NotificationTemplateDto | null> {
    const seed = DEFAULT_NOTIFICATION_TEMPLATES.find(t => t.eventType === eventType && t.channel === channel);
    if (!seed) return null;
    return this.store.upsertTemplate(workspaceId, {
      ...seed,
      isActive: true,
    });
  }

  async resetAllTemplates(workspaceId: string): Promise<NotificationTemplateDto[]> {
    const out: NotificationTemplateDto[] = [];
    for (const seed of DEFAULT_NOTIFICATION_TEMPLATES) {
      out.push(await this.store.upsertTemplate(workspaceId, { ...seed, isActive: true }));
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
    },
  ): Promise<NotificationDeliveryLogDto> {
    const emailCfg = await this.getDecryptedEmailConfig(workspaceId);
    const providerName = emailCfg?.provider ?? 'smtp';
    const safeInnerHtml = sanitizeHtml(input.html);
    const wrappedHtml = await this.wrapBrandedEmail(workspaceId, {
      eventType: input.eventType,
      subject: input.subject,
      bodyHtml: safeInnerHtml,
      preheader: input.text.slice(0, 140),
    });
    const created = await this.store.createDeliveryLog({
      workspaceId,
      customerId: input.customerId ?? null,
      contactId: input.contactId ?? null,
      channel: 'email',
      provider: providerName,
      eventType: input.eventType,
      documentType: null,
      documentId: null,
      recipient: input.to.trim(),
      subject: input.subject,
      bodyPreview: input.text.slice(0, 260),
      status: 'queued',
      attachmentName: null,
      publicUrl: input.publicUrl ?? null,
      payloadJson: {
        to: input.to.trim(),
        subject: input.subject,
        html: wrappedHtml,
        text: input.text,
      },
      metadataJson: { eventType: input.eventType, transactional: true },
    });

    if (this.deps.queueDispatcher) {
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

    return this.executeEmailDelivery(workspaceId, created.dto.id, emailCfg);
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
      this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_SEND_STATUSES, since: startOfDay }),
      this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_SEND_STATUSES, since: startOfMonth }),
      this.store.countDeliveryLogs(workspaceId, { statuses: ['throttled', 'skipped'], since: last24h }),
      this.store.countDeliveryLogs(workspaceId, { statuses: ['throttled', 'skipped'], since: startOfMonth }),
    ]);
    return {
      emailSentLastHour,
      emailSentToday,
      whatsappSentToday,
      whatsappSentThisMonth,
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
  ): Promise<{ blocked: false } | { blocked: true; status: 'throttled' | 'skipped'; reason: string }> {
    if (input.bypassThrottle || CRITICAL_BYPASS_EVENTS.has(input.eventType)) {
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
      const [wsMonth, wsDay, recDay, recWeek] = await Promise.all([
        this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_SEND_STATUSES, since: startOfMonth }),
        this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', statuses: COUNTED_SEND_STATUSES, since: startOfDay }),
        this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', recipient, statuses: COUNTED_SEND_STATUSES, since: startOfDay }),
        this.store.countDeliveryLogs(workspaceId, { channel: 'whatsapp', recipient, statuses: COUNTED_SEND_STATUSES, since: sevenDaysAgo }),
      ]);
      if (wsMonth >= policy.whatsappMaxPerWorkspacePerMonth) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Workspace monthly WhatsApp API cap reached (${wsMonth}/${policy.whatsappMaxPerWorkspacePerMonth}).`,
        };
      }
      if (wsDay >= policy.whatsappMaxPerWorkspacePerDay) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Workspace daily WhatsApp cap reached (${wsDay}/${policy.whatsappMaxPerWorkspacePerDay}).`,
        };
      }
      if (recDay >= policy.whatsappMaxPerRecipientPerDay) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Recipient daily WhatsApp limit reached (${recDay}/${policy.whatsappMaxPerRecipientPerDay}) to prevent spam.`,
        };
      }
      if (recWeek >= policy.whatsappMaxPerRecipientPerWeek) {
        return {
          blocked: true,
          status: 'throttled',
          reason: `Recipient weekly WhatsApp limit reached (${recWeek}/${policy.whatsappMaxPerRecipientPerWeek}) to prevent spam.`,
        };
      }
      if (policy.whatsappCooldownMinutesSameEvent > 0) {
        const cooldownSince = new Date(now.getTime() - policy.whatsappCooldownMinutesSameEvent * 60_000);
        const recentSame = await this.store.countDeliveryLogs(workspaceId, {
          channel: 'whatsapp',
          recipient,
          eventType: input.eventType,
          ...(input.documentId ? { documentId: input.documentId } : {}),
          statuses: COUNTED_SEND_STATUSES,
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
      const recentDoc = await this.store.countDeliveryLogs(workspaceId, {
        channel,
        recipient,
        documentId: input.documentId,
        statuses: COUNTED_SEND_STATUSES,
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

  private async getDecryptedEmailConfig(workspaceId: string): Promise<DecryptedEmailConfig | null> {
    const row = await this.store.getEmailConfig(workspaceId);
    if (!row) return null;
    return {
      provider: row.provider,
      enabled: row.enabled,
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
      if (template && !template.isActive) continue;

      if (channel === 'email') {
        const to = input.recipientEmail?.trim();
        if (!to) continue;

        const emailCfg = await this.getDecryptedEmailConfig(input.workspaceId);
        const providerName = emailCfg?.provider ?? 'smtp';
        const subject = input.subjectOverride?.trim()
          ? input.subjectOverride.trim()
          : renderNotificationTemplate(template?.subject || `Update from ${this.env.APP_NAME}`, input.variables);
        const htmlVars = input.htmlVariableOverrides ? { ...input.variables, ...input.htmlVariableOverrides } : input.variables;
        const rawHtml = sanitizeHtml(renderNotificationTemplate(template?.bodyHtml || '<p>{{document_title}}</p>', htmlVars));
        const innerHtml = input.customMessage ? `<p>${escapeHtmlText(input.customMessage)}</p>${rawHtml}` : rawHtml;
        const rawText = renderNotificationTemplate(template?.bodyText || subject, input.variables);
        const text = input.customMessage ? `${input.customMessage}\n\n${rawText}` : rawText;

        const guard = await this.evaluatePolicyGuard(input.workspaceId, 'email', to, input, policy);
        if (guard.blocked) {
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
            bodyPreview: text.slice(0, 260),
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

        const html = await this.wrapBrandedEmail(input.workspaceId, {
          eventType: input.eventType,
          subject,
          bodyHtml: innerHtml,
          preheader: text.slice(0, 140),
        });
        const shouldAttach = input.attachPdf ?? template?.attachPdf ?? false;
        const attachment = shouldAttach ? input.attachment : null;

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
          bodyPreview: text.slice(0, 260),
          status: 'queued',
          attachmentName: attachment?.filename ?? null,
          publicUrl: input.publicUrl ?? null,
          payloadJson: {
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
          },
          metadataJson: { eventType: input.eventType },
        });

        if (this.deps.queueDispatcher) {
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
        const toPhone = input.recipientPhone?.trim();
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

        const shouldAttach = (input.attachPdf ?? template?.attachPdf ?? false) && Boolean(waCfg?.sendPdfDocuments ?? true);
        const attachment = shouldAttach ? input.attachment : null;

        const bodyParams = [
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
          subject: template?.whatsappTemplateName || input.eventType,
          bodyPreview: finalText.slice(0, 260),
          status: 'queued',
          attachmentName: attachment?.filename ?? null,
          publicUrl: input.publicUrl ?? null,
          payloadJson: {
            toPhone,
            templateName: template?.whatsappTemplateName || '',
            languageCode: template?.whatsappLanguage || waCfg?.defaultLanguage || 'en_US',
            ctaLabel: template?.whatsappCtaLabel || 'View Document',
            ctaUrl: input.publicUrl ?? undefined,
            bodyParams,
            fallbackText: finalText,
            pdfLinkUrl: input.pdfLinkUrl ?? undefined,
            attachmentFilename: attachment?.filename ?? null,
            attachmentBase64: attachment ? Buffer.from(attachment.content).toString('base64') : null,
          },
          metadataJson: {
            eventType: input.eventType,
            whatsappTemplateName: template?.whatsappTemplateName || '',
          },
        });

        if (this.deps.queueDispatcher) {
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

  async executeEmailDelivery(workspaceId: string, logId: string, preloadedCfg?: DecryptedEmailConfig | null): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (!rec) throw new NotificationError(404, 'LOG_NOT_FOUND', 'Delivery log not found');

    const cfg = preloadedCfg === undefined ? await this.getDecryptedEmailConfig(workspaceId) : preloadedCfg;
    const attempts = rec.dto.attempts + 1;

    if (!cfg || !cfg.enabled) {
      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'failed',
        attempts,
        errorMessage: 'Email provider is not enabled or configured in Settings → Email & WhatsApp',
        failedAt: new Date(),
      });
      return updated!.dto;
    }

    try {
      const transport = this.emailTransports.get(cfg.provider);
      const payload = rec.payload as {
        to: string;
        cc?: string[];
        bcc?: string[];
        subject: string;
        html: string;
        text: string;
        fromNameOverride?: string | null;
        replyToOverride?: string | null;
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

      const res = await transport.send(cfg, {
        fromName: payload.fromNameOverride || cfg.fromName,
        fromEmail: cfg.fromEmail,
        replyTo: payload.replyToOverride || cfg.replyTo || undefined,
        cc: payload.cc,
        bcc: payload.bcc,
        inReplyTo: payload.inReplyTo || undefined,
        references: payload.inReplyTo || undefined,
        to: payload.to,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
        attachments,
      });

      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'sent',
        provider: res.provider,
        providerMessageId: res.messageId,
        attempts,
        errorMessage: null,
        sentAt: new Date(),
      });
      return updated!.dto;
    } catch (err) {
      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'failed',
        attempts,
        errorMessage: err instanceof Error ? err.message : String(err),
        failedAt: new Date(),
      });
      return updated!.dto;
    }
  }

  async executeWhatsappDelivery(workspaceId: string, logId: string, preloadedCfg?: DecryptedWhatsappConfig | null): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (!rec) throw new NotificationError(404, 'LOG_NOT_FOUND', 'Delivery log not found');

    const cfg = preloadedCfg === undefined ? await this.getDecryptedWhatsappConfig(workspaceId) : preloadedCfg;
    const attempts = rec.dto.attempts + 1;

    if (!cfg || !cfg.enabled) {
      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'failed',
        attempts,
        errorMessage: 'Meta WhatsApp Cloud API is not enabled or configured in Settings → Email & WhatsApp',
        failedAt: new Date(),
      });
      return updated!.dto;
    }

    try {
      const payload = rec.payload as {
        toPhone: string;
        templateName: string;
        languageCode: string;
        ctaLabel?: string;
        ctaUrl?: string;
        bodyParams: string[];
        fallbackText: string;
        pdfLinkUrl?: string;
        attachmentFilename?: string | null;
        attachmentBase64?: string | null;
      };

      const res = await this.whatsappProvider.send(cfg, {
        toPhone: payload.toPhone,
        templateName: payload.templateName,
        languageCode: payload.languageCode || cfg.defaultLanguage,
        bodyParams: payload.bodyParams ?? [],
        ctaUrl: payload.ctaUrl,
        ctaLabel: payload.ctaLabel,
        fallbackText: payload.fallbackText,
        document:
          payload.attachmentFilename && (payload.attachmentBase64 || payload.pdfLinkUrl)
            ? {
                filename: payload.attachmentFilename,
                caption: `${payload.ctaLabel || 'Document'} — ${payload.attachmentFilename}`,
                linkUrl: payload.pdfLinkUrl,
                bytes: payload.attachmentBase64 ? new Uint8Array(Buffer.from(payload.attachmentBase64, 'base64')) : undefined,
              }
            : undefined,
      });

      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'sent',
        provider: 'meta_whatsapp',
        providerMessageId: res.messageId,
        attempts,
        errorMessage: null,
        sentAt: new Date(),
        metadataJson: res.documentMessageId ? { documentMessageId: res.documentMessageId } : undefined,
      });
      return updated!.dto;
    } catch (err) {
      const updated = await this.store.updateDeliveryLog(workspaceId, logId, {
        status: 'failed',
        attempts,
        errorMessage: err instanceof Error ? err.message : String(err),
        failedAt: new Date(),
      });
      return updated!.dto;
    }
  }

  async retryDelivery(workspaceId: string, logId: string): Promise<NotificationDeliveryLogDto> {
    const rec = await this.store.getDeliveryLog(workspaceId, logId);
    if (!rec) throw new NotificationError(404, 'LOG_NOT_FOUND', 'Delivery log not found');
    if (rec.dto.channel === 'email') {
      return this.executeEmailDelivery(workspaceId, logId);
    }
    return this.executeWhatsappDelivery(workspaceId, logId);
  }

  async sendTestNotification(
    workspaceId: string,
    input: { channel: NotificationChannel; recipient: string; eventType: NotificationEventType },
  ): Promise<NotificationDeliveryLogDto> {
    const boot = this.deps.pmStore ? await this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null) : null;
    const vars = getSampleNotificationVariables(boot?.workspace.name || this.env.APP_NAME);
    const logs = await this.dispatch({
      workspaceId,
      eventType: input.eventType,
      channels: [input.channel],
      recipientEmail: input.channel === 'email' ? input.recipient : undefined,
      recipientPhone: input.channel === 'whatsapp' ? input.recipient : undefined,
      publicUrl: vars.public_url,
      variables: vars,
      attachPdf: false,
      bypassThrottle: true,
    });
    if (!logs[0]) throw new NotificationError(400, 'DISPATCH_SKIPPED', 'Notification template is disabled or recipient is invalid');
    return logs[0];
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

    // Verify signature BEFORE processing events, matching the payload's phone_number_id when available
    const allConfigs = await this.store.listAllWhatsappConfigs();
    const payloadPhoneNumberIds = new Set<string>();
    const entries = (parsed as { entry?: Array<{ changes?: Array<{ value?: { metadata?: { phone_number_id?: string } } }> }> })?.entry ?? [];
    for (const entry of entries) {
      for (const ch of entry?.changes ?? []) {
        const pid = ch?.value?.metadata?.phone_number_id;
        if (pid) payloadPhoneNumberIds.add(pid);
      }
    }

    const matchingConfigs = payloadPhoneNumberIds.size > 0 ? allConfigs.filter(c => payloadPhoneNumberIds.has(c.phoneNumberId)) : allConfigs;
    const secretsToCheck = (matchingConfigs.length > 0 ? matchingConfigs : allConfigs).map(c => this.decryptSafe(c.appSecretEnc)).filter(Boolean);

    if (secretsToCheck.length > 0) {
      const valid = secretsToCheck.some(sec => this.whatsappProvider.verifyWebhookSignature(rawBody, signatureHeader, sec));
      if (!valid) {
        throw new NotificationError(401, 'INVALID_SIGNATURE', 'Invalid Meta WhatsApp webhook signature');
      }
    } else if (this.env.NODE_ENV === 'production') {
      throw new NotificationError(401, 'WEBHOOK_SECRET_MISSING', 'WhatsApp webhook app secret is not configured');
    }

    for (const evt of events) {
      const log = await this.store.findDeliveryLogByProviderMessageId(evt.providerMessageId);
      if (!log) continue;
      const ts = new Date(evt.timestampIso);
      const patch: Record<string, unknown> = { status: evt.status };
      if (evt.status === 'sent') patch.sentAt = ts;
      if (evt.status === 'delivered') patch.deliveredAt = ts;
      if (evt.status === 'read') patch.readAt = ts;
      if (evt.status === 'failed') {
        patch.failedAt = ts;
        patch.errorMessage = evt.errorMessage || 'WhatsApp delivery failed';
      }
      const updated = await this.store.updateDeliveryLog(log.workspaceId, log.dto.id, patch);
      if (updated) {
        updatedIds.push(updated.dto.id);
      }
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
    if (!invoice) return [];

    const channels = await this.resolveActiveChannels(workspaceId, opts?.channels);
    if (channels.length === 0) return [];

    const [recipient, workspaceName] = await Promise.all([
      this.resolveCustomerRecipients(workspaceId, invoice.customerId, opts?.recipientEmail, opts?.recipientPhone),
      this.getWorkspaceName(workspaceId),
    ]);

    const baseUrl = this.env.APP_URL.replace(/\/$/, '');
    const publicUrl = `${baseUrl}/p/invoice/${invoice.publicToken}`;
    const pdfLinkUrl = `${baseUrl}/api/v1/public/invoice/${invoice.publicToken}/pdf`;

    let attachment: EmailAttachment | null = null;
    if (this.deps.pdfService && opts?.attachPdf !== false) {
      try {
        const env = await this.deps.billingStore.getPublicDocumentRenderEnvelope('invoice', invoice.publicToken, baseUrl);
        if (env) {
          const pdf = await this.deps.pdfService.renderPdf(env);
          attachment = { filename: pdf.filename, contentType: 'application/pdf', content: pdf.bytes };
        }
      } catch {
        // Non-fatal if Gotenberg isn't reachable during notification dispatch
      }
    }

    return this.dispatch({
      workspaceId,
      eventType: opts?.eventType ?? 'invoice.sent',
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
      attachPdf: opts?.attachPdf,
      subjectOverride: opts?.subject,
      customMessage: opts?.customMessage,
      variables: {
        workspace_name: workspaceName,
        customer_name: recipient.customerName,
        contact_name: recipient.contactName,
        document_number: invoice.invoiceNumber,
        document_title: `Invoice ${invoice.invoiceNumber}`,
        amount_formatted: formatMoney(invoice.totalMinor, invoice.currency),
        balance_due_formatted: formatMoney(invoice.balanceDueMinor, invoice.currency),
        due_date: invoice.dueDate,
        public_url: publicUrl,
        days_overdue: opts?.daysOverdue ?? 0,
      },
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
        const env = await this.deps.paymentService.getReceiptRenderEnvelope(workspaceId, payment.id, baseUrl);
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
      `Payments Received: ${formatMoney(statement.paymentsMinor, statement.currency)}\n` +
      `Closing Balance Due: ${formatMoney(statement.closingBalanceMinor, statement.currency)}`;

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
    const [recipient, workspaceName] = await Promise.all([this.resolveCustomerRecipients(workspaceId, info.customerId), this.getWorkspaceName(workspaceId)]);
    const publicUrl = `${this.env.APP_URL.replace(/\/$/, '')}/portal`;
    return this.dispatch({
      workspaceId,
      eventType,
      channels: channels.filter(c => c === 'email'),
      customerId: info.customerId,
      contactId: info.contactId ?? recipient.contactId,
      recipientEmail: recipient.email,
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
        contact_name: recipient.contactName,
        ticket_number: info.ticketNumber,
        ticket_subject: info.ticketSubject,
        reply_body: info.replyBody ?? '',
        sla_tier: info.slaTier ?? 'Standard',
        public_url: publicUrl,
      },
    });
  }
}
