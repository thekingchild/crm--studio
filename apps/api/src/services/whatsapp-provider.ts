import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  whatsappGraphVersionPattern,
  whatsappMetaIdPattern,
  type NotificationDeliveryStatus,
  type WhatsappCatalogTemplate,
  type WhatsappConnectionCheckDto,
} from '@crm-studio/shared';
import { decodeWhatsAppTemplate, WhatsAppTemplateError, type WhatsAppTemplateComponent } from './whatsapp-template.js';

export interface DecryptedWhatsappConfig {
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  apiVersion: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  defaultLanguage: string;
  sendPdfDocuments: boolean;
}

export interface WhatsAppSendRequest {
  toPhone: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  ctaUrl?: string;
  ctaSuffix?: string;
  templateComponents?: WhatsAppTemplateComponent[];
  ctaLabel?: string;
  fallbackText: string;
  document?: {
    filename: string;
    caption?: string;
    linkUrl?: string;
    bytes?: Uint8Array;
  };
}

export interface WhatsAppSendResult {
  messageId: string;
  status?: 'sent' | 'held';
  documentMessageId?: string;
  documentStatus?: 'sent' | 'held' | 'failed' | 'uncertain';
  documentError?: string;
  raw?: unknown;
}

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    public readonly status: 'failed' | 'uncertain',
  ) {
    super(message);
  }
}

export interface ParsedWhatsAppStatusEvent {
  providerMessageId: string;
  phoneNumberId?: string;
  status: NotificationDeliveryStatus;
  recipientPhone: string;
  timestampIso: string;
  errorMessage?: string;
}

export interface WhatsAppDocumentTemplateInput {
  name: string;
  language: string;
  category: 'UTILITY';
  components: Array<Record<string, unknown>>;
}

export interface WhatsAppProviderAdapter {
  checkConnection(config: DecryptedWhatsappConfig): Promise<WhatsappConnectionCheckDto>;
  listTemplates(
    config: DecryptedWhatsappConfig,
    options?: { after?: string; name?: string },
  ): Promise<{ templates: WhatsappCatalogTemplate[]; next: string | null }>;
  createTemplate?(config: DecryptedWhatsappConfig, input: WhatsAppDocumentTemplateInput): Promise<{ id: string; status: string; category: string }>;
  send(config: DecryptedWhatsappConfig, req: WhatsAppSendRequest): Promise<WhatsAppSendResult>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): boolean;
  parseStatusWebhook(payload: unknown): ParsedWhatsAppStatusEvent[];
}

