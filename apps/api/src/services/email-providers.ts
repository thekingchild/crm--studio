import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import type { EmailProviderType } from '@crm-studio/shared';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
}

export interface EmailSendRequest {
  fromName: string;
  fromEmail: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
  inReplyTo?: string;
  references?: string;
  headers?: Record<string, string>;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

export interface EmailSendResult {
  provider: EmailProviderType;
  messageId: string;
  raw?: unknown;
}

export interface DecryptedEmailConfig {
  provider: EmailProviderType;
  enabled: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  smtpHost: string;
  smtpAddress?: string;
  smtpRequireTls?: boolean;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  apiKey: string;
  sesRegion: string;
  sesAccessKeyId: string;
  sesSecretAccessKey: string;
}

export interface EmailTransportAdapter {
  readonly provider: EmailProviderType;
  send(config: DecryptedEmailConfig, request: EmailSendRequest): Promise<EmailSendResult>;
}

const EMAIL_HTTP_TIMEOUT_MS = 15_000;

function stripCrlf(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

function cleanEmailList(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  return list.map(stripCrlf).filter(Boolean);
}

function cleanEmailHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const cleanKey = stripCrlf(k);
    const cleanVal = stripCrlf(v);
    if (cleanKey && cleanVal) out[cleanKey] = cleanVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function formatFromAddress(req: EmailSendRequest): string {
  const safeName = stripCrlf(req.fromName).replace(/"/g, '').trim();
  const safeEmail = stripCrlf(req.fromEmail);
  return safeName ? `"${safeName}" <${safeEmail}>` : safeEmail;
}

/**
 * Compiles an RFC 5322 / MIME email buffer using Nodemailer's stream transport
 * (handles RFC 2047 UTF-8 headers, multipart/alternative, and binary attachments).
 */
export async function buildMimeMessage(req: EmailSendRequest): Promise<{ messageId: string; raw: Buffer }> {
  const cc = cleanEmailList(req.cc);
  const bcc = cleanEmailList(req.bcc);
  const headers = cleanEmailHeaders(req.headers);
  const transporter = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  const info = await transporter.sendMail({
    from: formatFromAddress(req),
    to: stripCrlf(req.to),
    ...(cc.length ? { cc } : {}),
    ...(bcc.length ? { bcc } : {}),
    ...(req.replyTo ? { replyTo: stripCrlf(req.replyTo) } : {}),
    ...(req.inReplyTo ? { inReplyTo: stripCrlf(req.inReplyTo) } : {}),
    ...(req.references ? { references: stripCrlf(req.references) } : {}),
    ...(headers ? { headers } : {}),
    subject: stripCrlf(req.subject),
    text: req.text || '',
    html: req.html || req.text || '',
    attachments: (req.attachments ?? []).map(a => ({
      filename: stripCrlf(a.filename),
      content: Buffer.from(a.content),
      contentType: stripCrlf(a.contentType),
    })),
  });
  const raw = Buffer.isBuffer(info.message) ? info.message : Buffer.from(String(info.message), 'utf8');
  return {
    messageId: info.messageId || `mime_${Date.now()}`,
    raw,
  };
}

/**
 * Standard SMTP transport backed by Nodemailer (supports STARTTLS, implicit TLS,
 * RFC 2047 UTF-8 headers, MIME attachments, and socket/greeting timeouts).
 */
export class SmtpEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'smtp';

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.smtpHost) throw new Error('SMTP host is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const port = config.smtpPort || 587;
    const transporter = nodemailer.createTransport({
      host: config.smtpAddress ?? config.smtpHost,
      ...(config.smtpAddress ? { tls: { servername: config.smtpHost } } : {}),
      requireTLS: Boolean(config.smtpAddress || config.smtpRequireTls),
      port,
      secure: config.smtpSecure || port === 465,
      auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
      connectionTimeout: EMAIL_HTTP_TIMEOUT_MS,
      greetingTimeout: EMAIL_HTTP_TIMEOUT_MS,
      socketTimeout: 20_000,
    });

    const cc = cleanEmailList(req.cc);
    const bcc = cleanEmailList(req.bcc);
    const headers = cleanEmailHeaders(req.headers);
    const info = await transporter.sendMail({
      from: formatFromAddress(req),
      to: stripCrlf(req.to),
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      ...(req.replyTo ? { replyTo: stripCrlf(req.replyTo) } : {}),
      ...(req.inReplyTo ? { inReplyTo: stripCrlf(req.inReplyTo) } : {}),
      ...(req.references ? { references: stripCrlf(req.references) } : {}),
      ...(headers ? { headers } : {}),
      subject: stripCrlf(req.subject),
      text: req.text || '',
      html: req.html || req.text || '',
      attachments: (req.attachments ?? []).map(a => ({
        filename: stripCrlf(a.filename),
        content: Buffer.from(a.content),
        contentType: stripCrlf(a.contentType),
      })),
    });

    return {
      provider: 'smtp',
      messageId: info.messageId || `smtp_${Date.now()}`,
      raw: { accepted: info.accepted, response: info.response },
    };
  }
}

/**
 * Resend transport backed by the official `resend` SDK (with injectable `fetchImpl` support for tests).
 */
export class ResendEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'resend';

