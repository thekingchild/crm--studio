import { createDecipheriv, createHash } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { and, contacts, customers, desc, emailPipingConfigs, eq, portalTicketReplies, portalTickets, ticketDepartments, type DbClient } from '@crm-studio/db';

export interface ImapMessage {
  uid: string;
  fromEmail: string;
  fromName: string;
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  bodyText: string;
  bodyHtml: string;
}

export interface ImapClient {
  connect(): Promise<void>;
  listUnseen(): Promise<ImapMessage[]>;
  markSeen(uid: string): Promise<void>;
  logout(): Promise<void>;
}

export interface ImapConnectionConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
}

export type ImapClientFactory = (cfg: ImapConnectionConfig) => ImapClient;

function decryptSecret(ciphertext: string | null, encryptionKey: string): string {
  if (!ciphertext) return '';
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'aes256gcm') return '';
    const [, ivB64, tagB64, dataB64] = parts;
    const key = createHash('sha256').update(encryptionKey).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function decodeQuotedPrintable(input: string): string {
  return input.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAddress(rawFrom: string): { email: string; name: string } {
  const angleMatch = rawFrom.match(/^(.*?)<([^>]+)>/);
  if (angleMatch) {
    const name = (angleMatch[1] ?? '').replace(/^["'\s]+|["'\s]+$/g, '');
    const email = (angleMatch[2] ?? '').trim().toLowerCase();
    return { email, name: name || email };
  }
  const clean = rawFrom.trim().toLowerCase();
  return { email: clean, name: clean };
}

/**
 * Parses an RFC 822 / MIME email payload into structured fields for helpdesk ticket piping.
 */
export function parseRawEmailMessage(raw: string): Omit<ImapMessage, 'uid'> {
  const normalized = raw.replace(/\r\n/g, '\n');
  const splitIdx = normalized.indexOf('\n\n');
  const headerBlock = splitIdx >= 0 ? normalized.slice(0, splitIdx) : normalized;
  const bodyBlock = splitIdx >= 0 ? normalized.slice(splitIdx + 2) : '';

  // Unfold continuation lines
  const unfolded = headerBlock.replace(/\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of unfolded.split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!headers.has(key)) headers.set(key, val);
  }

  const fromParsed = parseAddress(headers.get('from') ?? 'unknown@sender.local');
  const subject = headers.get('subject') || '(No subject)';
  const messageId = headers.get('message-id') ?? null;
  const inReplyTo = headers.get('in-reply-to') ?? null;
  const contentType = headers.get('content-type') ?? 'text/plain';
  const transferEnc = (headers.get('content-transfer-encoding') ?? '').toLowerCase();

  let bodyText = '';
  let bodyHtml = '';

  const boundaryMatch = contentType.match(/boundary="?([^";\s]+)"?/i);
  if (boundaryMatch?.[1]) {
    const boundary = boundaryMatch[1];
    const parts = bodyBlock.split(`--${boundary}`);
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed || trimmed === '--') continue;
      const pSplit = trimmed.indexOf('\n\n');
      if (pSplit < 0) continue;
      const pHeaders = trimmed.slice(0, pSplit).toLowerCase();
      let pBody = trimmed.slice(pSplit + 2).trim();
      if (pHeaders.includes('content-transfer-encoding: base64')) {
        pBody = Buffer.from(pBody.replace(/\s+/g, ''), 'base64').toString('utf8');
      } else if (pHeaders.includes('content-transfer-encoding: quoted-printable')) {
        pBody = decodeQuotedPrintable(pBody);
      }
      if (pHeaders.includes('text/plain') && !bodyText) {
        bodyText = pBody;
      } else if (pHeaders.includes('text/html') && !bodyHtml) {
        bodyHtml = pBody;
      }
    }
  } else {
    let decoded = bodyBlock;
    if (transferEnc.includes('base64')) {
      decoded = Buffer.from(bodyBlock.replace(/\s+/g, ''), 'base64').toString('utf8');
    } else if (transferEnc.includes('quoted-printable')) {
      decoded = decodeQuotedPrintable(bodyBlock);
    }
    if (contentType.toLowerCase().includes('text/html')) {
      bodyHtml = decoded.trim();
    } else {
      bodyText = decoded.trim();
    }
  }

  if (!bodyText && bodyHtml) {
    bodyText = stripHtml(bodyHtml);
  }

  return {
    fromEmail: fromParsed.email,
    fromName: fromParsed.name,
    subject,
    messageId,
    inReplyTo,
    bodyText: bodyText.slice(0, 8000),
    bodyHtml: bodyHtml.slice(0, 16000),
  };
}

