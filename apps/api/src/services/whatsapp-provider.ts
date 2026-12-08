import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NotificationDeliveryStatus } from '@crm-studio/shared';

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
  documentMessageId?: string;
  raw?: unknown;
}

export interface ParsedWhatsAppStatusEvent {
  providerMessageId: string;
  status: NotificationDeliveryStatus;
  recipientPhone: string;
  timestampIso: string;
  errorMessage?: string;
}

export interface WhatsAppProviderAdapter {
  send(config: DecryptedWhatsappConfig, req: WhatsAppSendRequest): Promise<WhatsAppSendResult>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): boolean;
  parseStatusWebhook(payload: unknown): ParsedWhatsAppStatusEvent[];
}

export function normalizeWhatsAppPhone(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

export class MetaWhatsAppProvider implements WhatsAppProviderAdapter {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(config: DecryptedWhatsappConfig, req: WhatsAppSendRequest): Promise<WhatsAppSendResult> {
    if (!config.phoneNumberId || !config.accessToken) {
      throw new Error('Meta WhatsApp Cloud API Phone Number ID and Permanent Access Token are required');
    }
    const to = normalizeWhatsAppPhone(req.toPhone);
    if (to.length < 7) {
      throw new Error('Recipient WhatsApp phone number is invalid');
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
    if (req.ctaUrl) {
      // Meta interactive URL CTA button component
      const urlParam = req.ctaUrl.replace(/^https?:\/\/[^/]+/, '') || req.ctaUrl;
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
            ...(components.length > 0 ? { components } : {}),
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

    const primaryRes = await this.fetchImpl(messagesUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(primaryBody),
      signal: AbortSignal.timeout(15_000),
    });

    const primaryData = (await primaryRes.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!primaryRes.ok) {
      throw new Error(primaryData.error?.message || `Meta WhatsApp API returned HTTP ${primaryRes.status}`);
    }
    const messageId = primaryData.messages?.[0]?.id || `wamid_${Date.now()}`;

    let documentMessageId: string | undefined;
    if (config.sendPdfDocuments && req.document && (req.document.bytes || req.document.linkUrl)) {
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
        const docRes = await this.fetchImpl(messagesUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(docPayload),
          signal: AbortSignal.timeout(15_000),
        });
        const docData = (await docRes.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> };
        if (docRes.ok) {
          documentMessageId = docData.messages?.[0]?.id;
        }
      }
    }

    return {
      messageId,
      documentMessageId,
      raw: primaryData,
    };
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