  constructor(private readonly fetchImpl?: typeof fetch) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.apiKey) throw new Error('Resend API key is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const cc = cleanEmailList(req.cc);
    const bcc = cleanEmailList(req.bcc);
    const headers = cleanEmailHeaders({
      ...req.headers,
      ...(req.inReplyTo ? { 'In-Reply-To': req.inReplyTo, References: req.references || req.inReplyTo } : {}),
    });

    if (this.fetchImpl) {
      const res = await this.fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: formatFromAddress(req),
          to: [stripCrlf(req.to)],
          ...(cc.length ? { cc } : {}),
          ...(bcc.length ? { bcc } : {}),
          ...(req.replyTo ? { reply_to: stripCrlf(req.replyTo) } : {}),
          ...(headers ? { headers } : {}),
          subject: stripCrlf(req.subject),
          html: req.html,
          text: req.text,
          attachments: (req.attachments ?? []).map(a => ({
            filename: stripCrlf(a.filename),
            content: Buffer.from(a.content).toString('base64'),
            content_type: stripCrlf(a.contentType),
          })),
        }),
        signal: AbortSignal.timeout(EMAIL_HTTP_TIMEOUT_MS),
      });

      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) {
        throw new Error(data.message || `Resend returned HTTP ${res.status}`);
      }
      return {
        provider: 'resend',
        messageId: data.id || `resend_${Date.now()}`,
        raw: data,
      };
    }

    const resend = new Resend(config.apiKey);
    const { data, error } = await resend.emails.send({
      from: formatFromAddress(req),
      to: [stripCrlf(req.to)],
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      ...(req.replyTo ? { replyTo: stripCrlf(req.replyTo) } : {}),
      ...(headers ? { headers } : {}),
      subject: stripCrlf(req.subject),
      html: req.html,
      text: req.text,
      attachments: (req.attachments ?? []).map(a => ({
        filename: a.filename,
        content: Buffer.from(a.content),
        contentType: a.contentType,
      })),
    });

    if (error) {
      throw new Error(error.message || 'Resend email delivery failed');
    }

    return {
      provider: 'resend',
      messageId: data?.id || `resend_${Date.now()}`,
      raw: data,
    };
  }
}

export class PostmarkEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'postmark';

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.apiKey) throw new Error('Postmark Server Token is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const cc = cleanEmailList(req.cc);
    const bcc = cleanEmailList(req.bcc);
    const headers = cleanEmailHeaders({
      ...req.headers,
      ...(req.inReplyTo ? { 'In-Reply-To': req.inReplyTo, References: req.references || req.inReplyTo } : {}),
    });
    const res = await this.fetchImpl('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': config.apiKey,
      },
      body: JSON.stringify({
        From: formatFromAddress(req),
        To: stripCrlf(req.to),
        ...(cc.length ? { Cc: cc.join(', ') } : {}),
        ...(bcc.length ? { Bcc: bcc.join(', ') } : {}),
        ...(req.replyTo ? { ReplyTo: stripCrlf(req.replyTo) } : {}),
        ...(headers ? { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
        Subject: stripCrlf(req.subject),
        HtmlBody: req.html,
        TextBody: req.text,
        Attachments: (req.attachments ?? []).map(a => ({
          Name: a.filename,
          Content: Buffer.from(a.content).toString('base64'),
          ContentType: a.contentType,
        })),
      }),
      signal: AbortSignal.timeout(EMAIL_HTTP_TIMEOUT_MS),
    });

    const data = (await res.json().catch(() => ({}))) as { MessageID?: string; Message?: string };
    if (!res.ok) {
      throw new Error(data.Message || `Postmark returned HTTP ${res.status}`);
    }
    return {
      provider: 'postmark',
      messageId: data.MessageID || `postmark_${Date.now()}`,
      raw: data,
    };
  }
}

/**
 * Amazon SES v2 transport backed by `@aws-sdk/client-sesv2` + Nodemailer RFC 5322 MIME compilation.
 */
export class SesEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'ses';

  constructor(private readonly sesClientFactory?: (region: string, accessKeyId: string, secretAccessKey: string) => SESv2Client) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.sesAccessKeyId || !config.sesSecretAccessKey) {
      throw new Error('AWS SES access key ID and secret access key are required');
    }
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const region = config.sesRegion || 'us-east-1';
    const client =
      this.sesClientFactory?.(region, config.sesAccessKeyId, config.sesSecretAccessKey) ??
      new SESv2Client({
        region,
        credentials: {
          accessKeyId: config.sesAccessKeyId,
          secretAccessKey: config.sesSecretAccessKey,
        },
        maxAttempts: 3,
      });

    const cc = cleanEmailList(req.cc);
    const bcc = cleanEmailList(req.bcc);
    const { raw } = await buildMimeMessage(req);
    const out = await client.send(
      new SendEmailCommand({
        FromEmailAddress: formatFromAddress(req),
        Destination: {
          ToAddresses: [stripCrlf(req.to)],
          ...(cc.length ? { CcAddresses: cc } : {}),
          ...(bcc.length ? { BccAddresses: bcc } : {}),
        },
        Content: {
          Raw: {
            Data: new Uint8Array(raw),
          },
        },
      }),
      { abortSignal: AbortSignal.timeout(EMAIL_HTTP_TIMEOUT_MS) },
    );

    return {
      provider: 'ses',
      messageId: out.MessageId || `ses_${Date.now()}`,
      raw: out,
    };
  }
}

export class EmailTransportRegistry {
  private readonly adapters = new Map<EmailProviderType, EmailTransportAdapter>();

  constructor(customAdapters?: Partial<Record<EmailProviderType, EmailTransportAdapter>>) {
    this.adapters.set('smtp', customAdapters?.smtp ?? new SmtpEmailTransport());
    this.adapters.set('resend', customAdapters?.resend ?? new ResendEmailTransport());
    this.adapters.set('postmark', customAdapters?.postmark ?? new PostmarkEmailTransport());
    this.adapters.set('ses', customAdapters?.ses ?? new SesEmailTransport());
  }

  get(provider: EmailProviderType): EmailTransportAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) throw new Error(`Unsupported email provider: ${provider}`);
    return adapter;
  }
}
