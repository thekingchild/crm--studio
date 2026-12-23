import { randomUUID } from 'node:crypto';
import {
  and,
  campaignRecipients,
  campaignSenderProfiles,
  campaignLists,
  campaignTemplates,
  campaignUnsubscribes,
  desc,
  emailCampaigns,
  eq,
  gte,
  inArray,
  ne,
  sql,
  type DbClient,
} from '@crm-studio/db';
import {
  DEFAULT_CAMPAIGN_AUDIENCE,
  DEFAULT_CAMPAIGN_TEMPLATES,
  type CampaignListDto,
  type CampaignListInput,
  type CampaignAudienceFilterDto,
  type CampaignLayoutStyle,
  type CampaignRecipientDto,
  type CampaignRecipientStatus,
  type CampaignSenderProfileDto,
  type CampaignStatus,
  type CampaignTemplateDto,
  type CampaignTransportMode,
  type CampaignUnsubscribeDto,
  type EmailCampaignDto,
  type EmailProviderType,
} from '@crm-studio/shared';
import { generateOpaqueToken } from '../lib/crypto.js';

export interface StoredCampaignSenderSecrets {
  dto: CampaignSenderProfileDto;
  smtpPassEnc: string | null;
  apiKeyEnc: string | null;
  sesSecretAccessKeyEnc: string | null;
}

export interface CreateCampaignSenderRecordInput {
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
  smtpPassEnc?: string | null;
  apiKeyEnc?: string | null;
  sesRegion: string;
  sesAccessKeyId: string;
  sesSecretAccessKeyEnc?: string | null;
  dailyLimit: number;
  hourlyLimit: number;
  batchSize: number;
  throttleMs: number;
  companyAddress: string;
  unsubscribeFooterText: string;
  trackOpensDefault: boolean;
  trackClicksDefault: boolean;
}

export type UpdateCampaignSenderRecordInput = Partial<CreateCampaignSenderRecordInput> & {
  lastTestedAt?: string | null;
  lastTestStatus?: string | null;
  lastTestError?: string | null;
};

export interface CreateCampaignRecipientSeed {
  email: string;
  name: string;
  companyName: string;
  customerId?: string | null;
  contactId?: string | null;
  leadId?: string | null;
  status?: CampaignRecipientStatus;
  errorMessage?: string | null;
}

type CampaignPatch = Partial<{
  name: string;
  subject: string;
  previewText: string;
  senderProfileId: string | null;
  templateId: string | null;
  bodyHtml: string;
  bodyText: string;
  layoutStyle: CampaignLayoutStyle;
  audience: CampaignAudienceFilterDto;
  trackOpens: boolean;
  trackClicks: boolean;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
}>;

interface CampaignUpdateOptions {
  expected?: Pick<EmailCampaignDto, 'status' | 'updatedAt'>;
  recipientSeeds?: CreateCampaignRecipientSeed[];
}

export interface CampaignStore {
  // Sender profiles
  listSenderProfiles(workspaceId: string): Promise<CampaignSenderProfileDto[]>;
  getSenderProfile(workspaceId: string, senderId: string): Promise<StoredCampaignSenderSecrets | null>;
  getDefaultSenderProfile(workspaceId: string): Promise<StoredCampaignSenderSecrets | null>;
  createSenderProfile(workspaceId: string, input: CreateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto>;
  updateSenderProfile(workspaceId: string, senderId: string, patch: UpdateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto | null>;
  deleteSenderProfile(workspaceId: string, senderId: string): Promise<boolean>;
  getWorkspaceSentVolumes(workspaceId: string): Promise<{ sentToday: number; sentLastHour: number }>;

  // Templates
  lists(ws: string): Promise<CampaignListDto[]>;
  addList(ws: string, input: CampaignListInput): Promise<CampaignListDto | null>;
  deleteList(ws: string, id: string): Promise<boolean>;
  listTemplates(workspaceId: string): Promise<CampaignTemplateDto[]>;
  getTemplate(workspaceId: string, templateId: string): Promise<CampaignTemplateDto | null>;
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
  ): Promise<CampaignTemplateDto>;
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
  ): Promise<CampaignTemplateDto | null>;
  deleteTemplate(workspaceId: string, templateId: string): Promise<boolean>;

  // Campaigns
  listCampaigns(workspaceId: string, filter?: { status?: string }): Promise<EmailCampaignDto[]>;
  listDueScheduledCampaigns(asOfIso: string): Promise<Array<{ workspaceId: string; campaignId: string }>>;
  getCampaign(workspaceId: string, campaignId: string): Promise<EmailCampaignDto | null>;
  createCampaign(
    workspaceId: string,
    actorId: string | null,
    input: {
      name: string;
      subject: string;
      previewText: string;
      senderProfileId: string | null;
      templateId: string | null;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
      audience: CampaignAudienceFilterDto;
      trackOpens: boolean;
      trackClicks: boolean;
    },
  ): Promise<EmailCampaignDto>;
  updateCampaign(workspaceId: string, campaignId: string, patch: CampaignPatch, options?: CampaignUpdateOptions): Promise<EmailCampaignDto | null>;
  deleteCampaign(workspaceId: string, campaignId: string): Promise<boolean>;

  // Recipients & tracking
  listCampaignRecipients(workspaceId: string, campaignId: string): Promise<Array<CampaignRecipientDto & { trackingToken: string }>>;
  replacePendingCampaignRecipients(
    workspaceId: string,
    campaignId: string,
    seeds: CreateCampaignRecipientSeed[],
  ): Promise<Array<CampaignRecipientDto & { trackingToken: string }>>;
  updateRecipientDelivery(
    workspaceId: string,
    recipientId: string,
    patch: {
      status: CampaignRecipientStatus;
      providerMessageId?: string | null;
      errorMessage?: string | null;
      sentAt?: string | null;
    },
  ): Promise<void>;
  findRecipientByToken(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto; campaignId: string } | null>;
  recordRecipientOpen(trackingToken: string): Promise<boolean>;
  recordRecipientClick(trackingToken: string, url: string): Promise<boolean>;
  markRecipientUnsubscribed(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto } | null>;

  // Suppression / Unsubscribes
  listUnsubscribes(workspaceId: string): Promise<CampaignUnsubscribeDto[]>;
  getSuppressedEmailSet(workspaceId: string): Promise<Set<string>>;
  isEmailSuppressed(workspaceId: string, email: string): Promise<boolean>;
  addUnsubscribe(workspaceId: string, input: { email: string; reason: string; source: string; campaignId?: string | null }): Promise<CampaignUnsubscribeDto>;
  removeUnsubscribe(workspaceId: string, id: string): Promise<boolean>;
}

// ============================================================================
// Memory Implementation (zero-DB deterministic tests)
// ============================================================================

