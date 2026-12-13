import { randomUUID } from 'node:crypto';
import { GetAccountCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import nodemailer from 'nodemailer';
import type { RotationField, RotationTarget } from '@crm-studio/shared';
import { testImapConnection } from '../lib/imap-test.js';
import { assertSafeHost, requestPublicUrl } from '../lib/ssrf.js';
import { decryptSecret } from '../lib/crypto.js';
import { signWebhookPayload } from './webhook-dispatcher.js';
import type { Connection } from './credential-store.js';

export function column(c: Connection, field: RotationField) {
  if (c.kind === 'api_key') return 'keyHash';
  if (field === 'signingSecret') return 'signingSecret' in c.row ? 'signingSecret' : 'secretEnc';
  return field === 'sesAccessKeyId' ? field : field + 'Enc';
}
export function describe(c: Connection): Pick<RotationTarget, 'label' | 'verification' | 'fields'> | undefined {
  const { row: r, kind } = c;
  function existing(label: string, verification: string, ...keys: RotationField[]) {
    const fields = keys.filter(k => !!r[column(c, k)]);
    if (fields.length) return { label, verification, fields };
  }
  const handoff = 'CRM checks encrypted storage only. Verify the new value with the provider and keep a working owner session before switching.';
  switch (kind) {
    case 'email':
    case 'sender': {
      if (r.transportMode === 'workspace_default') return;
      const name = (kind === 'sender' ? 'Campaign · ' + r.name : 'Workspace email') + ' · ' + r.provider;
      switch (r.provider) {
        case 'smtp':
          return existing(name, 'Verify SMTP authentication over TLS without sending mail.', 'smtpPass');
        case 'ses':
          return existing(name, 'Check SES account access with both replacement keys.', 'sesAccessKeyId', 'sesSecretAccessKey');
        case 'resend':
        case 'postmark':
          return existing(name, 'Check provider read access without sending email. A send-only key may not have read permission.', 'apiKey');
        default:
          return;
      }
    }
    case 'gateway':
      if (!['paystack', 'flutterwave'].includes(String(r.provider))) return;
      return existing(
        'Payments · ' + r.provider + ' · ' + r.mode,
        'Check replacement API access with a read-only request. Verify webhook and encryption secrets separately with the provider.',
        'secretKey',
        'webhookSecret',
        'encryptionKey',
      );
    case 'whatsapp':
      return existing(
        'WhatsApp',
        'Check a new access token against the configured phone ID. Verify app and callback secrets separately with Meta.',
        'accessToken',
        'appSecret',
        'webhookVerifyToken',
      );
    case 'department':
      return existing('Department · ' + r.name, 'Check mailbox authentication over TLS.', 'imapPassword');
    case 'piping':
      return existing('Inbound email', 'Test new IMAP passwords over TLS. Confirm any shared webhook secret with the sender.', 'imapPassword', 'webhookSecret');
    case 'webhook':
      return existing(
        'Webhook · ' + r.name,
        'Send a signed webhook.test event over HTTPS. Configure the receiver to accept both secrets first.',
        'signingSecret',
      );
    case 'googleAuth':
      return existing('Google OAuth', handoff, 'clientSecret');
    case 'turnstile':
      return existing('Cloudflare Turnstile', handoff, 'secretKey');
    case 'api_key':
      if (r.revokedAt || (r.expiresAt && new Date(String(r.expiresAt)).getTime() <= Date.now())) return;
      return existing(
        'API / MCP · ' + r.name,
        'Use crm_live_ followed by 32 random base64url characters from your secret manager. CRM checks the format and hash. Switching immediately disables the other key. Update the client and verify access before retirement.',
        'apiKey',
      );
  }
}

async function read(url: string, token: string, postmark = false) {
  const response = await fetch(url, {
    headers: postmark ? { 'X-Postmark-Server-Token': token } : { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error();
}

// Only fixed provider origins or the existing, validated destination can receive a probe.
// Do not persist or relay the provider's error, headers, signature or response body.
export async function probeCredential(c: Connection, fields: RotationField[], key: string) {
  const r = c.row;
  const text = (name: string) => String(r[name] ?? '');
  const value = (field: RotationField) => {
    const name = column(c, field);
    const raw = text(name);
    return name.endsWith('Enc') ? decryptSecret(raw, key) : raw;
  };
  for (const field of fields) if (!value(field).trim()) throw new Error();
  if (c.kind === 'api_key') {
    if (!/^[a-f0-9]{64}$/.test(value('apiKey'))) throw new Error();
    return;
  }
  if (fields.includes('apiKey')) {
    if (r.provider === 'resend') await read('https://api.resend.com/domains', value('apiKey'));
    else await read('https://api.postmarkapp.com/server', value('apiKey'), true);
  }
  if (fields.includes('smtpPass')) {
    if (!r.smtpUser) throw new Error();
    const host = text('smtpHost');
    const smtp = nodemailer.createTransport({
      host: await assertSafeHost(host),
      port: Number(r.smtpPort),
      secure: !!r.smtpSecure || r.smtpPort === 465,
      requireTLS: true,
      tls: { servername: host },
      auth: { user: text('smtpUser'), pass: value('smtpPass') },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
    try {
      await smtp.verify();
    } finally {
      smtp.close();
    }
  }
  if (fields.includes('sesSecretAccessKey')) {
    const region = text('sesRegion') || 'us-east-1';
    if (!/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region)) throw new Error();
    const ses = new SESv2Client({
      region,
      ignoreConfiguredEndpointUrls: true,
      maxAttempts: 1,
      credentials: { accessKeyId: value('sesAccessKeyId'), secretAccessKey: value('sesSecretAccessKey') },
    });
    try {
      await ses.send(new GetAccountCommand({}), { abortSignal: AbortSignal.timeout(10000) });
    } finally {
      ses.destroy();
    }
  }
  if (fields.includes('imapPassword')) {
    if (!r.imapSecure) throw new Error();
    const result = await testImapConnection({
      host: text('imapHost'),
      port: Number(r.imapPort),
      secure: true,
      user: text('imapUser'),
      password: value('imapPassword'),
      folder: text('imapFolder') || 'INBOX',
    });
    if (!result.ok) throw new Error();
  }
  if (c.kind === 'gateway' && fields.includes('secretKey')) {
    await read(r.provider === 'paystack' ? 'https://api.paystack.co/balance' : 'https://api.flutterwave.com/v3/balances', value('secretKey'));
  }
  if (fields.includes('accessToken')) {
    const version = text('apiVersion'),
      id = text('phoneNumberId');
    if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(id)) throw new Error();
    await read('https://graph.facebook.com/' + version + '/' + id + '?fields=id', value('accessToken'));
  }
  if (c.kind === 'webhook') {
    const id = 'evt_test_' + randomUUID(),
      timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      id,
      event: 'webhook.test',
      workspaceId: r.workspaceId,
      createdAt: new Date().toISOString(),
      data: { endpointId: c.id, message: 'Credential rotation test' },
    });
    const result = await requestPublicUrl(text('url'), {
      requireHttps: true,
      method: 'POST',
      body,
      maxBytes: 512,
      truncate: true,
      headers: {
        'Content-Type': 'application/json',
        'X-CRM-Delivery': id,
        'X-CRM-Event': 'webhook.test',
        'X-CRM-Timestamp': timestamp,
        'X-CRM-Signature-256': signWebhookPayload(value('signingSecret'), timestamp, body),
      },
    });
    if (result.status < 200 || result.status >= 300) throw new Error();
  }
}
