import { createHash, createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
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

function encodeBase64Lines(bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

export function buildMimeMessage(req: EmailSendRequest): { messageId: string; raw: string } {
  const domain = req.fromEmail.includes('@') ? req.fromEmail.split('@')[1] : 'crm-studio.local';
  const messageId = `<${Date.now()}.${randomBytes(8).toString('hex')}@${domain}>`;
  const mixedBoundary = `----=_CRMStudio_Mix_${randomBytes(6).toString('hex')}`;
  const altBoundary = `----=_CRMStudio_Alt_${randomBytes(6).toString('hex')}`;
  const safeFromName = req.fromName.replace(/[\r\n"]/g, '');
  const safeSubject = req.subject.replace(/[\r\n]/g, ' ');

  const headers = [
    `From: "${safeFromName}" <${req.fromEmail}>`,
    `To: <${req.to}>`,
    ...(req.replyTo ? [`Reply-To: <${req.replyTo}>`] : []),
    `Subject: ${safeSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];

  const altPart = [
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodeBase64Lines(Buffer.from(req.text || '', 'utf8')),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodeBase64Lines(Buffer.from(req.html || req.text || '', 'utf8')),
    '',
    `--${altBoundary}--`,
  ].join('\r\n');

  if (!req.attachments || req.attachments.length === 0) {
    return {
      messageId,
      raw: `${headers.join('\r\n')}\r\n${altPart}\r\n`,
    };
  }

  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    altPart,
  ];

  for (const att of req.attachments) {
    const safeFilename = att.filename.replace(/["\r\n]/g, '_');
    parts.push(
      '',
      `--${mixedBoundary}`,
      `Content-Type: ${att.contentType}; name="${safeFilename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFilename}"`,
      '',
      encodeBase64Lines(att.content),
    );
  }

  parts.push('', `--${mixedBoundary}--`, '');
  return { messageId, raw: parts.join('\r\n') };
}

class SmtpConnection {
  private buffer = '';
  private queue: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];

  constructor(private socket: net.Socket | tls.TLSSocket) {
    this.attachListeners(socket);
  }

  private attachListeners(sock: net.Socket | tls.TLSSocket) {
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.flush();
    });
    sock.on('error', err => {
      const pending = this.queue.splice(0);
      for (const item of pending) item.reject(err);
    });
  }

  private flush() {
    while (this.queue.length > 0) {
      const lines = this.buffer.split('\r\n');
      if (lines.length < 2) return;
      let completeIdx = -1;
      for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i]!;
        if (/^\d{3} /.test(line)) {
          completeIdx = i;
          break;
        }
      }
      if (completeIdx === -1) return;
      const response = lines.slice(0, completeIdx + 1).join('\r\n');
      this.buffer = lines.slice(completeIdx + 1).join('\r\n');
      const next = this.queue.shift();
      next?.resolve(response);
    }
  }

  readResponse(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.flush();
    });
  }

  async command(cmd: string, expectedPrefixes: string[]): Promise<string> {
    this.socket.write(`${cmd}\r\n`);
    const resp = await this.readResponse();
    if (!expectedPrefixes.some(p => resp.startsWith(p))) {
      throw new Error(`SMTP error for "${cmd.split(' ')[0]}": ${resp}`);
    }
    return resp;
  }

  async upgradeStartTls(host: string): Promise<void> {
    const rawSocket = this.socket;
    rawSocket.removeAllListeners('data');
    rawSocket.removeAllListeners('error');
    const tlsSocket = tls.connect({ socket: rawSocket, servername: host });
    await new Promise<void>((resolve, reject) => {
      tlsSocket.once('secureConnect', resolve);
      tlsSocket.once('error', reject);
    });
    this.socket = tlsSocket;
    this.buffer = '';
    this.attachListeners(tlsSocket);
  }

  async sendData(rawMime: string): Promise<string> {
    const dotStuffed = rawMime.replace(/(^|\r\n)\./g, '$1..');
    this.socket.write(`${dotStuffed}\r\n.\r\n`);
    const resp = await this.readResponse();
    if (!resp.startsWith('250')) {
      throw new Error(`SMTP DATA rejected: ${resp}`);
    }
    return resp;
  }

  close() {
    this.socket.end();
  }
}

export class SmtpEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'smtp';

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.smtpHost) throw new Error('SMTP host is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const socket = config.smtpSecure
      ? tls.connect({ host: config.smtpHost, port: config.smtpPort, servername: config.smtpHost })
      : net.connect({ host: config.smtpHost, port: config.smtpPort });

    socket.setTimeout(15_000, () => socket.destroy(new Error('SMTP connection timed out')));

    await new Promise<void>((resolve, reject) => {
      socket.once(config.smtpSecure ? 'secureConnect' : 'connect', resolve);
      socket.once('error', reject);
    });

    const conn = new SmtpConnection(socket);
    try {
      const greeting = await conn.readResponse();
      if (!greeting.startsWith('220')) throw new Error(`SMTP unexpected greeting: ${greeting}`);

      const ehloDomain = config.fromEmail.split('@')[1] || 'localhost';
      let ehloResp = await conn.command(`EHLO ${ehloDomain}`, ['250']);

      if (!config.smtpSecure && ehloResp.toUpperCase().includes('STARTTLS')) {
        await conn.command('STARTTLS', ['220']);
        await conn.upgradeStartTls(config.smtpHost);
        ehloResp = await conn.command(`EHLO ${ehloDomain}`, ['250']);
      }

      if (config.smtpUser && config.smtpPass) {
        if (ehloResp.toUpperCase().includes('PLAIN')) {
          const authToken = Buffer.from(`\u0000${config.smtpUser}\u0000${config.smtpPass}`, 'utf8').toString('base64');
          await conn.command(`AUTH PLAIN ${authToken}`, ['235']);
        } else {
          await conn.command('AUTH LOGIN', ['334']);
          await conn.command(Buffer.from(config.smtpUser, 'utf8').toString('base64'), ['334']);
          await conn.command(Buffer.from(config.smtpPass, 'utf8').toString('base64'), ['235']);
        }
      }

      await conn.command(`MAIL FROM:<${req.fromEmail}>`, ['250']);
      await conn.command(`RCPT TO:<${req.to}>`, ['250', '251']);
      await conn.command('DATA', ['354']);

      const { messageId, raw } = buildMimeMessage(req);
      const dataResp = await conn.sendData(raw);
      await conn.command('QUIT', ['221']).catch(() => undefined);
      return { provider: 'smtp', messageId, raw: dataResp };
    } finally {
      conn.close();
    }
  }
}

export class ResendEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'resend';

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.apiKey) throw new Error('Resend API key is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${req.fromName} <${req.fromEmail}>`,
        to: [req.to],
        ...(req.replyTo ? { reply_to: req.replyTo } : {}),
        subject: req.subject,
        html: req.html,
        text: req.text,
        attachments: (req.attachments ?? []).map(a => ({
          filename: a.filename,
          content: Buffer.from(a.content).toString('base64'),
          content_type: a.contentType,
        })),
      }),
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
}

export class PostmarkEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'postmark';

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.apiKey) throw new Error('Postmark Server Token is not configured');
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const res = await this.fetchImpl('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': config.apiKey,
      },
      body: JSON.stringify({
        From: `${req.fromName} <${req.fromEmail}>`,
        To: req.to,
        ...(req.replyTo ? { ReplyTo: req.replyTo } : {}),
        Subject: req.subject,
        HtmlBody: req.html,
        TextBody: req.text,
        Attachments: (req.attachments ?? []).map(a => ({
          Name: a.filename,
          Content: Buffer.from(a.content).toString('base64'),
          ContentType: a.contentType,
        })),
      }),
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

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

export class SesEmailTransport implements EmailTransportAdapter {
  readonly provider: EmailProviderType = 'ses';

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(config: DecryptedEmailConfig, req: EmailSendRequest): Promise<EmailSendResult> {
    if (!config.sesAccessKeyId || !config.sesSecretAccessKey) {
      throw new Error('AWS SES access key ID and secret access key are required');
    }
    if (!config.fromEmail) throw new Error('Sender email (fromEmail) is required');

    const region = config.sesRegion || 'us-east-1';
    const host = `email.${region}.amazonaws.com`;
    const canonicalUri = '/v2/email/outbound-emails';
    const url = `https://${host}${canonicalUri}`;

    const { raw } = buildMimeMessage(req);
    const body = JSON.stringify({
      FromEmailAddress: `${req.fromName} <${req.fromEmail}>`,
      Destination: { ToAddresses: [req.to] },
      Content: {
        Raw: {
          Data: Buffer.from(raw, 'utf8').toString('base64'),
        },
      },
    });

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(body);
    const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = ['POST', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

    const credentialScope = `${dateStamp}/${region}/ses/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmacSha256(`AWS4${config.sesSecretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, 'ses');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${config.sesAccessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: host,
        'X-Amz-Date': amzDate,
        'X-Amz-Content-Sha256': payloadHash,
        Authorization: authorization,
      },
      body,
    });

    const data = (await res.json().catch(() => ({}))) as { MessageId?: string; message?: string };
    if (!res.ok) {
      throw new Error(data.message || `Amazon SES returned HTTP ${res.status}`);
    }
    return {
      provider: 'ses',
      messageId: data.MessageId || `ses_${Date.now()}`,
      raw: data,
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