interface MemSenderRow extends CreateCampaignSenderRecordInput {
  id: string;
  workspaceId: string;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MemTemplateRow extends CampaignTemplateDto {
  workspaceId: string;
}

interface MemCampaignRow extends Omit<EmailCampaignDto, 'senderProfileName' | 'senderFromEmail'> {
  workspaceId: string;
}

interface MemRecipientRow extends CampaignRecipientDto {
  workspaceId: string;
  trackingToken: string;
}

interface MemUnsubRow extends CampaignUnsubscribeDto {
  workspaceId: string;
}

export class MemoryCampaignStore implements CampaignStore {
  private savedLists = new Map<string, CampaignListDto[]>();
  async lists(ws: string) {
    return structuredClone(this.savedLists.get(ws) ?? []);
  }
  async addList(ws: string, input: CampaignListInput) {
    const rows = this.savedLists.get(ws) ?? [];
    if (rows.some(r => r.name === input.name)) return null;
    const list = { id: randomUUID(), ...input };
    this.savedLists.set(ws, [...rows, structuredClone(list)]);
    return list;
  }
  async deleteList(ws: string, id: string) {
    const rows = this.savedLists.get(ws) ?? [];
    const remaining = rows.filter(r => r.id !== id);
    this.savedLists.set(ws, remaining);
    return rows.length !== remaining.length;
  }

  // Internal, live records for the synchronous memory rotation transaction.
  rotationRows(ws: string) {
    return { sender: this.senders.filter(r => r.workspaceId === ws) };
  }

  private senders: MemSenderRow[] = [];
  private templates: MemTemplateRow[] = [];
  private campaigns: MemCampaignRow[] = [];
  private recipients: MemRecipientRow[] = [];

  privacyRecipients(ws: string, id: string) {
    return this.recipients.filter(c => c.workspaceId === ws && c.contactId === id);
  }

  private unsubscribes: MemUnsubRow[] = [];