export function extractTicketNumber(subject: string): string | null {
  const m = subject.match(/\[?#?(TKT-\d+)\]?/i);
  return m?.[1]?.toUpperCase() ?? null;
}

/**
 * Dependency-free TLS/TCP IMAP4rev1 client for polling UNSEEN support inbox messages.
 */
export class TlsImapClient implements ImapClient {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buffer = '';
  private tagCounter = 0;

  constructor(private readonly cfg: ImapConnectionConfig) {}

  private quote(val: string): string {
    return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }

  private waitForResponse(tag: string, timeoutMs = 15_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const sock = this.socket;
      if (!sock) return reject(new Error('IMAP socket not connected'));

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`IMAP command ${tag} timed out`));
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        const re = new RegExp(`(^|\\r?\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r?\\n`);
        const match = this.buffer.match(re);
        if (match && match.index !== undefined) {
          const endIdx = match.index + match[0].length;
          const response = this.buffer.slice(0, endIdx);
          this.buffer = this.buffer.slice(endIdx);
          cleanup();
          if (match[2] !== 'OK') {
            reject(new Error(`IMAP ${match[2]}: ${match[0].trim()}`));
          } else {
            resolve(response);
          }
        }
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const onClose = () => {
        cleanup();
        reject(new Error('IMAP connection closed unexpectedly'));
      };

      const cleanup = () => {
        clearTimeout(timer);
        sock.off('data', onData);
        sock.off('error', onError);
        sock.off('close', onClose);
      };

      sock.on('data', onData);
      sock.on('error', onError);
      sock.on('close', onClose);
    });
  }

  private async sendCommand(cmd: string): Promise<string> {
    if (!this.socket) throw new Error('IMAP socket not connected');
    const tag = `A${String(++this.tagCounter).padStart(4, '0')}`;
    const promise = this.waitForResponse(tag);
    this.socket.write(`${tag} ${cmd}\r\n`);
    return promise;
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => resolve();
      const sock = this.cfg.secure
        ? tls.connect({ host: this.cfg.host, port: this.cfg.port, servername: this.cfg.host, timeout: 15_000 }, onConnect)
        : net.connect({ host: this.cfg.host, port: this.cfg.port, timeout: 15_000 }, onConnect);
      sock.once('error', reject);
      this.socket = sock;
    });

    // Wait for server greeting (* OK ...)
    await new Promise<void>((resolve, reject) => {
      const sock = this.socket!;
      const timer = setTimeout(() => reject(new Error('IMAP greeting timed out')), 10_000);
      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        if (this.buffer.includes('\n')) {
          clearTimeout(timer);
          sock.off('data', onData);
          this.buffer = '';
          resolve();
        }
      };
      sock.on('data', onData);
    });

    await this.sendCommand(`LOGIN ${this.quote(this.cfg.user)} ${this.quote(this.cfg.password)}`);
    await this.sendCommand('SELECT INBOX');
  }

  async listUnseen(): Promise<ImapMessage[]> {
    const searchRes = await this.sendCommand('UID SEARCH UNSEEN');
    const searchLine = searchRes
      .split(/\r?\n/)
      .find(l => l.startsWith('* SEARCH'))
      ?.replace(/^\* SEARCH\s*/, '')
      .trim();
    if (!searchLine) return [];

    const uids = searchLine.split(/\s+/).filter(Boolean).slice(0, 25);
    const messages: ImapMessage[] = [];
    for (const uid of uids) {
      const fetchRes = await this.sendCommand(`UID FETCH ${uid} (BODY.PEEK[])`);
      const literalMatch = fetchRes.match(/\{(\d+)\}\r?\n/);
      if (!literalMatch || literalMatch.index === undefined) continue;
      const byteLen = parseInt(literalMatch[1]!, 10);
      const start = literalMatch.index + literalMatch[0].length;
      const rawEmail = fetchRes.slice(start, start + byteLen);
      messages.push({
        uid,
        ...parseRawEmailMessage(rawEmail),
      });
    }
    return messages;
  }

  async markSeen(uid: string): Promise<void> {
    await this.sendCommand(`UID STORE ${uid} +FLAGS (\\Seen)`);
  }

  async logout(): Promise<void> {
    try {
      if (this.socket && !this.socket.destroyed) {
        await this.sendCommand('LOGOUT').catch(() => undefined);
        this.socket.destroy();
      }
    } finally {
      this.socket = null;
    }
  }
}

export interface ImapPollResult {
  workspacesChecked: number;
  messagesProcessed: number;
  ticketsCreated: number;
  repliesAdded: number;
  errors: string[];
}

/**
 * Polls all enabled IMAP email-piping configurations across workspaces and converts
 * unseen emails into helpdesk tickets or replies on existing ticket threads.
 */
