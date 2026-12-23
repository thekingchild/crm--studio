import { createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  DEFAULT_CAMPAIGN_AUDIENCE,
  ALL_GROUP,
  type CampaignListInput,
  hasCampaignContent,
  renderBrandedEmailHtml,
  renderCampaignTokens,
  resolveEmailLogoUrl,
  type CampaignAudienceFilterDto,
  type CampaignAudiencePreviewDto,
  type CampaignAudienceRecipientPreview,
  type CampaignLayoutStyle,
  type CampaignOverviewStatsDto,
  type CampaignSenderProfileDto,
  type CampaignTemplateDto,
  type CampaignUnsubscribeDto,
  type EmailCampaignDto,
  type EmailProviderType,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { sanitizeHtml } from '../lib/sanitize.js';
import { assertSafeHost } from '../lib/ssrf.js';
import type { BillingStore } from './billing-store.js';
import type { CampaignStore, CreateCampaignRecipientSeed, StoredCampaignSenderSecrets } from './campaign-store.js';
import type { CrmStore } from './crm-store.js';
import type { DecryptedEmailConfig, EmailTransportRegistry } from './email-providers.js';
import type { NotificationStore } from './notification-store.js';
import type { PmStore } from './pm-store.js';

export class CampaignError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface ResolvedAudienceResult {
  seeds: Array<CreateCampaignRecipientSeed & { source: 'customer' | 'contact' | 'lead' | 'manual' }>;
  suppressedCount: number;
  optedOutCount: number;
}

export class CampaignService {
  constructor(
    private readonly store: CampaignStore,
    private readonly env: Env,
    private readonly emailTransports: EmailTransportRegistry,
    private readonly deps: {
      crmStore: CrmStore;
      pmStore?: PmStore;
      billingStore?: BillingStore;
      notificationStore?: NotificationStore;
    },
  ) {}

  private encryptIfNonEmpty(val?: string | null): string | null | undefined {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    return encryptSecret(trimmed, this.env.ENCRYPTION_KEY);
  }

  private decryptSafe(cipher: string | null | undefined): string {
    if (!cipher) return '';
    try {
      return decryptSecret(cipher, this.env.ENCRYPTION_KEY);
    } catch {
      return '';
    }
  }

  private signClickUrl(token: string, url: string): string {
    return createHmac('sha256', this.env.ENCRYPTION_KEY).update(`${token}:${url}`).digest('hex').slice(0, 32);
  }

  private verifyClickSignature(token: string, url: string, sig: string): boolean {
    if (!sig || sig.length !== 32) return false;
    const expected = this.signClickUrl(token, url);
    try {
      return timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'));
    } catch {
      return false;
    }
  }

  private async assertSafeSmtpIfNeeded(
    provider: EmailProviderType,
    transportMode: 'dedicated' | 'workspace_default',
    smtpHost: string,
  ): Promise<string | undefined> {
    if (transportMode !== 'dedicated' || provider !== 'smtp') return undefined;
    if (!smtpHost.trim()) {
      throw new CampaignError(400, 'SMTP_HOST_REQUIRED', 'SMTP host is required for dedicated SMTP sender profiles');
    }
    try {
      return await assertSafeHost(smtpHost, { resolveDns: this.env.NODE_ENV !== 'test' });
    } catch (err) {
      throw new CampaignError(400, 'SSRF_BLOCKED', err instanceof Error ? err.message : 'SMTP host is not permitted');
    }
  }

  private async getWorkspaceBranding(workspaceId: string): Promise<{
    workspaceName: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
  }> {
    const [boot, billingBranding] = await Promise.all([
      this.deps.pmStore ? this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null) : Promise.resolve(null),
      this.deps.billingStore ? this.deps.billingStore.getBillingBranding(workspaceId).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      workspaceName: boot?.workspace.name || this.env.APP_NAME,
      brandColor: billingBranding?.brandColor || boot?.workspace.brandColor || '#4b5bd6',
      logoUrl: resolveEmailLogoUrl(billingBranding?.logoUrl, this.env.APP_URL),
      companyAddress: billingBranding?.companyAddress || '',
    };
  }

  private async resolveEmailConfigForSender(
    workspaceId: string,
    sender: StoredCampaignSenderSecrets | null,
  ): Promise<{ emailCfg: DecryptedEmailConfig; senderDto: CampaignSenderProfileDto | null }> {
    if (sender && !sender.dto.isActive) {
      throw new CampaignError(400, 'SENDER_INACTIVE', `Sender profile "${sender.dto.name}" is disabled`);
    }
    if (sender && sender.dto.transportMode === 'dedicated') {
      const smtpAddress = await this.assertSafeSmtpIfNeeded(sender.dto.provider, sender.dto.transportMode, sender.dto.smtpHost);
      return {
        senderDto: sender.dto,
        emailCfg: {
          provider: sender.dto.provider,
          enabled: true,
          fromName: sender.dto.fromName,
          fromEmail: sender.dto.fromEmail,
          replyTo: sender.dto.replyTo,
          smtpHost: sender.dto.smtpHost,
          smtpAddress,
          smtpPort: sender.dto.smtpPort,
          smtpSecure: sender.dto.smtpSecure,
          smtpUser: sender.dto.smtpUser,
          smtpPass: this.decryptSafe(sender.smtpPassEnc),
          apiKey: this.decryptSafe(sender.apiKeyEnc),
          sesRegion: sender.dto.sesRegion,
          sesAccessKeyId: sender.dto.sesAccessKeyId,
          sesSecretAccessKey: this.decryptSafe(sender.sesSecretAccessKeyEnc),
        },
      };
    }

    // Fallback or workspace_default: pull workspace email_provider_configs
    const wsCfg = this.deps.notificationStore ? await this.deps.notificationStore.getEmailConfig(workspaceId) : null;
    if (!wsCfg?.enabled) {
      throw new CampaignError(400, 'EMAIL_NOT_CONFIGURED', 'Select an active dedicated sender or enable the workspace email provider.');
    }
    const provider = wsCfg.provider as EmailProviderType;
    const smtpAddress = await this.assertSafeSmtpIfNeeded(provider, 'dedicated', wsCfg.smtpHost);
    return {
      senderDto: sender?.dto ?? null,
      emailCfg: {
        provider,
        enabled: wsCfg.enabled,
        fromName: sender?.dto.fromName || wsCfg.fromName,
        fromEmail: sender?.dto.fromEmail || wsCfg.fromEmail,
        replyTo: sender?.dto.replyTo || wsCfg.replyTo,
        smtpHost: wsCfg.smtpHost,
        smtpAddress,
        smtpPort: wsCfg.smtpPort,
        smtpSecure: wsCfg.smtpSecure,
        smtpUser: wsCfg.smtpUser,
        smtpPass: this.decryptSafe(wsCfg.smtpPassEnc),
        apiKey: this.decryptSafe(wsCfg.apiKeyEnc),
        sesRegion: wsCfg.sesRegion,
        sesAccessKeyId: wsCfg.sesAccessKeyId,
        sesSecretAccessKey: this.decryptSafe(wsCfg.sesSecretAccessKeyEnc),
      },
    };
  }

  // ---- Overview & Sender Profiles ----

  async getOverviewStats(workspaceId: string): Promise<CampaignOverviewStatsDto> {
    const [campaigns, senders, unsubs] = await Promise.all([
      this.store.listCampaigns(workspaceId),
      this.store.listSenderProfiles(workspaceId),
      this.store.listUnsubscribes(workspaceId),
    ]);
    const sentCampaigns = campaigns.filter(c => c.status === 'sent' || c.sentCount > 0);
    const totalEmailsSent = campaigns.reduce((sum, c) => sum + c.sentCount, 0);
    const totalUniqueOpens = campaigns.reduce((sum, c) => sum + c.uniqueOpenCount, 0);
    const totalUniqueClicks = campaigns.reduce((sum, c) => sum + c.uniqueClickCount, 0);
    return {
      totalCampaigns: campaigns.length,
      sentCampaigns: sentCampaigns.length,
      scheduledCampaigns: campaigns.filter(c => c.status === 'scheduled').length,
      totalEmailsSent,
      avgOpenRatePct: totalEmailsSent > 0 ? Math.round((totalUniqueOpens / totalEmailsSent) * 1000) / 10 : 0,
      avgClickRatePct: totalEmailsSent > 0 ? Math.round((totalUniqueClicks / totalEmailsSent) * 1000) / 10 : 0,
      suppressedCount: unsubs.length,
      activeSendersCount: senders.filter(s => s.isActive).length,
    };
  }

  listSenderProfiles(workspaceId: string): Promise<CampaignSenderProfileDto[]> {
    return this.store.listSenderProfiles(workspaceId);
  }

  async createSenderProfile(
    workspaceId: string,
    input: {
      name: string;
      isDefault: boolean;
      isActive: boolean;
      transportMode: 'dedicated' | 'workspace_default';
      provider: EmailProviderType;
      fromName: string;
      fromEmail: string;
      replyTo: string;
      smtpHost: string;
      smtpPort: number;
      smtpSecure: boolean;
      smtpUser: string;
      smtpPass?: string;
      apiKey?: string;
      sesRegion: string;
      sesAccessKeyId: string;
      sesSecretAccessKey?: string;
      dailyLimit: number;
      hourlyLimit: number;
      batchSize: number;
      throttleMs: number;
      companyAddress: string;
      unsubscribeFooterText: string;
      trackOpensDefault: boolean;
      trackClicksDefault: boolean;
    },
  ): Promise<CampaignSenderProfileDto> {
    if (input.transportMode === 'dedicated' && input.provider === 'smtp' && input.smtpHost.trim()) {
      await this.assertSafeSmtpIfNeeded(input.provider, input.transportMode, input.smtpHost);
    }
    return this.store.createSenderProfile(workspaceId, {
      name: input.name,
      isDefault: input.isDefault,
      isActive: input.isActive,
      transportMode: input.transportMode,
      provider: input.provider,
      fromName: input.fromName,
      fromEmail: input.fromEmail,
      replyTo: input.replyTo,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpUser: input.smtpUser,
      smtpPassEnc: this.encryptIfNonEmpty(input.smtpPass) ?? null,
      apiKeyEnc: this.encryptIfNonEmpty(input.apiKey) ?? null,
      sesRegion: input.sesRegion,
      sesAccessKeyId: input.sesAccessKeyId,
      sesSecretAccessKeyEnc: this.encryptIfNonEmpty(input.sesSecretAccessKey) ?? null,
      dailyLimit: input.dailyLimit,
      hourlyLimit: input.hourlyLimit,
      batchSize: input.batchSize,
      throttleMs: input.throttleMs,
      companyAddress: input.companyAddress,
      unsubscribeFooterText: input.unsubscribeFooterText,
      trackOpensDefault: input.trackOpensDefault,
      trackClicksDefault: input.trackClicksDefault,
    });
  }

  async updateSenderProfile(workspaceId: string, senderId: string, patch: Record<string, unknown>): Promise<CampaignSenderProfileDto | null> {
    const existing = await this.store.getSenderProfile(workspaceId, senderId);
    if (!existing) return null;
    const nextMode = (patch.transportMode as 'dedicated' | 'workspace_default' | undefined) ?? existing.dto.transportMode;
    const nextProvider = (patch.provider as EmailProviderType | undefined) ?? existing.dto.provider;
    const nextHost = (patch.smtpHost as string | undefined) ?? existing.dto.smtpHost;
    if (nextMode === 'dedicated' && nextProvider === 'smtp' && nextHost.trim()) {
      await this.assertSafeSmtpIfNeeded(nextProvider, nextMode, nextHost);
    }
    return this.store.updateSenderProfile(workspaceId, senderId, {
      ...(patch.name !== undefined ? { name: String(patch.name) } : {}),
      ...(patch.isDefault !== undefined ? { isDefault: Boolean(patch.isDefault) } : {}),
      ...(patch.isActive !== undefined ? { isActive: Boolean(patch.isActive) } : {}),
      ...(patch.transportMode !== undefined ? { transportMode: nextMode } : {}),
      ...(patch.provider !== undefined ? { provider: nextProvider } : {}),
      ...(patch.fromName !== undefined ? { fromName: String(patch.fromName) } : {}),
      ...(patch.fromEmail !== undefined ? { fromEmail: String(patch.fromEmail) } : {}),
      ...(patch.replyTo !== undefined ? { replyTo: String(patch.replyTo) } : {}),
      ...(patch.smtpHost !== undefined ? { smtpHost: String(patch.smtpHost) } : {}),
      ...(patch.smtpPort !== undefined ? { smtpPort: Number(patch.smtpPort) } : {}),
      ...(patch.smtpSecure !== undefined ? { smtpSecure: Boolean(patch.smtpSecure) } : {}),
      ...(patch.smtpUser !== undefined ? { smtpUser: String(patch.smtpUser) } : {}),
      ...(typeof patch.smtpPass === 'string' ? { smtpPassEnc: this.encryptIfNonEmpty(patch.smtpPass) } : {}),
      ...(typeof patch.apiKey === 'string' ? { apiKeyEnc: this.encryptIfNonEmpty(patch.apiKey) } : {}),
      ...(patch.sesRegion !== undefined ? { sesRegion: String(patch.sesRegion) } : {}),
      ...(patch.sesAccessKeyId !== undefined ? { sesAccessKeyId: String(patch.sesAccessKeyId) } : {}),
      ...(typeof patch.sesSecretAccessKey === 'string' ? { sesSecretAccessKeyEnc: this.encryptIfNonEmpty(patch.sesSecretAccessKey) } : {}),
      ...(patch.dailyLimit !== undefined ? { dailyLimit: Number(patch.dailyLimit) } : {}),
      ...(patch.hourlyLimit !== undefined ? { hourlyLimit: Number(patch.hourlyLimit) } : {}),
      ...(patch.batchSize !== undefined ? { batchSize: Number(patch.batchSize) } : {}),
      ...(patch.throttleMs !== undefined ? { throttleMs: Number(patch.throttleMs) } : {}),
      ...(patch.companyAddress !== undefined ? { companyAddress: String(patch.companyAddress) } : {}),
      ...(patch.unsubscribeFooterText !== undefined ? { unsubscribeFooterText: String(patch.unsubscribeFooterText) } : {}),
      ...(patch.trackOpensDefault !== undefined ? { trackOpensDefault: Boolean(patch.trackOpensDefault) } : {}),
      ...(patch.trackClicksDefault !== undefined ? { trackClicksDefault: Boolean(patch.trackClicksDefault) } : {}),
    });
  }

  deleteSenderProfile(workspaceId: string, senderId: string): Promise<boolean> {
    return this.store.deleteSenderProfile(workspaceId, senderId);
  }

  async testSenderProfile(
    workspaceId: string,
    senderId: string,
    input: {
      toEmail: string;
      smtpHost?: string;
      smtpPort?: number;
      smtpSecure?: boolean;
      smtpUser?: string;
      smtpPass?: string;
      apiKey?: string;
      sesRegion?: string;
      sesAccessKeyId?: string;
      sesSecretAccessKey?: string;
      fromName?: string;
      fromEmail?: string;
      replyTo?: string;
      provider?: EmailProviderType;
      transportMode?: 'dedicated' | 'workspace_default';
    },
  ): Promise<{ ok: boolean; provider: EmailProviderType; messageId?: string; error?: string }> {
    const stored = await this.store.getSenderProfile(workspaceId, senderId);
    if (!stored) throw new CampaignError(404, 'SENDER_NOT_FOUND', 'Campaign sender profile not found');

    // Prevent credential exfiltration: if connection target (host/port/user/provider/mode) is overridden, do not reuse stored secrets
    const targetOverridden =
      (input.smtpHost !== undefined && input.smtpHost !== stored.dto.smtpHost) ||
      (input.smtpPort !== undefined && input.smtpPort !== stored.dto.smtpPort) ||
      (input.smtpUser !== undefined && input.smtpUser !== stored.dto.smtpUser) ||
      (input.provider !== undefined && input.provider !== stored.dto.provider) ||
      (input.transportMode !== undefined && input.transportMode !== stored.dto.transportMode);

    let cfg: DecryptedEmailConfig;
    const effectiveMode = input.transportMode ?? stored.dto.transportMode;
    const effectiveProvider = input.provider ?? stored.dto.provider;

    if (effectiveMode === 'workspace_default' && !targetOverridden) {
      const resolved = await this.resolveEmailConfigForSender(workspaceId, stored);
      cfg = {
        ...resolved.emailCfg,
        fromName: input.fromName ?? resolved.emailCfg.fromName,
        fromEmail: input.fromEmail ?? resolved.emailCfg.fromEmail,
        replyTo: input.replyTo ?? resolved.emailCfg.replyTo,
      };
    } else {
      const host = input.smtpHost ?? stored.dto.smtpHost;
      const smtpAddress = await this.assertSafeSmtpIfNeeded(effectiveProvider, 'dedicated', host);
      cfg = {
        provider: effectiveProvider,
        enabled: true,
        fromName: input.fromName ?? stored.dto.fromName,
        fromEmail: input.fromEmail ?? stored.dto.fromEmail,
        replyTo: input.replyTo ?? stored.dto.replyTo,
        smtpHost: host,
        smtpAddress,
        smtpPort: input.smtpPort ?? stored.dto.smtpPort,
        smtpSecure: input.smtpSecure ?? stored.dto.smtpSecure,
        smtpUser: input.smtpUser ?? stored.dto.smtpUser,
        smtpPass: input.smtpPass !== undefined ? input.smtpPass : targetOverridden ? '' : this.decryptSafe(stored.smtpPassEnc),
        apiKey: input.apiKey !== undefined ? input.apiKey : targetOverridden ? '' : this.decryptSafe(stored.apiKeyEnc),
        sesRegion: input.sesRegion ?? stored.dto.sesRegion,
        sesAccessKeyId: input.sesAccessKeyId ?? stored.dto.sesAccessKeyId,
        sesSecretAccessKey:
          input.sesSecretAccessKey !== undefined ? input.sesSecretAccessKey : targetOverridden ? '' : this.decryptSafe(stored.sesSecretAccessKeyEnc),
      };
    }

    const branding = await this.getWorkspaceBranding(workspaceId);
    const html = renderBrandedEmailHtml({
      workspaceName: branding.workspaceName,
      brandColor: branding.brandColor,
      logoUrl: branding.logoUrl,
      companyAddress: stored.dto.companyAddress || branding.companyAddress,
      headline: `Campaign sender verification`,
      showHeadline: false,
      layoutStyle: 'simple',
      bodyHtml: `<p style="margin:0 0 16px;">Hi there,</p><p style="margin:0 0 16px;">This is a test email from your campaign sender profile <strong>${stored.dto.name.replace(/</g, '&lt;')}</strong> (${cfg.fromEmail.replace(/</g, '&lt;')}) via <strong>${cfg.provider.toUpperCase()}</strong>.</p><p style="margin:0;">Your sending configuration is ready to deliver campaigns.</p>`,
      footerNote: stored.dto.unsubscribeFooterText || `Sent by ${branding.workspaceName}.`,
    });

    try {
      const res = await this.emailTransports.get(cfg.provider).send(cfg, {
        fromName: cfg.fromName,
        fromEmail: cfg.fromEmail,
        replyTo: cfg.replyTo || undefined,
        to: input.toEmail,
        subject: `[Test] ${stored.dto.name} — ${branding.workspaceName} Campaigns`,
        html,
        text: `Test email from campaign sender "${stored.dto.name}" (${cfg.fromEmail}).`,
      });
      await this.store.updateSenderProfile(workspaceId, senderId, {
        lastTestedAt: new Date().toISOString(),
        lastTestStatus: 'ok',
        lastTestError: null,
      });
      return { ok: true, provider: cfg.provider, messageId: res.messageId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to deliver test email';
      await this.store.updateSenderProfile(workspaceId, senderId, {
        lastTestedAt: new Date().toISOString(),
        lastTestStatus: 'failed',
        lastTestError: msg,
      });
      return { ok: false, provider: cfg.provider, error: msg };
    }
  }

  // ---- Templates & Unsubscribes ----

  async lists(ws: string) {
    return [{ id: ALL_GROUP.id, name: ALL_GROUP.name, audience: DEFAULT_CAMPAIGN_AUDIENCE }, ...(await this.store.lists(ws))];
  }
  async addList(ws: string, input: CampaignListInput) {
    const groups = new Set((await this.deps.crmStore.listCustomerGroups(ws)).map(g => g.id));
    if (input.audience.customerGroupIds.some(id => !groups.has(id))) throw new CampaignError(400, 'INVALID_GROUP', 'Unknown customer group');
    if (input.audience.source === 'manual' && !input.audience.manualEmails.length) throw new CampaignError(400, 'EMPTY_LIST', 'Add at least one address');
    const list = await this.store.addList(ws, input);
    if (!list) throw new CampaignError(409, 'DUPLICATE_LIST', 'List name already exists');
    return list;
  }
  deleteList(ws: string, id: string) {
    return this.store.deleteList(ws, id);
  }
  listTemplates(workspaceId: string): Promise<CampaignTemplateDto[]> {
    return this.store.listTemplates(workspaceId);
  }

  createTemplate(
    workspaceId: string,
    input: {
      name: string;
      category: string;
      description: string;
      subject: string;
      previewText: string;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
    },
  ): Promise<CampaignTemplateDto> {
    return this.store.createTemplate(workspaceId, {
      ...input,
      bodyHtml: sanitizeHtml(input.bodyHtml),
    });
  }

  updateTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{
      name: string;
      category: string;
      description: string;
      subject: string;
      previewText: string;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
    }>,
  ): Promise<CampaignTemplateDto | null> {
    return this.store.updateTemplate(workspaceId, templateId, {
      ...patch,
      ...(patch.bodyHtml !== undefined ? { bodyHtml: sanitizeHtml(patch.bodyHtml) } : {}),
    });
  }

  deleteTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    return this.store.deleteTemplate(workspaceId, templateId);
  }

  listUnsubscribes(workspaceId: string): Promise<CampaignUnsubscribeDto[]> {
    return this.store.listUnsubscribes(workspaceId);
  }

  addUnsubscribe(workspaceId: string, input: { email: string; reason: string }): Promise<CampaignUnsubscribeDto> {
    return this.store.addUnsubscribe(workspaceId, {
      email: input.email,
      reason: input.reason || 'Manual suppression',
      source: 'manual',
    });
  }

  removeUnsubscribe(workspaceId: string, id: string): Promise<boolean> {
    return this.store.removeUnsubscribe(workspaceId, id);
  }

  // ---- Audience Segmentation ----

  private async campaignSender(workspaceId: string, senderProfileId: string | null): Promise<StoredCampaignSenderSecrets | null> {
    if (!senderProfileId) return this.store.getDefaultSenderProfile(workspaceId);
    const sender = await this.store.getSenderProfile(workspaceId, senderProfileId);
    if (!sender) throw new CampaignError(400, 'SENDER_NOT_FOUND', 'Select a sender profile from this workspace.');
    return sender;
  }

  private audienceReviewToken(workspaceId: string, recipients: ReadonlyArray<{ email: string }>): string {
    const emails = recipients.map(recipient => recipient.email).sort();
    return createHmac('sha256', this.env.ENCRYPTION_KEY)
      .update(JSON.stringify([workspaceId, emails]))
      .digest('hex');
  }

  private checkAudienceReview(workspaceId: string, recipients: ReadonlyArray<{ email: string }>, token?: string) {
    if (token && token !== this.audienceReviewToken(workspaceId, recipients)) {
      throw new CampaignError(409, 'AUDIENCE_CHANGED', 'The eligible audience changed. Refresh the audience and review it before dispatching.');
    }
  }

  private requireContent(html: string, text = '') {
    if (!hasCampaignContent(html, text)) throw new CampaignError(400, 'EMPTY_CONTENT', 'Write a message or add an image before saving or sending.');
  }

  private async resolveAudience(workspaceId: string, filter: CampaignAudienceFilterDto): Promise<ResolvedAudienceResult> {
    const usesCustomers = filter.source === 'customers' || filter.source === 'customers_and_leads';
    const [customers, pipeline, suppressedSet, contacts] = await Promise.all([
      filter.source === 'customers' || filter.source === 'customers_and_leads' ? this.deps.crmStore.listCustomers(workspaceId) : Promise.resolve([]),
      filter.source === 'leads' || filter.source === 'customers_and_leads' ? this.deps.crmStore.getPipelineBootstrap(workspaceId) : Promise.resolve(null),
      this.store.getSuppressedEmailSet(workspaceId),
      filter.onlyEmailOptIn || (usesCustomers && filter.includeContacts) ? this.deps.crmStore.listCampaignContacts(workspaceId) : Promise.resolve([]),
    ]);
    const optedOutEmails = new Set(contacts.filter(contact => !contact.emailOptIn).map(contact => contact.email.trim().toLowerCase()));

    const seen = new Set<string>();
    const seeds: ResolvedAudienceResult['seeds'] = [];
    let suppressedCount = 0;
    let optedOutCount = 0;

    const pushCandidate = (cand: {
      email: string;
      name: string;
      companyName: string;
      customerId?: string | null;
      contactId?: string | null;
      leadId?: string | null;
      source: 'customer' | 'contact' | 'lead' | 'manual';
    }) => {
      const email = cand.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
      if (seen.has(email)) return;
      seen.add(email);
      if (filter.onlyEmailOptIn && optedOutEmails.has(email)) {
        optedOutCount += 1;
        return;
      }
      if (suppressedSet.has(email)) {
        suppressedCount += 1;
        return;
      }
      seeds.push({
        email,
        name: cand.name.trim() || email.split('@')[0] || 'there',
        companyName: cand.companyName.trim() || 'your team',
        customerId: cand.customerId ?? null,
        contactId: cand.contactId ?? null,
        leadId: cand.leadId ?? null,
        source: cand.source,
      });
    };

    if (filter.source === 'customers' || filter.source === 'customers_and_leads') {
      const typeFilter = new Set(filter.customerTypes ?? []);
      const statusFilter = new Set(filter.customerStatuses ?? []);
      const groupFilter = new Set(filter.customerGroupIds ?? []);
      const matchedCusts = customers.filter(c => {
        if (typeFilter.size > 0 && !typeFilter.has(c.type)) return false;
        if (statusFilter.size > 0 && !statusFilter.has(c.status)) return false;
        if (groupFilter.size > 0 && !(c.groupIds ?? [ALL_GROUP.id, c.groupId]).some(id => id && groupFilter.has(id))) return false;
        return true;
      });

      const contactsByCust = new Map<string, typeof contacts>();
      for (const contact of contacts) {
        const group = contactsByCust.get(contact.customerId);
        if (group) group.push(contact);
        else contactsByCust.set(contact.customerId, [contact]);
      }

      for (const cust of matchedCusts) {
        const custContacts = contactsByCust.get(cust.id) ?? [];
        if (filter.includeContacts) {
          for (const ct of custContacts) {
            pushCandidate({
              email: ct.email,
              name: `${ct.firstName} ${ct.lastName}`.trim() || cust.companyName,
              companyName: cust.companyName,
              customerId: cust.id,
              contactId: ct.id,
              source: 'contact',
            });
          }
        }
        if (filter.includeCustomerEmail && cust.email) {
          pushCandidate({
            email: cust.email,
            name: cust.companyName,
            companyName: cust.companyName,
            customerId: cust.id,
            source: 'customer',
          });
        }
      }
    }

    if ((filter.source === 'leads' || filter.source === 'customers_and_leads') && pipeline) {
      const stageFilter = new Set(filter.leadStageIds ?? []);
      const leadStatusFilter = new Set(filter.leadStatuses ?? []);
      for (const lead of pipeline.leads) {
        if (stageFilter.size > 0 && !stageFilter.has(lead.stageId)) continue;
        if (leadStatusFilter.size > 0 && !leadStatusFilter.has(lead.status)) continue;
        if (!lead.email) continue;
        pushCandidate({
          email: lead.email,
          name: lead.name,
          companyName: lead.company || lead.name,
          leadId: lead.id,
          source: 'lead',
        });
      }
    }

    for (const rawEmail of filter.manualEmails ?? []) {
      pushCandidate({
        email: rawEmail,
        name: rawEmail.split('@')[0] || 'there',
        companyName: '',
        source: 'manual',
      });
    }

    return { seeds, suppressedCount, optedOutCount };
  }

  async previewAudience(workspaceId: string, filter: CampaignAudienceFilterDto): Promise<CampaignAudiencePreviewDto> {
    const resolved = await this.resolveAudience(workspaceId, filter);
    const deliverableCount = resolved.seeds.length;
    const sample: CampaignAudienceRecipientPreview[] = resolved.seeds.slice(0, 12).map(s => ({
      email: s.email,
      name: s.name,
      companyName: s.companyName,
      source: s.source,
    }));
    return {
      totalMatched: deliverableCount + resolved.suppressedCount + resolved.optedOutCount,
      suppressedCount: resolved.suppressedCount,
      optedOutCount: resolved.optedOutCount,
      deliverableCount,
      reviewToken: this.audienceReviewToken(workspaceId, resolved.seeds),
      sample,
    };
  }

  // ---- Campaign CRUD & Lifecycle ----

  listCampaigns(workspaceId: string, filter?: { status?: string }): Promise<EmailCampaignDto[]> {
    return this.store.listCampaigns(workspaceId, filter);
  }

  async getCampaignDetail(workspaceId: string, campaignId: string) {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) return null;
    const recipients = await this.store.listCampaignRecipients(workspaceId, campaignId);
    const linkCounts = new Map<string, number>();
    for (const r of recipients) {
      for (const url of r.clickedUrls) {
        linkCounts.set(url, (linkCounts.get(url) ?? 0) + 1);
      }
    }
    const topLinks = Array.from(linkCounts.entries())
      .map(([url, clicks]) => ({ url, clicks }))
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 10);

    return {
      campaign,
      recipients: recipients.map(({ trackingToken: _t, ...dto }) => dto),
      topLinks,
    };
  }

  async createCampaign(
    workspaceId: string,
    actorId: string | null,
    input: {
      name: string;
      subject: string;
      previewText: string;
      senderProfileId?: string | null;
      templateId?: string | null;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
      audience: CampaignAudienceFilterDto;
      trackOpens: boolean;
      trackClicks: boolean;
    },
  ): Promise<EmailCampaignDto> {
    const sender = await this.campaignSender(workspaceId, input.senderProfileId ?? null);
    if (input.templateId && !(await this.store.getTemplate(workspaceId, input.templateId))) {
      throw new CampaignError(400, 'TEMPLATE_NOT_FOUND', 'Select a template from this workspace.');
    }
    const bodyHtml = sanitizeHtml(input.bodyHtml);
    this.requireContent(bodyHtml, input.bodyText);
    return this.store.createCampaign(workspaceId, actorId, {
      name: input.name,
      subject: input.subject,
      previewText: input.previewText,
      senderProfileId: sender?.dto.id ?? null,
      templateId: input.templateId ?? null,
      bodyHtml,
      bodyText: input.bodyText,
      layoutStyle: input.layoutStyle,
      audience: input.audience ?? DEFAULT_CAMPAIGN_AUDIENCE,
      trackOpens: input.trackOpens,
      trackClicks: input.trackClicks,
    });
  }

  async updateCampaign(workspaceId: string, campaignId: string, patch: Record<string, unknown>): Promise<EmailCampaignDto | null> {
    const existing = await this.store.getCampaign(workspaceId, campaignId);
    if (!existing) return null;
    if (existing.startedAt || !['draft', 'paused', 'scheduled'].includes(existing.status)) {
      throw new CampaignError(409, 'CAMPAIGN_LOCKED', `Campaign in "${existing.status}" status cannot be edited`);
    }
    if (typeof patch.senderProfileId === 'string') await this.campaignSender(workspaceId, patch.senderProfileId);
    if (typeof patch.templateId === 'string' && !(await this.store.getTemplate(workspaceId, patch.templateId))) {
      throw new CampaignError(400, 'TEMPLATE_NOT_FOUND', 'Select a template from this workspace.');
    }
    const bodyHtml = patch.bodyHtml === undefined ? existing.bodyHtml : sanitizeHtml(String(patch.bodyHtml));
    if (patch.bodyHtml !== undefined || patch.bodyText !== undefined) this.requireContent(bodyHtml, String(patch.bodyText ?? existing.bodyText));
    const clearSchedule = existing.status === 'scheduled' || existing.status === 'paused';
    const updated = await this.store.updateCampaign(
      workspaceId,
      campaignId,
      {
        ...(patch.name !== undefined ? { name: String(patch.name) } : {}),
        ...(patch.subject !== undefined ? { subject: String(patch.subject) } : {}),
        ...(patch.previewText !== undefined ? { previewText: String(patch.previewText) } : {}),
        ...(patch.senderProfileId !== undefined ? { senderProfileId: patch.senderProfileId as string | null } : {}),
        ...(patch.templateId !== undefined ? { templateId: patch.templateId as string | null } : {}),
        ...(patch.bodyHtml !== undefined ? { bodyHtml } : {}),
        ...(patch.bodyText !== undefined ? { bodyText: String(patch.bodyText) } : {}),
        ...(patch.layoutStyle !== undefined ? { layoutStyle: patch.layoutStyle as CampaignLayoutStyle } : {}),
        ...(patch.audience !== undefined ? { audience: patch.audience as CampaignAudienceFilterDto } : {}),
        ...(patch.trackOpens !== undefined ? { trackOpens: Boolean(patch.trackOpens) } : {}),
        ...(patch.trackClicks !== undefined ? { trackClicks: Boolean(patch.trackClicks) } : {}),
        ...(clearSchedule ? { status: 'draft', scheduledAt: null, pausedAt: null, totalRecipients: 0 } : {}),
      },
      { expected: existing, ...(clearSchedule ? { recipientSeeds: [] } : {}) },
    );
    if (!updated) throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign changed. Reopen it to edit the latest draft.');
    return updated;
  }

  async deleteCampaign(workspaceId: string, campaignId: string): Promise<boolean> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (campaign?.status === 'sending') {
      throw new CampaignError(409, 'CAMPAIGN_LOCKED', 'Pause or cancel the campaign before deleting it.');
    }
    return this.store.deleteCampaign(workspaceId, campaignId);
  }

  async duplicateCampaign(workspaceId: string, campaignId: string, actorId: string | null): Promise<EmailCampaignDto> {
    const src = await this.store.getCampaign(workspaceId, campaignId);
    if (!src) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    return this.store.createCampaign(workspaceId, actorId, {
      name: `${src.name} (Copy)`,
      subject: src.subject,
      previewText: src.previewText,
      senderProfileId: src.senderProfileId,
      templateId: src.templateId,
      bodyHtml: src.bodyHtml,
      bodyText: src.bodyText,
      layoutStyle: src.layoutStyle,
      audience: src.audience,
      trackOpens: src.trackOpens,
      trackClicks: src.trackClicks,
    });
  }

  private renderCampaignEmailForRecipient(opts: {
    workspaceName: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
    unsubscribeFooterText: string;
    subject: string;
    previewText: string;
    bodyHtml: string;
    bodyText: string;
    layoutStyle: CampaignLayoutStyle;
    recipient: { name: string; companyName: string; email: string };
    trackingToken?: string;
    trackOpens: boolean;
    trackClicks: boolean;
  }): { subject: string; html: string; text: string; unsubscribeUrl?: string } {
    const baseUrl = this.env.APP_URL.replace(/\/+$/, '');
    const firstName = opts.recipient.name.trim().split(/\s+/)[0] || opts.recipient.name || 'there';
    const unsubscribeUrl = opts.trackingToken
      ? `${baseUrl}/api/v1/public/campaigns/unsubscribe/${encodeURIComponent(opts.trackingToken)}`
      : `${baseUrl}/unsubscribe-preview`;

    const vars: Record<string, string> = {
      first_name: firstName,
      name: opts.recipient.name || firstName,
      company: opts.recipient.companyName || 'your team',
      email: opts.recipient.email,
      workspace_name: opts.workspaceName,
      unsubscribe_url: unsubscribeUrl,
    };

    const subject = renderCampaignTokens(opts.subject, vars);
    const preheader = renderCampaignTokens(opts.previewText || subject, vars);
    let innerHtml = sanitizeHtml(renderCampaignTokens(opts.bodyHtml, vars, { escapeHtml: true }));

    if (opts.trackClicks && opts.trackingToken) {
      const token = opts.trackingToken;
      innerHtml = innerHtml.replace(/<a\b([^>]*?)\bhref=(["'])(https?:\/\/[^"']+)\2([^>]*)>/gi, (full, pre, quote, url, post) => {
        if (url === unsubscribeUrl || url.includes('/api/v1/public/campaigns/unsubscribe/')) return full;
        const sig = this.signClickUrl(token, url);
        const tracked = `${baseUrl}/api/v1/public/campaigns/c/${encodeURIComponent(token)}?u=${encodeURIComponent(url)}&s=${sig}`;
        return `<a${pre}href=${quote}${tracked}${quote}${post}>`;
      });
    }

    let html = renderBrandedEmailHtml({
      workspaceName: opts.workspaceName,
      brandColor: opts.brandColor,
      logoUrl: opts.logoUrl,
      companyAddress: opts.companyAddress,
      preheader,
      headline: subject,
      showHeadline: false,
      layoutStyle: opts.layoutStyle,
      bodyHtml: innerHtml,
      unsubscribeUrl,
      unsubscribeNote: opts.unsubscribeFooterText,
    });

    if (opts.trackOpens && opts.trackingToken) {
      const pixel = `<img src="${baseUrl}/api/v1/public/campaigns/o/${encodeURIComponent(opts.trackingToken)}" alt="" width="1" height="1" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
      html = html.includes('</body>') ? html.replace('</body>', `${pixel}</body>`) : `${html}${pixel}`;
    }

    const plainFallback = innerHtml
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const text = renderCampaignTokens(opts.bodyText || plainFallback, vars);

    return { subject, html, text, unsubscribeUrl: opts.trackingToken ? unsubscribeUrl : undefined };
  }

  async previewCampaign(
    workspaceId: string,
    campaignId: string | null,
    overrides?: {
      subject?: string;
      previewText?: string;
      bodyHtml?: string;
      layoutStyle?: CampaignLayoutStyle;
      senderProfileId?: string | null;
      sampleRecipient?: { name: string; companyName: string; email: string };
    },
  ): Promise<{ subject: string; html: string }> {
    const existing = campaignId ? await this.store.getCampaign(workspaceId, campaignId) : null;
    const senderId = overrides?.senderProfileId !== undefined ? overrides.senderProfileId : (existing?.senderProfileId ?? null);
    const sender = await this.campaignSender(workspaceId, senderId);
    const branding = await this.getWorkspaceBranding(workspaceId);
    const rendered = this.renderCampaignEmailForRecipient({
      workspaceName: branding.workspaceName,
      brandColor: branding.brandColor,
      logoUrl: branding.logoUrl,
      companyAddress: sender?.dto.companyAddress || branding.companyAddress,
      unsubscribeFooterText: sender?.dto.unsubscribeFooterText || 'You are receiving this email because you are a valued contact.',
      subject: overrides?.subject || existing?.subject || 'Campaign Preview',
      previewText: overrides?.previewText ?? existing?.previewText ?? '',
      bodyHtml: overrides?.bodyHtml || existing?.bodyHtml || '<p>Hi {{first_name}},</p>',
      bodyText: existing?.bodyText ?? '',
      layoutStyle: overrides?.layoutStyle ?? existing?.layoutStyle ?? 'simple',
      recipient: overrides?.sampleRecipient ?? { name: 'Sample Recipient', companyName: 'Example Company', email: 'recipient@example.test' },
      trackOpens: false,
      trackClicks: false,
    });
    return { subject: rendered.subject, html: rendered.html };
  }

  async sendTestEmail(workspaceId: string, campaignId: string, toEmail: string): Promise<{ ok: boolean; messageId?: string; error?: string }> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    this.requireContent(campaign.bodyHtml, campaign.bodyText);
    const sender = await this.campaignSender(workspaceId, campaign.senderProfileId);
    const { emailCfg, senderDto } = await this.resolveEmailConfigForSender(workspaceId, sender);
    const branding = await this.getWorkspaceBranding(workspaceId);
    const rendered = this.renderCampaignEmailForRecipient({
      workspaceName: branding.workspaceName,
      brandColor: branding.brandColor,
      logoUrl: branding.logoUrl,
      companyAddress: senderDto?.companyAddress || branding.companyAddress,
      unsubscribeFooterText: senderDto?.unsubscribeFooterText || 'You are receiving this email because you are a valued contact.',
      subject: `[Test] ${campaign.subject}`,
      previewText: campaign.previewText,
      bodyHtml: campaign.bodyHtml,
      bodyText: campaign.bodyText,
      layoutStyle: campaign.layoutStyle,
      recipient: { name: 'Femi Adeyemi', companyName: 'Sample Client Ltd', email: toEmail },
      trackOpens: false,
      trackClicks: false,
    });
    const res = await this.emailTransports.get(emailCfg.provider).send(emailCfg, {
      fromName: emailCfg.fromName,
      fromEmail: emailCfg.fromEmail,
      replyTo: emailCfg.replyTo || undefined,
      to: toEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });
    return { ok: true, messageId: res.messageId };
  }

  async dispatchReadiness(workspaceId: string, senderId: string | null) {
    const sender = await this.campaignSender(workspaceId, senderId);
    const { emailCfg } = await this.resolveEmailConfigForSender(workspaceId, sender);
    return { fromName: emailCfg.fromName, fromEmail: emailCfg.fromEmail, replyTo: emailCfg.replyTo };
  }

  async scheduleCampaign(workspaceId: string, campaignId: string, scheduledAt: string, reviewToken?: string): Promise<EmailCampaignDto> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    if (campaign.startedAt || !['draft', 'paused', 'scheduled'].includes(campaign.status)) {
      throw new CampaignError(409, 'CAMPAIGN_LOCKED', `Cannot schedule campaign in "${campaign.status}" status`);
    }
    if (!Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) <= Date.now()) {
      throw new CampaignError(400, 'SCHEDULE_IN_PAST', 'Choose a time in the future.');
    }
    this.requireContent(campaign.bodyHtml, campaign.bodyText);
    const sender = await this.campaignSender(workspaceId, campaign.senderProfileId);
    await this.resolveEmailConfigForSender(workspaceId, sender);
    const { seeds } = await this.resolveAudience(workspaceId, campaign.audience);
    this.checkAudienceReview(workspaceId, seeds, reviewToken);
    if (!seeds.length) throw new CampaignError(400, 'EMPTY_AUDIENCE', 'No eligible recipients matched the selected audience.');
    const updated = await this.store.updateCampaign(
      workspaceId,
      campaignId,
      {
        status: 'scheduled',
        senderProfileId: sender?.dto.id ?? null,
        scheduledAt,
        pausedAt: null,
        totalRecipients: seeds.length,
      },
      { expected: campaign, recipientSeeds: seeds },
    );
    if (!updated) throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign changed. Reopen it before scheduling.');
    return updated;
  }

  async pauseCampaign(workspaceId: string, campaignId: string): Promise<EmailCampaignDto> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    if (!['sending', 'scheduled'].includes(campaign.status)) {
      throw new CampaignError(409, 'INVALID_TRANSITION', `Cannot pause campaign in "${campaign.status}" status`);
    }
    // While an attempt is in flight, keep the dispatch claim until the sending loop acknowledges the pause.
    const updated = await this.store.updateCampaign(
      workspaceId,
      campaignId,
      {
        status: campaign.status === 'scheduled' ? 'paused' : 'sending',
        pausedAt: new Date().toISOString(),
      },
      { expected: campaign },
    );
    if (!updated) throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign changed before it could be paused.');
    return updated;
  }

  async cancelCampaign(workspaceId: string, campaignId: string): Promise<EmailCampaignDto> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    if (!['scheduled', 'paused', 'sending'].includes(campaign.status)) {
      throw new CampaignError(409, 'INVALID_TRANSITION', `Cannot cancel campaign in "${campaign.status}" status`);
    }
    const updated = await this.store.updateCampaign(workspaceId, campaignId, { status: 'cancelled' }, { expected: campaign });
    if (!updated) throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign changed before it could be cancelled.');
    return updated;
  }

  async sendCampaignNow(
    workspaceId: string,
    campaignId: string,
    opts: { reviewToken?: string; dueAt?: string; resumeOnly?: boolean } = {},
  ): Promise<EmailCampaignDto> {
    const campaign = await this.store.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    const allowed = opts.dueAt
      ? campaign.status === 'scheduled' && campaign.scheduledAt && campaign.scheduledAt <= opts.dueAt
      : opts.resumeOnly
        ? campaign.status === 'paused'
        : ['draft', 'scheduled', 'paused'].includes(campaign.status);
    if (!allowed) throw new CampaignError(409, 'INVALID_TRANSITION', `Campaign in "${campaign.status}" status cannot be dispatched now.`);
    this.requireContent(campaign.bodyHtml, campaign.bodyText);

    const recipients = await this.store.listCampaignRecipients(workspaceId, campaignId);
    // Scheduled or resumed campaigns keep their approved snapshot. Older scheduled campaigns without one resolve it once.
    const seeds =
      campaign.status === 'draft' || (!campaign.startedAt && recipients.length === 0)
        ? (await this.resolveAudience(workspaceId, campaign.audience)).seeds
        : undefined;
    this.checkAudienceReview(workspaceId, seeds ?? recipients, opts.reviewToken);
    if ((seeds?.length ?? recipients.length) === 0) throw new CampaignError(400, 'EMPTY_AUDIENCE', 'No eligible recipients matched the selected audience.');

    const sender = await this.campaignSender(workspaceId, campaign.senderProfileId);
    const [{ emailCfg, senderDto }, branding, volumes, contacts] = await Promise.all([
      this.resolveEmailConfigForSender(workspaceId, sender),
      this.getWorkspaceBranding(workspaceId),
      this.store.getWorkspaceSentVolumes(workspaceId),
      campaign.audience.onlyEmailOptIn ? this.deps.crmStore.listCampaignContacts(workspaceId) : Promise.resolve([]),
    ]);
    const optedOut = new Set(contacts.filter(contact => !contact.emailOptIn).map(contact => contact.email.trim().toLowerCase()));
    const claimed = await this.store.updateCampaign(
      workspaceId,
      campaignId,
      {
        status: 'sending',
        senderProfileId: sender?.dto.id ?? null,
        startedAt: campaign.startedAt ?? new Date().toISOString(),
        pausedAt: null,
        totalRecipients: seeds?.length ?? recipients.length,
      },
      { expected: campaign, recipientSeeds: seeds },
    );
    if (!claimed) throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign was already started or edited. Refresh its status.');

    const pending = (seeds ? await this.store.listCampaignRecipients(workspaceId, campaignId) : recipients).filter(recipient => recipient.status === 'pending');
    let sentToday = volumes.sentToday;
    let sentThisHour = volumes.sentLastHour;
    const dailyLimit = senderDto?.dailyLimit ?? 0;
    const hourlyLimit = senderDto?.hourlyLimit ?? 0;
    const throttleMs = senderDto?.throttleMs ?? 0;
    const transport = this.emailTransports.get(emailCfg.provider);
    const started = Date.now();
    let nextDispatchAt = new Date(started + 60_000);

    for (const [index, recipient] of pending.entries()) {
      if (index >= (senderDto?.batchSize ?? 50) || Date.now() - started >= 35_000) break;
      const latest = await this.store.getCampaign(workspaceId, campaignId);
      if (!latest || latest.status !== 'sending' || latest.pausedAt) break;

      const suppressed = await this.store.isEmailSuppressed(workspaceId, recipient.email);
      if (suppressed || optedOut.has(recipient.email)) {
        await this.store.updateRecipientDelivery(workspaceId, recipient.id, {
          status: 'skipped',
          errorMessage: suppressed ? 'Recipient is on the suppression list' : 'Contact opted out of email',
        });
        continue;
      }

      const now = new Date();
      if (dailyLimit > 0 && sentToday >= dailyLimit) {
        nextDispatchAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
        break;
      }
      if (hourlyLimit > 0 && sentThisHour >= hourlyLimit) {
        nextDispatchAt = new Date(now.getTime() + 60 * 60_000);
        break;
      }

      const rendered = this.renderCampaignEmailForRecipient({
        workspaceName: branding.workspaceName,
        brandColor: branding.brandColor,
        logoUrl: branding.logoUrl,
        companyAddress: senderDto?.companyAddress || branding.companyAddress,
        unsubscribeFooterText: senderDto?.unsubscribeFooterText || 'You are receiving this email because you are a valued contact.',
        subject: campaign.subject,
        previewText: campaign.previewText,
        bodyHtml: campaign.bodyHtml,
        bodyText: campaign.bodyText,
        layoutStyle: campaign.layoutStyle,
        recipient: { name: recipient.name, companyName: recipient.companyName, email: recipient.email },
        trackingToken: recipient.trackingToken,
        trackOpens: campaign.trackOpens,
        trackClicks: campaign.trackClicks,
      });

      try {
        const result = await transport.send(emailCfg, {
          fromName: emailCfg.fromName,
          fromEmail: emailCfg.fromEmail,
          replyTo: emailCfg.replyTo || undefined,
          to: recipient.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          headers: rendered.unsubscribeUrl
            ? { 'List-Unsubscribe': `<${rendered.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
            : undefined,
        });
        await this.store.updateRecipientDelivery(workspaceId, recipient.id, {
          status: 'sent',
          providerMessageId: result.messageId,
          sentAt: new Date().toISOString(),
          errorMessage: null,
        });
        sentToday += 1;
        sentThisHour += 1;
      } catch (error) {
        await this.store.updateRecipientDelivery(workspaceId, recipient.id, {
          status: 'failed',
          errorMessage: error instanceof Error ? error.message : 'Delivery error',
        });
      }
      if (throttleMs && index + 1 < pending.length && index + 1 < (senderDto?.batchSize ?? 50)) await delay(throttleMs);
    }

    const results = await this.store.listCampaignRecipients(workspaceId, campaignId);
    const sentCount = results.filter(recipient => recipient.sentAt || recipient.status === 'sent').length;
    const failedCount = results.filter(recipient => recipient.status === 'failed').length;
    const skippedCount = results.filter(recipient => !recipient.sentAt && ['skipped', 'unsubscribed'].includes(recipient.status)).length;
    const hasPending = results.some(recipient => recipient.status === 'pending');
    // Re-read on conflict so a pause or cancellation during the final provider call takes precedence.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await this.store.getCampaign(workspaceId, campaignId);
      if (!latest) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
      const status = latest.status === 'cancelled' ? 'cancelled' : latest.pausedAt ? 'paused' : hasPending ? 'scheduled' : sentCount > 0 ? 'sent' : 'failed';
      const finished = await this.store.updateCampaign(
        workspaceId,
        campaignId,
        {
          status,
          sentCount,
          failedCount,
          skippedCount,
          scheduledAt: status === 'scheduled' ? nextDispatchAt.toISOString() : campaign.scheduledAt,
          ...(status === 'sent' || status === 'failed' ? { completedAt: new Date().toISOString() } : {}),
        },
        { expected: latest },
      );
      if (finished) return finished;
    }
    throw new CampaignError(409, 'CAMPAIGN_CHANGED', 'The campaign status changed. Refresh to see the result.');
  }

  async dispatchDueScheduledCampaigns(): Promise<{ checked: number; dispatched: number; errors: string[] }> {
    const dueAt = new Date().toISOString();
    const due = await this.store.listDueScheduledCampaigns(dueAt);
    let dispatched = 0;
    const errors: string[] = [];
    for (const item of due) {
      try {
        await this.sendCampaignNow(item.workspaceId, item.campaignId, { dueAt });
        dispatched += 1;
      } catch (err) {
        if (err instanceof CampaignError && ['INVALID_TRANSITION', 'CAMPAIGN_CHANGED'].includes(err.code)) continue;
        errors.push(`${item.campaignId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { checked: due.length, dispatched, errors };
  }

  // ---- Public Tracking & Unsubscribe ----

  recordOpen(trackingToken: string): Promise<boolean> {
    return this.store.recordRecipientOpen(trackingToken);
  }

  async verifyAndRecordClick(trackingToken: string, rawUrl: string, sig: string): Promise<string> {
    if (!rawUrl || !sig) {
      throw new CampaignError(400, 'INVALID_CLICK_LINK', 'Missing destination URL or signature');
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new CampaignError(400, 'INVALID_CLICK_URL', 'Destination URL is invalid');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CampaignError(400, 'UNSAFE_REDIRECT_PROTOCOL', 'Only HTTP and HTTPS redirects are permitted');
    }
    if (!this.verifyClickSignature(trackingToken, rawUrl, sig)) {
      throw new CampaignError(400, 'INVALID_CLICK_SIGNATURE', 'Invalid click tracking signature');
    }
    await this.store.recordRecipientClick(trackingToken, rawUrl);
    return parsed.toString();
  }

  async processUnsubscribe(trackingToken: string, opts?: { reason?: string; source?: 'link' | 'one_click' }): Promise<{ email: string; ok: boolean }> {
    const res = await this.store.markRecipientUnsubscribed(trackingToken);
    if (!res) return { email: '', ok: false };
    await this.store.addUnsubscribe(res.workspaceId, {
      email: res.recipient.email,
      reason: opts?.reason || 'Recipient unsubscribed',
      source: opts?.source || 'link',
      campaignId: res.recipient.campaignId,
    });
    if (res.recipient.contactId) {
      await this.deps.crmStore.updateContact(res.workspaceId, res.recipient.contactId, { emailOptIn: false }).catch(() => null);
    }
    return { email: res.recipient.email, ok: true };
  }
}