  private toSenderDto(row: MemSenderRow, volumes?: { sentToday: number; sentLastHour: number }): CampaignSenderProfileDto {
    return {
      id: row.id,
      name: row.name,
      isDefault: row.isDefault,
      isActive: row.isActive,
      transportMode: row.transportMode,
      provider: row.provider,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      replyTo: row.replyTo,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpSecure: row.smtpSecure,
      smtpUser: row.smtpUser,
      hasSmtpPass: Boolean(row.smtpPassEnc),
      hasApiKey: Boolean(row.apiKeyEnc),
      sesRegion: row.sesRegion,
      sesAccessKeyId: row.sesAccessKeyId,
      hasSesSecretAccessKey: Boolean(row.sesSecretAccessKeyEnc),
      dailyLimit: row.dailyLimit,
      hourlyLimit: row.hourlyLimit,
      batchSize: row.batchSize,
      throttleMs: row.throttleMs,
      companyAddress: row.companyAddress,
      unsubscribeFooterText: row.unsubscribeFooterText,
      trackOpensDefault: row.trackOpensDefault,
      trackClicksDefault: row.trackClicksDefault,
      lastTestedAt: row.lastTestedAt,
      lastTestStatus: row.lastTestStatus,
      lastTestError: row.lastTestError,
      sentToday: volumes?.sentToday ?? 0,
      sentThisHour: volumes?.sentLastHour ?? 0,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private ensureDefaultTemplates(workspaceId: string): void {
    if (this.templates.some(t => t.workspaceId === workspaceId)) return;
    const now = new Date().toISOString();
    for (const seed of DEFAULT_CAMPAIGN_TEMPLATES) {
      this.templates.push({
        id: randomUUID(),
        workspaceId,
        name: seed.name,
        category: seed.category,
        description: seed.description,
        subject: seed.subject,
        previewText: seed.previewText,
        bodyHtml: seed.bodyHtml,
        bodyText: seed.bodyText,
        layoutStyle: seed.layoutStyle,
        isSystem: true,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  private hydrateCampaign(row: MemCampaignRow): EmailCampaignDto {
    const sender = row.senderProfileId ? this.senders.find(s => s.id === row.senderProfileId && s.workspaceId === row.workspaceId) : undefined;
    const { workspaceId: _w, ...rest } = row;
    return {
      ...structuredClone(rest),
      senderProfileName: sender?.name ?? null,
      senderFromEmail: sender?.fromEmail ?? null,
    };
  }

  async getWorkspaceSentVolumes(workspaceId: string): Promise<{ sentToday: number; sentLastHour: number }> {
    const now = Date.now();
    const todayStart = new Date().toISOString().slice(0, 10);
    const hourAgoMs = now - 3_600_000;
    let sentToday = 0;
    let sentLastHour = 0;
    for (const r of this.recipients) {
      if (r.workspaceId !== workspaceId || !r.sentAt) continue;
      if (r.sentAt.slice(0, 10) >= todayStart) sentToday += 1;
      if (Date.parse(r.sentAt) >= hourAgoMs) sentLastHour += 1;
    }
    return { sentToday, sentLastHour };
  }

  async listSenderProfiles(workspaceId: string): Promise<CampaignSenderProfileDto[]> {
    const volumes = await this.getWorkspaceSentVolumes(workspaceId);
    return this.senders
      .filter(s => s.workspaceId === workspaceId)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.createdAt.localeCompare(a.createdAt))
      .map(s => this.toSenderDto(s, volumes));
  }

  async getSenderProfile(workspaceId: string, senderId: string): Promise<StoredCampaignSenderSecrets | null> {
    const row = this.senders.find(s => s.workspaceId === workspaceId && s.id === senderId);
    if (!row) return null;
    const volumes = await this.getWorkspaceSentVolumes(workspaceId);
    return {
      dto: this.toSenderDto(row, volumes),
      smtpPassEnc: row.smtpPassEnc ?? null,
      apiKeyEnc: row.apiKeyEnc ?? null,
      sesSecretAccessKeyEnc: row.sesSecretAccessKeyEnc ?? null,
    };
  }

  async getDefaultSenderProfile(workspaceId: string): Promise<StoredCampaignSenderSecrets | null> {
    const active = this.senders.filter(s => s.workspaceId === workspaceId && s.isActive);
    const row = active.find(s => s.isDefault) ?? active[0];
    if (!row) return null;
    const volumes = await this.getWorkspaceSentVolumes(workspaceId);
    return {
      dto: this.toSenderDto(row, volumes),
      smtpPassEnc: row.smtpPassEnc ?? null,
      apiKeyEnc: row.apiKeyEnc ?? null,
      sesSecretAccessKeyEnc: row.sesSecretAccessKeyEnc ?? null,
    };
  }

  async createSenderProfile(workspaceId: string, input: CreateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto> {
    const existingForWs = this.senders.filter(s => s.workspaceId === workspaceId);
    const shouldDefault = input.isDefault || existingForWs.length === 0;
    if (shouldDefault) {
      for (const s of existingForWs) s.isDefault = false;
    }
    const now = new Date().toISOString();
    const row: MemSenderRow = {
      id: randomUUID(),
      workspaceId,
      ...input,
      isDefault: shouldDefault,
      smtpPassEnc: input.smtpPassEnc ?? null,
      apiKeyEnc: input.apiKeyEnc ?? null,
      sesSecretAccessKeyEnc: input.sesSecretAccessKeyEnc ?? null,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.senders.push(row);
    return this.toSenderDto(row, await this.getWorkspaceSentVolumes(workspaceId));
  }

  async updateSenderProfile(workspaceId: string, senderId: string, patch: UpdateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto | null> {
    const row = this.senders.find(s => s.workspaceId === workspaceId && s.id === senderId);
    if (!row) return null;
    if (patch.isDefault) {
      for (const s of this.senders) {
        if (s.workspaceId === workspaceId && s.id !== senderId) s.isDefault = false;
      }
    }
    Object.assign(row, {
      ...patch,
      smtpPassEnc: patch.smtpPassEnc !== undefined ? patch.smtpPassEnc : row.smtpPassEnc,
      apiKeyEnc: patch.apiKeyEnc !== undefined ? patch.apiKeyEnc : row.apiKeyEnc,
      sesSecretAccessKeyEnc: patch.sesSecretAccessKeyEnc !== undefined ? patch.sesSecretAccessKeyEnc : row.sesSecretAccessKeyEnc,
      updatedAt: new Date().toISOString(),
    });
    return this.toSenderDto(row, await this.getWorkspaceSentVolumes(workspaceId));
  }

  async deleteSenderProfile(workspaceId: string, senderId: string): Promise<boolean> {
    const idx = this.senders.findIndex(s => s.workspaceId === workspaceId && s.id === senderId);
    if (idx === -1) return false;
    this.senders.splice(idx, 1);
    return true;
  }

  async listTemplates(workspaceId: string): Promise<CampaignTemplateDto[]> {
    this.ensureDefaultTemplates(workspaceId);
    return this.templates.filter(t => t.workspaceId === workspaceId).map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getTemplate(workspaceId: string, templateId: string): Promise<CampaignTemplateDto | null> {
    this.ensureDefaultTemplates(workspaceId);
    const row = this.templates.find(t => t.workspaceId === workspaceId && t.id === templateId);
    if (!row) return null;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async createTemplate(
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
    this.ensureDefaultTemplates(workspaceId);
    const now = new Date().toISOString();
    const row: MemTemplateRow = {
      id: randomUUID(),
      workspaceId,
      ...input,
      isSystem: false,
      createdAt: now,
      updatedAt: now,
    };
    this.templates.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async updateTemplate(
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
    this.ensureDefaultTemplates(workspaceId);
    const row = this.templates.find(t => t.workspaceId === workspaceId && t.id === templateId);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async deleteTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const idx = this.templates.findIndex(t => t.workspaceId === workspaceId && t.id === templateId);
    if (idx === -1) return false;
    this.templates.splice(idx, 1);
    return true;
  }

  async listCampaigns(workspaceId: string, filter?: { status?: string }): Promise<EmailCampaignDto[]> {
    return this.campaigns
      .filter(c => c.workspaceId === workspaceId && (!filter?.status || c.status === filter.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(c => this.hydrateCampaign(c));
  }

  async listDueScheduledCampaigns(asOfIso: string): Promise<Array<{ workspaceId: string; campaignId: string }>> {
    return this.campaigns
      .filter(c => c.status === 'scheduled' && c.scheduledAt && c.scheduledAt <= asOfIso)
      .map(c => ({ workspaceId: c.workspaceId, campaignId: c.id }));
  }

  async getCampaign(workspaceId: string, campaignId: string): Promise<EmailCampaignDto | null> {
    const row = this.campaigns.find(c => c.workspaceId === workspaceId && c.id === campaignId);
    return row ? this.hydrateCampaign(row) : null;
  }

  async createCampaign(
    workspaceId: string,
    actorId: string | null,
    input: {
      name: string;
      subject: string;
      previewText: string;
      senderProfileId: string | null;
      templateId: string | null;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
      audience: CampaignAudienceFilterDto;
      trackOpens: boolean;
      trackClicks: boolean;
    },
  ): Promise<EmailCampaignDto> {
    const now = new Date().toISOString();
    const row: MemCampaignRow = {
      id: randomUUID(),
      workspaceId,
      name: input.name,
      subject: input.subject,
      previewText: input.previewText,
      senderProfileId: input.senderProfileId,
      templateId: input.templateId,
      bodyHtml: input.bodyHtml,
      bodyText: input.bodyText,
      layoutStyle: input.layoutStyle,
      status: 'draft',
      audience: structuredClone(input.audience ?? DEFAULT_CAMPAIGN_AUDIENCE),
      trackOpens: input.trackOpens,
      trackClicks: input.trackClicks,
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
      pausedAt: null,
      totalRecipients: 0,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      uniqueOpenCount: 0,
      openCount: 0,
      uniqueClickCount: 0,
      clickCount: 0,
      unsubscribeCount: 0,
      createdById: actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.campaigns.unshift(row);
    return this.hydrateCampaign(row);
  }

  async updateCampaign(workspaceId: string, campaignId: string, patch: CampaignPatch, options?: CampaignUpdateOptions): Promise<EmailCampaignDto | null> {
    const row = this.campaigns.find(c => c.workspaceId === workspaceId && c.id === campaignId);
    if (!row || (options?.expected && (row.status !== options.expected.status || row.updatedAt !== options.expected.updatedAt))) return null;
    const changedAt = Math.max(Date.now(), Date.parse(row.updatedAt) + 1);
    Object.assign(row, patch, { updatedAt: new Date(changedAt).toISOString() });
    if (options?.recipientSeeds) await this.replacePendingCampaignRecipients(workspaceId, campaignId, options.recipientSeeds);
    return this.hydrateCampaign(row);
  }

  async deleteCampaign(workspaceId: string, campaignId: string): Promise<boolean> {
    const idx = this.campaigns.findIndex(c => c.workspaceId === workspaceId && c.id === campaignId && c.status !== 'sending');
    if (idx === -1) return false;
    this.campaigns.splice(idx, 1);
    this.recipients = this.recipients.filter(r => !(r.workspaceId === workspaceId && r.campaignId === campaignId));
    return true;
  }

  async listCampaignRecipients(workspaceId: string, campaignId: string): Promise<Array<CampaignRecipientDto & { trackingToken: string }>> {
    return this.recipients
      .filter(r => r.workspaceId === workspaceId && r.campaignId === campaignId)
      .map(({ workspaceId: _w, ...rest }) => structuredClone(rest));
  }

  async replacePendingCampaignRecipients(
    workspaceId: string,
    campaignId: string,
    seeds: CreateCampaignRecipientSeed[],
  ): Promise<Array<CampaignRecipientDto & { trackingToken: string }>> {
    this.recipients = this.recipients.filter(r => !(r.workspaceId === workspaceId && r.campaignId === campaignId && r.status === 'pending'));
    const existingEmails = new Set(this.recipients.filter(r => r.workspaceId === workspaceId && r.campaignId === campaignId).map(r => r.email.toLowerCase()));
    const now = new Date().toISOString();
    for (const s of seeds) {
      const em = s.email.trim().toLowerCase();
      if (!em || existingEmails.has(em)) continue;
      existingEmails.add(em);
      this.recipients.push({
        id: randomUUID(),
        workspaceId,
        campaignId,
        email: em,
        name: s.name,
        companyName: s.companyName,
        customerId: s.customerId ?? null,
        contactId: s.contactId ?? null,
        leadId: s.leadId ?? null,
        trackingToken: `cmp_${generateOpaqueToken(20)}`,
        status: s.status ?? 'pending',
        providerMessageId: null,
        errorMessage: s.errorMessage ?? null,
        sentAt: null,
        firstOpenedAt: null,
        lastOpenedAt: null,
        openCount: 0,
        firstClickedAt: null,
        lastClickedAt: null,
        clickCount: 0,
        clickedUrls: [],
        unsubscribedAt: null,
        createdAt: now,
      });
    }
    return this.listCampaignRecipients(workspaceId, campaignId);
  }

  async updateRecipientDelivery(
    workspaceId: string,
    recipientId: string,
    patch: { status: CampaignRecipientStatus; providerMessageId?: string | null; errorMessage?: string | null; sentAt?: string | null },
  ): Promise<void> {
    const row = this.recipients.find(r => r.workspaceId === workspaceId && r.id === recipientId);
    if (!row) return;
    row.status = patch.status;
    if (patch.providerMessageId !== undefined) row.providerMessageId = patch.providerMessageId;
    if (patch.errorMessage !== undefined) row.errorMessage = patch.errorMessage;
    if (patch.sentAt !== undefined) row.sentAt = patch.sentAt;
  }

  async findRecipientByToken(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto; campaignId: string } | null> {
    const row = this.recipients.find(r => r.trackingToken === trackingToken);
    if (!row) return null;
    const { workspaceId, trackingToken: _t, ...dto } = row;
    return { workspaceId, recipient: structuredClone(dto), campaignId: row.campaignId };
  }

  async recordRecipientOpen(trackingToken: string): Promise<boolean> {
    const row = this.recipients.find(r => r.trackingToken === trackingToken);
    if (!row) return false;
    const now = new Date().toISOString();
    const isFirst = !row.firstOpenedAt;
    if (isFirst) row.firstOpenedAt = now;
    row.lastOpenedAt = now;
    row.openCount += 1;
    const camp = this.campaigns.find(c => c.id === row.campaignId && c.workspaceId === row.workspaceId);
    if (camp) {
      camp.openCount += 1;
      if (isFirst) camp.uniqueOpenCount += 1;
    }
    return true;
  }

  async recordRecipientClick(trackingToken: string, url: string): Promise<boolean> {
    const row = this.recipients.find(r => r.trackingToken === trackingToken);
    if (!row) return false;
    const now = new Date().toISOString();
    const isFirst = !row.firstClickedAt;
    if (isFirst) row.firstClickedAt = now;
    row.lastClickedAt = now;
    row.clickCount += 1;
    if (!row.clickedUrls.includes(url)) row.clickedUrls.push(url);
    const camp = this.campaigns.find(c => c.id === row.campaignId && c.workspaceId === row.workspaceId);
    if (camp) {
      camp.clickCount += 1;
      if (isFirst) camp.uniqueClickCount += 1;
    }
    return true;
  }

  async markRecipientUnsubscribed(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto } | null> {
    const row = this.recipients.find(r => r.trackingToken === trackingToken);
    if (!row) return null;
    const isFirst = !row.unsubscribedAt;
    if (isFirst) {
      row.unsubscribedAt = new Date().toISOString();
      row.status = 'unsubscribed';
      const camp = this.campaigns.find(c => c.id === row.campaignId && c.workspaceId === row.workspaceId);
      if (camp) camp.unsubscribeCount += 1;
    }
    const { workspaceId, trackingToken: _t, ...dto } = row;
    return { workspaceId, recipient: structuredClone(dto) };
  }

  async listUnsubscribes(workspaceId: string): Promise<CampaignUnsubscribeDto[]> {
    return this.unsubscribes
      .filter(u => u.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getSuppressedEmailSet(workspaceId: string): Promise<Set<string>> {
    return new Set(this.unsubscribes.filter(u => u.workspaceId === workspaceId).map(u => u.email.toLowerCase()));
  }

  async isEmailSuppressed(workspaceId: string, email: string): Promise<boolean> {
    return this.unsubscribes.some(row => row.workspaceId === workspaceId && row.email === email);
  }

  async addUnsubscribe(
    workspaceId: string,
    input: { email: string; reason: string; source: string; campaignId?: string | null },
  ): Promise<CampaignUnsubscribeDto> {
    const email = input.email.trim().toLowerCase();
    const existing = this.unsubscribes.find(u => u.workspaceId === workspaceId && u.email === email);
    if (existing) {
      const { workspaceId: _w, ...dto } = existing;
      return structuredClone(dto);
    }
    const row: MemUnsubRow = {
      id: randomUUID(),
      workspaceId,
      email,
      reason: input.reason || '',
      source: input.source || 'link',
      campaignId: input.campaignId ?? null,
      createdAt: new Date().toISOString(),
    };
    this.unsubscribes.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async removeUnsubscribe(workspaceId: string, id: string): Promise<boolean> {
    const idx = this.unsubscribes.findIndex(u => u.workspaceId === workspaceId && u.id === id);
    if (idx === -1) return false;
    this.unsubscribes.splice(idx, 1);
    return true;
  }
}

// ============================================================================
// Drizzle PostgreSQL Implementation
// ============================================================================

export class DrizzleCampaignStore implements CampaignStore {
  async lists(ws: string) {
    const { id, name, audience } = campaignLists;
    return this.db.select({ id, name, audience }).from(campaignLists).where(eq(campaignLists.workspaceId, ws)).orderBy(name);
  }
  async addList(workspaceId: string, input: CampaignListInput) {
    const { id, name, audience } = campaignLists;
    const [row] = await this.db
      .insert(campaignLists)
      .values({ ...input, workspaceId })
      .onConflictDoNothing()
      .returning({ id, name, audience });
    return row ?? null;
  }
  async deleteList(ws: string, id: string) {
    const rows = await this.db
      .delete(campaignLists)
      .where(and(eq(campaignLists.workspaceId, ws), eq(campaignLists.id, id)))
      .returning({ id: campaignLists.id });
    return rows.length === 1;
  }

  constructor(private readonly db: DbClient) {}

  private toSenderDto(row: typeof campaignSenderProfiles.$inferSelect, volumes?: { sentToday: number; sentLastHour: number }): CampaignSenderProfileDto {
    return {
      id: row.id,
      name: row.name,
      isDefault: row.isDefault,
      isActive: row.isActive,
      transportMode: row.transportMode as CampaignTransportMode,
      provider: row.provider as EmailProviderType,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      replyTo: row.replyTo,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpSecure: row.smtpSecure,
      smtpUser: row.smtpUser,
      hasSmtpPass: Boolean(row.smtpPassEnc),
      hasApiKey: Boolean(row.apiKeyEnc),
      sesRegion: row.sesRegion,
      sesAccessKeyId: row.sesAccessKeyId,
      hasSesSecretAccessKey: Boolean(row.sesSecretAccessKeyEnc),
      dailyLimit: row.dailyLimit,
      hourlyLimit: row.hourlyLimit,
      batchSize: row.batchSize,
      throttleMs: row.throttleMs,
      companyAddress: row.companyAddress,
      unsubscribeFooterText: row.unsubscribeFooterText,
      trackOpensDefault: row.trackOpensDefault,
      trackClicksDefault: row.trackClicksDefault,
      lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
      lastTestStatus: row.lastTestStatus,
      lastTestError: row.lastTestError,
      sentToday: volumes?.sentToday ?? 0,
      sentThisHour: volumes?.sentLastHour ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toTemplateDto(row: typeof campaignTemplates.$inferSelect): CampaignTemplateDto {
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      description: row.description,
      subject: row.subject,
      previewText: row.previewText,
      bodyHtml: row.bodyHtml,
      bodyText: row.bodyText,
      layoutStyle: row.layoutStyle as CampaignLayoutStyle,
      isSystem: row.isSystem,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toCampaignDto(row: typeof emailCampaigns.$inferSelect, sender?: { name: string; fromEmail: string } | null): EmailCampaignDto {
    return {
      id: row.id,
      name: row.name,
      subject: row.subject,
      previewText: row.previewText,
      senderProfileId: row.senderProfileId,
      senderProfileName: sender?.name ?? null,
      senderFromEmail: sender?.fromEmail ?? null,
      templateId: row.templateId,
      bodyHtml: row.bodyHtml,
      bodyText: row.bodyText,
      layoutStyle: row.layoutStyle as CampaignLayoutStyle,
      status: row.status as CampaignStatus,
      audience: row.audienceJson ?? DEFAULT_CAMPAIGN_AUDIENCE,
      trackOpens: row.trackOpens,
      trackClicks: row.trackClicks,
      scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
      startedAt: row.startedAt ? row.startedAt.toISOString() : null,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      pausedAt: row.pausedAt ? row.pausedAt.toISOString() : null,
      totalRecipients: row.totalRecipients,
      sentCount: row.sentCount,
      failedCount: row.failedCount,
      skippedCount: row.skippedCount,
      uniqueOpenCount: row.uniqueOpenCount,
      openCount: row.openCount,
      uniqueClickCount: row.uniqueClickCount,
      clickCount: row.clickCount,
      unsubscribeCount: row.unsubscribeCount,
      createdById: row.createdById,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toRecipientDto(row: typeof campaignRecipients.$inferSelect): CampaignRecipientDto & { trackingToken: string } {
    return {
      id: row.id,
      campaignId: row.campaignId,
      email: row.email,
      name: row.name,
      companyName: row.companyName,
      customerId: row.customerId,
      contactId: row.contactId,
      leadId: row.leadId,
      trackingToken: row.trackingToken,
      status: row.status as CampaignRecipientStatus,
      providerMessageId: row.providerMessageId,
      errorMessage: row.errorMessage,
      sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      firstOpenedAt: row.firstOpenedAt ? row.firstOpenedAt.toISOString() : null,
      lastOpenedAt: row.lastOpenedAt ? row.lastOpenedAt.toISOString() : null,
      openCount: row.openCount,
      firstClickedAt: row.firstClickedAt ? row.firstClickedAt.toISOString() : null,
      lastClickedAt: row.lastClickedAt ? row.lastClickedAt.toISOString() : null,
      clickCount: row.clickCount,
      clickedUrls: row.clickedUrlsJson ?? [],
      unsubscribedAt: row.unsubscribedAt ? row.unsubscribedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async ensureDefaultTemplates(workspaceId: string): Promise<void> {
    const existing = await this.db.select({ id: campaignTemplates.id }).from(campaignTemplates).where(eq(campaignTemplates.workspaceId, workspaceId)).limit(1);
    if (existing.length > 0) return;
    await this.db.insert(campaignTemplates).values(
      DEFAULT_CAMPAIGN_TEMPLATES.map(seed => ({
        workspaceId,
        name: seed.name,
        category: seed.category,
        description: seed.description,
        subject: seed.subject,
        previewText: seed.previewText,
        bodyHtml: seed.bodyHtml,
        bodyText: seed.bodyText,
        layoutStyle: seed.layoutStyle,
        isSystem: true,
      })),
    );
  }

  async getWorkspaceSentVolumes(workspaceId: string): Promise<{ sentToday: number; sentLastHour: number }> {
    const now = new Date();
    const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const oneHourAgo = new Date(now.getTime() - 3_600_000);
    const rows = await this.db
      .select({ sentAt: campaignRecipients.sentAt })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.workspaceId, workspaceId), gte(campaignRecipients.sentAt, new Date(Math.min(+startOfTodayUtc, +oneHourAgo)))));
    let sentToday = 0;
    let sentLastHour = 0;
    for (const r of rows) {
      if (!r.sentAt) continue;
      if (r.sentAt >= startOfTodayUtc) sentToday += 1;
      if (r.sentAt >= oneHourAgo) sentLastHour += 1;
    }
    return { sentToday, sentLastHour };
  }

  async listSenderProfiles(workspaceId: string): Promise<CampaignSenderProfileDto[]> {
    const [rows, volumes] = await Promise.all([
      this.db
        .select()
        .from(campaignSenderProfiles)
        .where(eq(campaignSenderProfiles.workspaceId, workspaceId))
        .orderBy(desc(campaignSenderProfiles.isDefault), desc(campaignSenderProfiles.createdAt)),
      this.getWorkspaceSentVolumes(workspaceId),
    ]);
    return rows.map(r => this.toSenderDto(r, volumes));
  }

  async getSenderProfile(workspaceId: string, senderId: string): Promise<StoredCampaignSenderSecrets | null> {
    const [row] = await this.db
      .select()
      .from(campaignSenderProfiles)
      .where(and(eq(campaignSenderProfiles.workspaceId, workspaceId), eq(campaignSenderProfiles.id, senderId)))
      .limit(1);
    if (!row) return null;
    const volumes = await this.getWorkspaceSentVolumes(workspaceId);
    return {
      dto: this.toSenderDto(row, volumes),
      smtpPassEnc: row.smtpPassEnc,
      apiKeyEnc: row.apiKeyEnc,
      sesSecretAccessKeyEnc: row.sesSecretAccessKeyEnc,
    };
  }

  async getDefaultSenderProfile(workspaceId: string): Promise<StoredCampaignSenderSecrets | null> {
    const rows = await this.db
      .select()
      .from(campaignSenderProfiles)
      .where(and(eq(campaignSenderProfiles.workspaceId, workspaceId), eq(campaignSenderProfiles.isActive, true)))
      .orderBy(desc(campaignSenderProfiles.isDefault), desc(campaignSenderProfiles.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const volumes = await this.getWorkspaceSentVolumes(workspaceId);
    return {
      dto: this.toSenderDto(row, volumes),
      smtpPassEnc: row.smtpPassEnc,
      apiKeyEnc: row.apiKeyEnc,
      sesSecretAccessKeyEnc: row.sesSecretAccessKeyEnc,
    };
  }

  async createSenderProfile(workspaceId: string, input: CreateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto> {
    const existing = await this.db
      .select({ id: campaignSenderProfiles.id })
      .from(campaignSenderProfiles)
      .where(eq(campaignSenderProfiles.workspaceId, workspaceId))
      .limit(1);
    const shouldDefault = input.isDefault || existing.length === 0;
    if (shouldDefault) {
      await this.db.update(campaignSenderProfiles).set({ isDefault: false, updatedAt: new Date() }).where(eq(campaignSenderProfiles.workspaceId, workspaceId));
    }
    const [created] = await this.db
      .insert(campaignSenderProfiles)
      .values({
        workspaceId,
        name: input.name,
        isDefault: shouldDefault,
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
        smtpPassEnc: input.smtpPassEnc ?? null,
        apiKeyEnc: input.apiKeyEnc ?? null,
        sesRegion: input.sesRegion,
        sesAccessKeyId: input.sesAccessKeyId,
        sesSecretAccessKeyEnc: input.sesSecretAccessKeyEnc ?? null,
        dailyLimit: input.dailyLimit,
        hourlyLimit: input.hourlyLimit,
        batchSize: input.batchSize,
        throttleMs: input.throttleMs,
        companyAddress: input.companyAddress,
        unsubscribeFooterText: input.unsubscribeFooterText,
        trackOpensDefault: input.trackOpensDefault,
        trackClicksDefault: input.trackClicksDefault,
      })
      .returning();
    if (!created) throw new Error('Unable to create sender profile');
    return this.toSenderDto(created, await this.getWorkspaceSentVolumes(workspaceId));
  }

  async updateSenderProfile(workspaceId: string, senderId: string, patch: UpdateCampaignSenderRecordInput): Promise<CampaignSenderProfileDto | null> {
    if (patch.isDefault) {
      await this.db.update(campaignSenderProfiles).set({ isDefault: false, updatedAt: new Date() }).where(eq(campaignSenderProfiles.workspaceId, workspaceId));
    }
    const [updated] = await this.db
      .update(campaignSenderProfiles)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...(patch.transportMode !== undefined ? { transportMode: patch.transportMode } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.fromName !== undefined ? { fromName: patch.fromName } : {}),
        ...(patch.fromEmail !== undefined ? { fromEmail: patch.fromEmail } : {}),
        ...(patch.replyTo !== undefined ? { replyTo: patch.replyTo } : {}),
        ...(patch.smtpHost !== undefined ? { smtpHost: patch.smtpHost } : {}),
        ...(patch.smtpPort !== undefined ? { smtpPort: patch.smtpPort } : {}),
        ...(patch.smtpSecure !== undefined ? { smtpSecure: patch.smtpSecure } : {}),
        ...(patch.smtpUser !== undefined ? { smtpUser: patch.smtpUser } : {}),
        ...(patch.smtpPassEnc !== undefined ? { smtpPassEnc: patch.smtpPassEnc } : {}),
        ...(patch.apiKeyEnc !== undefined ? { apiKeyEnc: patch.apiKeyEnc } : {}),
        ...(patch.sesRegion !== undefined ? { sesRegion: patch.sesRegion } : {}),
        ...(patch.sesAccessKeyId !== undefined ? { sesAccessKeyId: patch.sesAccessKeyId } : {}),
        ...(patch.sesSecretAccessKeyEnc !== undefined ? { sesSecretAccessKeyEnc: patch.sesSecretAccessKeyEnc } : {}),
        ...(patch.dailyLimit !== undefined ? { dailyLimit: patch.dailyLimit } : {}),
        ...(patch.hourlyLimit !== undefined ? { hourlyLimit: patch.hourlyLimit } : {}),
        ...(patch.batchSize !== undefined ? { batchSize: patch.batchSize } : {}),
        ...(patch.throttleMs !== undefined ? { throttleMs: patch.throttleMs } : {}),
        ...(patch.companyAddress !== undefined ? { companyAddress: patch.companyAddress } : {}),
        ...(patch.unsubscribeFooterText !== undefined ? { unsubscribeFooterText: patch.unsubscribeFooterText } : {}),
        ...(patch.trackOpensDefault !== undefined ? { trackOpensDefault: patch.trackOpensDefault } : {}),
        ...(patch.trackClicksDefault !== undefined ? { trackClicksDefault: patch.trackClicksDefault } : {}),
        ...(patch.lastTestedAt !== undefined ? { lastTestedAt: patch.lastTestedAt ? new Date(patch.lastTestedAt) : null } : {}),
        ...(patch.lastTestStatus !== undefined ? { lastTestStatus: patch.lastTestStatus } : {}),
        ...(patch.lastTestError !== undefined ? { lastTestError: patch.lastTestError } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(campaignSenderProfiles.workspaceId, workspaceId), eq(campaignSenderProfiles.id, senderId)))
      .returning();
    if (!updated) return null;
    return this.toSenderDto(updated, await this.getWorkspaceSentVolumes(workspaceId));
  }

  async deleteSenderProfile(workspaceId: string, senderId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(campaignSenderProfiles)
      .where(and(eq(campaignSenderProfiles.workspaceId, workspaceId), eq(campaignSenderProfiles.id, senderId)))
      .returning({ id: campaignSenderProfiles.id });
    return deleted.length > 0;
  }

  async listTemplates(workspaceId: string): Promise<CampaignTemplateDto[]> {
    await this.ensureDefaultTemplates(workspaceId);
    const rows = await this.db
      .select()
      .from(campaignTemplates)
      .where(eq(campaignTemplates.workspaceId, workspaceId))
      .orderBy(desc(campaignTemplates.createdAt));
    return rows.map(r => this.toTemplateDto(r));
  }

  async getTemplate(workspaceId: string, templateId: string): Promise<CampaignTemplateDto | null> {
    await this.ensureDefaultTemplates(workspaceId);
    const [row] = await this.db
      .select()
      .from(campaignTemplates)
      .where(and(eq(campaignTemplates.workspaceId, workspaceId), eq(campaignTemplates.id, templateId)))
      .limit(1);
    return row ? this.toTemplateDto(row) : null;
  }

  async createTemplate(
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
    await this.ensureDefaultTemplates(workspaceId);
    const [created] = await this.db
      .insert(campaignTemplates)
      .values({ workspaceId, ...input, isSystem: false })
      .returning();
    if (!created) throw new Error('Unable to create campaign template');
    return this.toTemplateDto(created);
  }

  async updateTemplate(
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
    const [updated] = await this.db
      .update(campaignTemplates)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(campaignTemplates.workspaceId, workspaceId), eq(campaignTemplates.id, templateId)))
      .returning();
    return updated ? this.toTemplateDto(updated) : null;
  }

  async deleteTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(campaignTemplates)
      .where(and(eq(campaignTemplates.workspaceId, workspaceId), eq(campaignTemplates.id, templateId)))
      .returning({ id: campaignTemplates.id });
    return deleted.length > 0;
  }

  async listCampaigns(workspaceId: string, filter?: { status?: string }): Promise<EmailCampaignDto[]> {
    const conds = [eq(emailCampaigns.workspaceId, workspaceId)];
    if (filter?.status) conds.push(eq(emailCampaigns.status, filter.status));
    const [rows, senderRows] = await Promise.all([
      this.db
        .select()
        .from(emailCampaigns)
        .where(and(...conds))
        .orderBy(desc(emailCampaigns.updatedAt)),
      this.db
        .select({ id: campaignSenderProfiles.id, name: campaignSenderProfiles.name, fromEmail: campaignSenderProfiles.fromEmail })
        .from(campaignSenderProfiles)
        .where(eq(campaignSenderProfiles.workspaceId, workspaceId)),
    ]);
    const senderMap = new Map(senderRows.map(s => [s.id, s]));
    return rows.map(r => this.toCampaignDto(r, r.senderProfileId ? senderMap.get(r.senderProfileId) : null));
  }

  async listDueScheduledCampaigns(asOfIso: string): Promise<Array<{ workspaceId: string; campaignId: string }>> {
    const rows = await this.db
      .select({ id: emailCampaigns.id, workspaceId: emailCampaigns.workspaceId, scheduledAt: emailCampaigns.scheduledAt })
      .from(emailCampaigns)
      .where(eq(emailCampaigns.status, 'scheduled'));
    const cutoff = new Date(asOfIso);
    return rows.filter(r => r.scheduledAt && r.scheduledAt <= cutoff).map(r => ({ workspaceId: r.workspaceId, campaignId: r.id }));
  }

  async getCampaign(workspaceId: string, campaignId: string): Promise<EmailCampaignDto | null> {
    const [row] = await this.db
      .select()
      .from(emailCampaigns)
      .where(and(eq(emailCampaigns.workspaceId, workspaceId), eq(emailCampaigns.id, campaignId)))
      .limit(1);
    if (!row) return null;
    const sender = row.senderProfileId
      ? (
          await this.db
            .select({ name: campaignSenderProfiles.name, fromEmail: campaignSenderProfiles.fromEmail })
            .from(campaignSenderProfiles)
            .where(and(eq(campaignSenderProfiles.id, row.senderProfileId), eq(campaignSenderProfiles.workspaceId, workspaceId)))
            .limit(1)
        )[0]
      : null;
    return this.toCampaignDto(row, sender ?? null);
  }

  async createCampaign(
    workspaceId: string,
    actorId: string | null,
    input: {
      name: string;
      subject: string;
      previewText: string;
      senderProfileId: string | null;
      templateId: string | null;
      bodyHtml: string;
      bodyText: string;
      layoutStyle: CampaignLayoutStyle;
      audience: CampaignAudienceFilterDto;
      trackOpens: boolean;
      trackClicks: boolean;
    },
  ): Promise<EmailCampaignDto> {
    const [created] = await this.db
      .insert(emailCampaigns)
      .values({
        workspaceId,
        name: input.name,
        subject: input.subject,
        previewText: input.previewText,
        senderProfileId: input.senderProfileId,
        templateId: input.templateId,
        bodyHtml: input.bodyHtml,
        bodyText: input.bodyText,
        layoutStyle: input.layoutStyle,
        status: 'draft',
        audienceJson: input.audience ?? DEFAULT_CAMPAIGN_AUDIENCE,
        trackOpens: input.trackOpens,
        trackClicks: input.trackClicks,
        createdById: actorId,
      })
      .returning();
    if (!created) throw new Error('Unable to create campaign');
    return (await this.getCampaign(workspaceId, created.id)) ?? this.toCampaignDto(created);
  }

  async updateCampaign(workspaceId: string, campaignId: string, patch: CampaignPatch, options?: CampaignUpdateOptions): Promise<EmailCampaignDto | null> {
    if (options?.recipientSeeds) {
      const { expected, recipientSeeds } = options;
      return this.db.transaction(async tx => {
        const store = new DrizzleCampaignStore(tx);
        const updated = await store.updateCampaign(workspaceId, campaignId, patch, { expected });
        if (!updated) return null;
        await store.replacePendingCampaignRecipients(workspaceId, campaignId, recipientSeeds);
        return updated;
      });
    }
    const expected = options?.expected;
    const changedAt = expected ? Math.max(Date.now(), Date.parse(expected.updatedAt) + 1) : Date.now();
    const [updated] = await this.db
      .update(emailCampaigns)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
        ...(patch.previewText !== undefined ? { previewText: patch.previewText } : {}),
        ...(patch.senderProfileId !== undefined ? { senderProfileId: patch.senderProfileId } : {}),
        ...(patch.templateId !== undefined ? { templateId: patch.templateId } : {}),
        ...(patch.bodyHtml !== undefined ? { bodyHtml: patch.bodyHtml } : {}),
        ...(patch.bodyText !== undefined ? { bodyText: patch.bodyText } : {}),
        ...(patch.layoutStyle !== undefined ? { layoutStyle: patch.layoutStyle } : {}),
        ...(patch.audience !== undefined ? { audienceJson: patch.audience } : {}),
        ...(patch.trackOpens !== undefined ? { trackOpens: patch.trackOpens } : {}),
        ...(patch.trackClicks !== undefined ? { trackClicks: patch.trackClicks } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.scheduledAt !== undefined ? { scheduledAt: patch.scheduledAt ? new Date(patch.scheduledAt) : null } : {}),
        ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt ? new Date(patch.startedAt) : null } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt ? new Date(patch.completedAt) : null } : {}),
        ...(patch.pausedAt !== undefined ? { pausedAt: patch.pausedAt ? new Date(patch.pausedAt) : null } : {}),
        ...(patch.totalRecipients !== undefined ? { totalRecipients: patch.totalRecipients } : {}),
        ...(patch.sentCount !== undefined ? { sentCount: patch.sentCount } : {}),
        ...(patch.failedCount !== undefined ? { failedCount: patch.failedCount } : {}),
        ...(patch.skippedCount !== undefined ? { skippedCount: patch.skippedCount } : {}),
        updatedAt: new Date(changedAt),
      })
      .where(
        and(
          eq(emailCampaigns.workspaceId, workspaceId),
          eq(emailCampaigns.id, campaignId),
          expected && eq(emailCampaigns.status, expected.status),
          expected && sql`date_trunc('milliseconds', ${emailCampaigns.updatedAt}) = ${expected.updatedAt}::timestamptz`,
        ),
      )
      .returning();
    if (!updated) return null;
    const sender = updated.senderProfileId ? await this.getSenderProfile(workspaceId, updated.senderProfileId) : null;
    return this.toCampaignDto(updated, sender?.dto);
  }

  async deleteCampaign(workspaceId: string, campaignId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(emailCampaigns)
      .where(and(eq(emailCampaigns.workspaceId, workspaceId), eq(emailCampaigns.id, campaignId), ne(emailCampaigns.status, 'sending')))
      .returning({ id: emailCampaigns.id });
    return deleted.length > 0;
  }

  async listCampaignRecipients(workspaceId: string, campaignId: string): Promise<Array<CampaignRecipientDto & { trackingToken: string }>> {
    const rows = await this.db
      .select()
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.workspaceId, workspaceId), eq(campaignRecipients.campaignId, campaignId)));
    return rows.map(r => this.toRecipientDto(r));
  }

  async replacePendingCampaignRecipients(
    workspaceId: string,
    campaignId: string,
    seeds: CreateCampaignRecipientSeed[],
  ): Promise<Array<CampaignRecipientDto & { trackingToken: string }>> {
    await this.db
      .delete(campaignRecipients)
      .where(and(eq(campaignRecipients.workspaceId, workspaceId), eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, 'pending')));
    const existing = await this.db
      .select({ email: campaignRecipients.email })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.workspaceId, workspaceId), eq(campaignRecipients.campaignId, campaignId)));
    const existingEmails = new Set(existing.map(e => e.email.toLowerCase()));
    const toInsert: Array<typeof campaignRecipients.$inferInsert> = [];
    for (const s of seeds) {
      const em = s.email.trim().toLowerCase();
      if (!em || existingEmails.has(em)) continue;
      existingEmails.add(em);
      toInsert.push({
        workspaceId,
        campaignId,
        email: em,
        name: s.name,
        companyName: s.companyName,
        customerId: s.customerId ?? null,
        contactId: s.contactId ?? null,
        leadId: s.leadId ?? null,
        trackingToken: `cmp_${generateOpaqueToken(20)}`,
        status: s.status ?? 'pending',
        errorMessage: s.errorMessage ?? null,
      });
    }
    if (toInsert.length > 0) {
      for (let i = 0; i < toInsert.length; i += 200) {
        await this.db.insert(campaignRecipients).values(toInsert.slice(i, i + 200));
      }
    }
    return this.listCampaignRecipients(workspaceId, campaignId);
  }

  async updateRecipientDelivery(
    workspaceId: string,
    recipientId: string,
    patch: { status: CampaignRecipientStatus; providerMessageId?: string | null; errorMessage?: string | null; sentAt?: string | null },
  ): Promise<void> {
    await this.db
      .update(campaignRecipients)
      .set({
        status: patch.status,
        ...(patch.providerMessageId !== undefined ? { providerMessageId: patch.providerMessageId } : {}),
        ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        ...(patch.sentAt !== undefined ? { sentAt: patch.sentAt ? new Date(patch.sentAt) : null } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(campaignRecipients.workspaceId, workspaceId), eq(campaignRecipients.id, recipientId)));
  }

  async findRecipientByToken(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto; campaignId: string } | null> {
    const [row] = await this.db.select().from(campaignRecipients).where(eq(campaignRecipients.trackingToken, trackingToken)).limit(1);
    if (!row) return null;
    const { trackingToken: _t, ...dto } = this.toRecipientDto(row);
    return { workspaceId: row.workspaceId, recipient: dto, campaignId: row.campaignId };
  }

  async recordRecipientOpen(trackingToken: string): Promise<boolean> {
    const [row] = await this.db.select().from(campaignRecipients).where(eq(campaignRecipients.trackingToken, trackingToken)).limit(1);
    if (!row) return false;
    const now = new Date();
    const isFirst = !row.firstOpenedAt;
    await this.db
      .update(campaignRecipients)
      .set({
        ...(isFirst ? { firstOpenedAt: now } : {}),
        lastOpenedAt: now,
        openCount: sql`${campaignRecipients.openCount} + 1`,
        updatedAt: now,
      })
      .where(eq(campaignRecipients.id, row.id));
    await this.db
      .update(emailCampaigns)
      .set({
        openCount: sql`${emailCampaigns.openCount} + 1`,
        ...(isFirst ? { uniqueOpenCount: sql`${emailCampaigns.uniqueOpenCount} + 1` } : {}),
      })
      .where(eq(emailCampaigns.id, row.campaignId));
    return true;
  }

  async recordRecipientClick(trackingToken: string, url: string): Promise<boolean> {
    const [row] = await this.db.select().from(campaignRecipients).where(eq(campaignRecipients.trackingToken, trackingToken)).limit(1);
    if (!row) return false;
    const now = new Date();
    const isFirst = !row.firstClickedAt;
    const urls = Array.isArray(row.clickedUrlsJson) ? [...row.clickedUrlsJson] : [];
    if (!urls.includes(url)) urls.push(url);
    await this.db
      .update(campaignRecipients)
      .set({
        ...(isFirst ? { firstClickedAt: now } : {}),
        lastClickedAt: now,
        clickCount: sql`${campaignRecipients.clickCount} + 1`,
        clickedUrlsJson: urls,
        updatedAt: now,
      })
      .where(eq(campaignRecipients.id, row.id));
    await this.db
      .update(emailCampaigns)
      .set({
        clickCount: sql`${emailCampaigns.clickCount} + 1`,
        ...(isFirst ? { uniqueClickCount: sql`${emailCampaigns.uniqueClickCount} + 1` } : {}),
      })
      .where(eq(emailCampaigns.id, row.campaignId));
    return true;
  }

  async markRecipientUnsubscribed(trackingToken: string): Promise<{ workspaceId: string; recipient: CampaignRecipientDto } | null> {
    const [row] = await this.db.select().from(campaignRecipients).where(eq(campaignRecipients.trackingToken, trackingToken)).limit(1);
    if (!row) return null;
    const isFirst = !row.unsubscribedAt;
    const now = new Date();
    if (isFirst) {
      await this.db.update(campaignRecipients).set({ unsubscribedAt: now, status: 'unsubscribed', updatedAt: now }).where(eq(campaignRecipients.id, row.id));
      await this.db
        .update(emailCampaigns)
        .set({ unsubscribeCount: sql`${emailCampaigns.unsubscribeCount} + 1` })
        .where(eq(emailCampaigns.id, row.campaignId));
    }
    const { trackingToken: _t, ...dto } = this.toRecipientDto({
      ...row,
      ...(isFirst ? { unsubscribedAt: now, status: 'unsubscribed' } : {}),
    });
    return { workspaceId: row.workspaceId, recipient: dto };
  }

  async listUnsubscribes(workspaceId: string): Promise<CampaignUnsubscribeDto[]> {
    const rows = await this.db
      .select()
      .from(campaignUnsubscribes)
      .where(eq(campaignUnsubscribes.workspaceId, workspaceId))
      .orderBy(desc(campaignUnsubscribes.createdAt));
    return rows.map(r => ({
      id: r.id,
      email: r.email,
      reason: r.reason,
      source: r.source,
      campaignId: r.campaignId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async getSuppressedEmailSet(workspaceId: string): Promise<Set<string>> {
    const rows = await this.db
      .select({ email: campaignUnsubscribes.email })
      .from(campaignUnsubscribes)
      .where(eq(campaignUnsubscribes.workspaceId, workspaceId));
    return new Set(rows.map(r => r.email.toLowerCase()));
  }

  async isEmailSuppressed(workspaceId: string, email: string): Promise<boolean> {
    const [match] = await this.db
      .select({ id: campaignUnsubscribes.id })
      .from(campaignUnsubscribes)
      .where(and(eq(campaignUnsubscribes.workspaceId, workspaceId), eq(campaignUnsubscribes.email, email)))
      .limit(1);
    return Boolean(match);
  }

  async addUnsubscribe(
    workspaceId: string,
    input: { email: string; reason: string; source: string; campaignId?: string | null },
  ): Promise<CampaignUnsubscribeDto> {
    const email = input.email.trim().toLowerCase();
    const [existing] = await this.db
      .select()
      .from(campaignUnsubscribes)
      .where(and(eq(campaignUnsubscribes.workspaceId, workspaceId), eq(campaignUnsubscribes.email, email)))
      .limit(1);
    if (existing) {
      return {
        id: existing.id,
        email: existing.email,
        reason: existing.reason,
        source: existing.source,
        campaignId: existing.campaignId,
        createdAt: existing.createdAt.toISOString(),
      };
    }
    const [created] = await this.db
      .insert(campaignUnsubscribes)
      .values({
        workspaceId,
        email,
        reason: input.reason || '',
        source: input.source || 'link',
        campaignId: input.campaignId ?? null,
      })
      .returning();
    if (!created) throw new Error('Unable to record unsubscribe');
    return {
      id: created.id,
      email: created.email,
      reason: created.reason,
      source: created.source,
      campaignId: created.campaignId,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async removeUnsubscribe(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(campaignUnsubscribes)
      .where(and(eq(campaignUnsubscribes.workspaceId, workspaceId), eq(campaignUnsubscribes.id, id)))
      .returning({ id: campaignUnsubscribes.id });
    return deleted.length > 0;
  }
}

export { inArray };