export function normalizeWhatsAppPhone(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

export class MetaWhatsAppProvider implements WhatsAppProviderAdapter {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async listTemplates(config: DecryptedWhatsappConfig, options?: { after?: string; name?: string }) {
    if (!config.accessToken || !whatsappMetaIdPattern.test(config.wabaId) || !whatsappGraphVersionPattern.test(config.apiVersion)) {
      throw new WhatsAppTemplateError('Save a valid WhatsApp Business Account ID, Graph API version, and access token first.');
    }
    const query = new URLSearchParams({ fields: 'id,name,language,status,category,components', limit: options?.name ? '100' : '50' });
    if (options?.after) query.set('after', options.after);
    if (options?.name) query.set('name', options.name);
    let response: Response;
    try {
      response = await this.fetchImpl(`https://graph.facebook.com/${config.apiVersion}/${config.wabaId}/message_templates?${query}`, {
        headers: { Authorization: `Bearer ${config.accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new WhatsAppTemplateError('Could not read templates from Meta. Check the connection and try again.');
    }
    const result = (await response.json().catch(() => null)) as { data?: unknown[]; paging?: { next?: string; cursors?: { after?: string } } } | null;
    if (!response.ok || !Array.isArray(result?.data)) {
      throw new WhatsAppTemplateError(
        `Meta could not list this account’s templates (HTTP ${response.status}). Check the account ID and template-read permission.`,
      );
    }
    return {
      templates: result.data.map(decodeWhatsAppTemplate).filter((row): row is WhatsappCatalogTemplate => row !== null),
      next: result.paging?.next ? (result.paging.cursors?.after ?? null) : null,
    };
  }

  async createTemplate(config: DecryptedWhatsappConfig, input: WhatsAppDocumentTemplateInput) {
    if (!config.accessToken || !whatsappMetaIdPattern.test(config.wabaId) || !whatsappGraphVersionPattern.test(config.apiVersion)) {
      throw new WhatsAppTemplateError('Save a valid WhatsApp Business Account ID, Graph API version, and access token first.');
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`https://graph.facebook.com/${config.apiVersion}/${config.wabaId}/message_templates`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new WhatsAppTemplateError('Meta did not confirm template creation. Refresh the catalog before retrying.');
    }
    const body = (await response.json().catch(() => null)) as { id?: string; status?: string; category?: string } | null;
    if (!response.ok || !body?.id || !whatsappMetaIdPattern.test(body.id)) {
      throw new WhatsAppTemplateError(
        `Meta did not create the template (HTTP ${response.status}). Check template management permissions and WhatsApp Manager.`,
      );
    }
    return { id: body.id, status: body.status ?? 'PENDING', category: body.category ?? 'UTILITY' };
  }

  async checkConnection(config: DecryptedWhatsappConfig): Promise<WhatsappConnectionCheckDto> {
    const check = async (id: string, suffix: string, label: string): Promise<WhatsappConnectionCheckDto['sender']> => {
      if (!config.accessToken || !whatsappMetaIdPattern.test(id) || !whatsappGraphVersionPattern.test(config.apiVersion)) {
        return { state: 'failed', detail: `Check the ${label} ID, saved access token, and Graph API version.` };
      }
      try {
        const response = await this.fetchImpl(`https://graph.facebook.com/${config.apiVersion}/${id}${suffix}`, {
          headers: { Authorization: `Bearer ${config.accessToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await response.json()) as {
          id?: string;
          verified_name?: string;
          display_phone_number?: string;
          data?: unknown[];
        };
        if (response.ok && label === 'sender' && body.id === id && body.display_phone_number) {
          return { state: 'verified', detail: [body.verified_name, body.display_phone_number].filter(Boolean).join(' · ') };
        }
        if (response.ok && label === 'template account' && Array.isArray(body.data)) {
          return { state: 'verified', detail: 'Meta allows this token to read the account’s templates.' };
        }
        return { state: 'failed', detail: `Meta could not verify ${label} access (HTTP ${response.status}). Check the ID and the token’s permissions.` };
      } catch {
        return { state: 'failed', detail: `Could not check ${label} access. Check the connection to Meta and try again.` };
      }
    };
    const [sender, templates] = await Promise.all([
      check(config.phoneNumberId, '?fields=id,verified_name,display_phone_number', 'sender'),
      config.wabaId
        ? check(config.wabaId, '/message_templates?fields=id&limit=1', 'template account')
        : { state: 'not_configured' as const, detail: 'Add the WhatsApp Business Account ID to check access to its templates.' },
    ]);
    return { sender, templates };
  }

  private async postMessage(messagesUrl: string, accessToken: string, body: Record<string, unknown>): Promise<{ messageId: string; status: 'sent' | 'held' }> {
    let response: Response;
    try {
      response = await this.fetchImpl(messagesUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new WhatsAppSendError('Meta did not return a send result. Check for delivery before sending again.', 'uncertain');
    }
    const data = (await response.json().catch(() => null)) as {
      messages?: Array<{ id?: string; message_status?: string }>;
      error?: { code?: number; fbtrace_id?: string };
    } | null;
    if (!response.ok) {
      if (response.status >= 500 || response.status === 408) {
        throw new WhatsAppSendError(`Meta returned HTTP ${response.status}. Acceptance is unknown. Check for delivery before sending again.`, 'uncertain');
      }
      const code = typeof data?.error?.code === 'number' ? ` (Meta code ${data.error.code})` : '';
      const traceId = data?.error?.fbtrace_id;
      const trace = typeof traceId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(traceId) ? ` Meta support trace ID: ${traceId}.` : '';
      throw new WhatsAppSendError(`Meta rejected the message${code}. Check the sender, recipient, and approved template before retrying.${trace}`, 'failed');
    }
    const message = data?.messages?.[0];
    if (typeof message?.id !== 'string' || !message.id.startsWith('wamid.')) {
      throw new WhatsAppSendError('Meta’s response did not include a WhatsApp message ID. Check for delivery before sending again.', 'uncertain');
    }
    return { messageId: message.id, status: message.message_status === 'held_for_quality_assessment' ? 'held' : 'sent' };
  }

  async send(config: DecryptedWhatsappConfig, req: WhatsAppSendRequest): Promise<WhatsAppSendResult> {
    if (!whatsappMetaIdPattern.test(config.phoneNumberId) || !config.accessToken || !whatsappGraphVersionPattern.test(config.apiVersion)) {
      throw new WhatsAppSendError('Set a valid Phone Number ID, Graph API version, and access token in WhatsApp settings.', 'failed');
    }
    const to = normalizeWhatsAppPhone(req.toPhone);
    if (to.length < 7) {
      throw new WhatsAppSendError('The recipient needs a WhatsApp phone number with its country code.', 'failed');
    }

    const version = config.apiVersion || 'v21.0';
    const messagesUrl = `https://graph.facebook.com/${version}/${encodeURIComponent(config.phoneNumberId)}/messages`;

    const components: Array<Record<string, unknown>> = [];
    if (req.bodyParams.length > 0) {
      components.push({
        type: 'body',
        parameters: req.bodyParams.map(text => ({ type: 'text', text: text.slice(0, 1024) })),
      });
    }
    if (req.ctaSuffix || req.ctaUrl) {
      // Meta interactive URL CTA button component
      const urlParam = req.ctaSuffix ?? (req.ctaUrl?.replace(/^https?:\/\/[^/]+/, '') || req.ctaUrl);
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: urlParam }],
      });
    }

    const primaryBody = req.templateName
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'template',
          template: {
            name: req.templateName,
            language: { code: req.languageCode || config.defaultLanguage || 'en_US' },
            ...((req.templateComponents ?? components).length > 0 ? { components: req.templateComponents ?? components } : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: {
            preview_url: Boolean(req.ctaUrl),
            body: req.fallbackText,
          },
        };

    const primary = await this.postMessage(messagesUrl, config.accessToken, primaryBody);
    if (!config.sendPdfDocuments || !req.document || (!req.document.bytes && !req.document.linkUrl) || primary.status === 'held') {
      return primary;
    }
    try {
      let mediaId: string | undefined;
      if (req.document.bytes) {
        const mediaUrl = `https://graph.facebook.com/${version}/${encodeURIComponent(config.phoneNumberId)}/media`;
        const form = new FormData();
        form.append('messaging_product', 'whatsapp');
        form.append('type', 'application/pdf');
        const copy = new Uint8Array(req.document.bytes.byteLength);
        copy.set(req.document.bytes);
        form.append('file', new Blob([copy.buffer], { type: 'application/pdf' }), req.document.filename);
        const uploadRes = await this.fetchImpl(mediaUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.accessToken}` },
          body: form,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
        const uploadData = (await uploadRes.json().catch(() => ({}))) as { id?: string };
        if (uploadRes.ok && uploadData.id) {
          mediaId = uploadData.id;
        }
      }

      if (mediaId || req.document.linkUrl) {
        const docPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'document',
          document: {
            ...(mediaId ? { id: mediaId } : { link: req.document.linkUrl }),
            filename: req.document.filename,
            ...(req.document.caption ? { caption: req.document.caption } : {}),
          },
        };
        const document = await this.postMessage(messagesUrl, config.accessToken, docPayload);
        return { ...primary, documentMessageId: document.messageId, documentStatus: document.status };
      }
      return { ...primary, documentStatus: 'failed', documentError: 'Meta did not accept the PDF upload. The message link is still available.' };
    } catch (error) {
      return {
        ...primary,
        documentStatus: error instanceof WhatsAppSendError ? error.status : 'failed',
        documentError: error instanceof WhatsAppSendError ? error.message : 'Could not upload the PDF to Meta. The message link is still available.',
      };
    }
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): boolean {
    if (!appSecret) return false;
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
    const providedHex = signatureHeader.slice('sha256='.length).trim();
    const expectedHex = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
    try {
      const a = Buffer.from(providedHex, 'hex');
      const b = Buffer.from(expectedHex, 'hex');
      if (a.length !== b.length) return false;
      return timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  parseStatusWebhook(payload: unknown): ParsedWhatsAppStatusEvent[] {
    const events: ParsedWhatsAppStatusEvent[] = [];
    const root = payload as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            metadata?: { phone_number_id?: string };
            statuses?: Array<{
              id?: string;
              status?: string;
              timestamp?: string;
              recipient_id?: string;
              errors?: Array<{ title?: string; message?: string; code?: number }>;
            }>;
          };
        }>;
      }>;
    };

    for (const entry of root?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        for (const st of change?.value?.statuses ?? []) {
          if (!st.id || !st.status) continue;
          const mapped: NotificationDeliveryStatus | null =
            st.status === 'sent' ? 'sent' : st.status === 'delivered' ? 'delivered' : st.status === 'read' ? 'read' : st.status === 'failed' ? 'failed' : null;
          if (!mapped) continue;
          const tsSec = st.timestamp ? Number(st.timestamp) : NaN;
          const timestampIso = Number.isFinite(tsSec) ? new Date(tsSec * 1000).toISOString() : new Date().toISOString();
          const errMsg = st.errors
            ?.map(e => e.message || e.title || (e.code ? `Code ${e.code}` : ''))
            .filter(Boolean)
            .join('; ');
          events.push({
            providerMessageId: st.id,
            phoneNumberId: change.value?.metadata?.phone_number_id,
            status: mapped,
            recipientPhone: st.recipient_id ?? '',
            timestampIso,
            ...(errMsg ? { errorMessage: errMsg } : {}),
          });
        }
      }
    }
    return events;
  }
}