export async function processImapPipingJob(
  db: DbClient,
  encryptionKey: string,
  clientFactory: ImapClientFactory = cfg => new TlsImapClient(cfg),
): Promise<ImapPollResult> {
  const configs = await db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.enabled, true));
  let workspacesChecked = 0;
  let messagesProcessed = 0;
  let ticketsCreated = 0;
  let repliesAdded = 0;
  const errors: string[] = [];

  for (const cfg of configs) {
    if (!cfg.imapHost || !cfg.imapUser) continue;
    workspacesChecked += 1;

    const password = decryptSecret(cfg.imapPasswordEnc, encryptionKey);
    const client = clientFactory({
      host: cfg.imapHost,
      port: cfg.imapPort || 993,
      secure: cfg.imapSecure,
      user: cfg.imapUser,
      password,
    });

    try {
      await client.connect();
      const unseen = await client.listUnseen();
      if (unseen.length === 0) {
        await client.logout();
        continue;
      }

      const [existingTickets, wsContacts, wsCustomers, wsDepts] = await Promise.all([
        db.select().from(portalTickets).where(eq(portalTickets.workspaceId, cfg.workspaceId)).orderBy(desc(portalTickets.createdAt)),
        db.select().from(contacts).where(eq(contacts.workspaceId, cfg.workspaceId)),
        db.select().from(customers).where(eq(customers.workspaceId, cfg.workspaceId)),
        db.select().from(ticketDepartments).where(eq(ticketDepartments.workspaceId, cfg.workspaceId)),
      ]);

      const defaultDept = wsDepts.find(d => d.id === cfg.defaultDepartmentId) ?? wsDepts[0] ?? null;
      let maxSeq = existingTickets.reduce((max, t) => {
        const m = t.ticketNumber.match(/(\d+)$/);
        return Math.max(max, m ? parseInt(m[1]!, 10) : 0);
      }, 0);

      for (const msg of unseen) {
        const body = (msg.bodyText || stripHtml(msg.bodyHtml) || '(Empty email body)').slice(0, 8000);
        const subjectTkt = extractTicketNumber(msg.subject);
        let matched = subjectTkt ? existingTickets.find(t => t.ticketNumber.toUpperCase() === subjectTkt) : undefined;
        if (!matched && msg.inReplyTo) {
          matched = existingTickets.find(t => t.emailMessageId && t.emailMessageId === msg.inReplyTo);
        }

        const matchedContact = wsContacts.find(c => c.email.toLowerCase() === msg.fromEmail.toLowerCase());
        const matchedCustomer =
          (matchedContact ? wsCustomers.find(c => c.id === matchedContact.customerId) : undefined) ??
          wsCustomers.find(c => c.email.toLowerCase() === msg.fromEmail.toLowerCase()) ??
          wsCustomers[0];

        if (matched) {
          await db.insert(portalTicketReplies).values({
            workspaceId: cfg.workspaceId,
            ticketId: matched.id,
            authorType: 'client',
            authorContactId: matchedContact?.id ?? matched.contactId ?? null,
            authorName: msg.fromName || msg.fromEmail,
            body,
            isInternal: false,
            source: 'email',
          });
          await db
            .update(portalTickets)
            .set({
              status: matched.status === 'answered' || matched.status === 'closed' ? 'open' : matched.status,
              updatedAt: new Date(),
            })
            .where(and(eq(portalTickets.workspaceId, cfg.workspaceId), eq(portalTickets.id, matched.id)));
          repliesAdded += 1;
        } else if (matchedCustomer) {
          maxSeq += 1;
          const ticketNumber = `TKT-${String(maxSeq).padStart(5, '0')}`;
          const [created] = await db
            .insert(portalTickets)
            .values({
              workspaceId: cfg.workspaceId,
              customerId: matchedCustomer.id,
              contactId: matchedContact?.id ?? null,
              departmentId: defaultDept?.id ?? null,
              ticketNumber,
              subject: msg.subject.slice(0, 200),
              department: defaultDept?.name ?? 'General Support',
              priority: 'medium',
              status: 'open',
              source: 'email',
              emailMessageId: msg.messageId,
              description: body,
            })
            .returning();
          if (created) existingTickets.unshift(created);
          ticketsCreated += 1;
        }

        await client.markSeen(msg.uid);
        messagesProcessed += 1;
      }

      await client.logout();
    } catch (err) {
      const errMsg = `Workspace ${cfg.workspaceId} IMAP poll failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(errMsg);
      await client.logout().catch(() => undefined);
    }
  }

  return { workspacesChecked, messagesProcessed, ticketsCreated, repliesAdded, errors };
}
