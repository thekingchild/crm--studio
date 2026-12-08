import { createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  and,
  contacts,
  customers,
  desc,
  emailPipingConfigs,
  eq,
  portalTicketReplies,
  portalTickets,
  ticketDepartments,
  type DbClient,
} from '@crm-studio/db';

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

const HKDF_SECRET_INFO = Buffer.from('crm-studio:secret:v2', 'utf8');

function decryptSecret(ciphertext: string | null, encryptionKey: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length === 6 && parts[0] === 'aes256gcm' && parts[1] === 'v2') {
    const [, , saltB64, ivB64, tagB64, dataB64] = parts;
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(encryptionKey, 'utf8'), Buffer.from(saltB64!, 'base64url'), HKDF_SECRET_INFO, 32));
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  }
  if (parts.length === 4 && parts[0] === 'aes256gcm') {
    const [, ivB64, tagB64, dataB64] = parts;
    const key = createHash('sha256').update(encryptionKey).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  }
  throw new Error('Unsupported encrypted payload format in IMAP poller');
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTicketNumber(subject: string): string | null {
  const m = subject.match(/\[#?(TKT-\d+)\]/i) ?? subject.match(/\b(TKT-\d{3,})\b/i);
  return m ? m[1]!.toUpperCase() : null;
}

/**
 * Standard RFC 822 / MIME email parser backed by `mailparser` (`simpleParser`).
 * Handles RFC 2047 UTF-8 encoded headers, nested multipart structures, charsets, and quoted-printable/base64 decoding.
 */
export async function parseRawEmailMessage(raw: string | Buffer): Promise<Omit<ImapMessage, 'uid'>> {
  const parsed = await simpleParser(raw);
  const firstFrom = parsed.from?.value?.[0];
  const fromEmail = (firstFrom?.address || 'unknown@sender.local').trim().toLowerCase();
  const fromName = (firstFrom?.name || fromEmail.split('@')[0] || 'Customer').trim();
  const subject = (parsed.subject || '(No Subject)').trim();
  const messageId = parsed.messageId ? parsed.messageId.trim() : null;
  const inReplyTo = parsed.inReplyTo ? parsed.inReplyTo.trim() : null;
  const bodyHtml = typeof parsed.html === 'string' ? parsed.html : '';
  const bodyText = (parsed.text || stripHtml(bodyHtml)).trim();

  return {
    fromEmail,
    fromName,
    subject,
    messageId,
    inReplyTo,
    bodyText,
    bodyHtml,
  };
}

/**
 * Standard IMAP4rev1 client backed by `imapflow` (supports TLS, STARTTLS, binary literal framing,
 * mailbox locking, and safe UID-based unseen message fetching).
 */
export class ImapFlowClient implements ImapClient {
  private client: ImapFlow | null = null;
  private lock: { release: () => void } | null = null;

  constructor(private readonly cfg: ImapConnectionConfig) {}

  async connect(): Promise<void> {
    this.client = new ImapFlow({
      host: this.cfg.host,
      port: this.cfg.port || (this.cfg.secure ? 993 : 143),
      secure: this.cfg.secure,
      auth: {
        user: this.cfg.user,
        pass: this.cfg.password,
      },
      logger: false,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    await this.client.connect();
    this.lock = await this.client.getMailboxLock('INBOX');
  }

  async listUnseen(): Promise<ImapMessage[]> {
    if (!this.client) throw new Error('IMAP client is not connected');
    const searchResult = await this.client.search({ seen: false }, { uid: true });
    const uids = Array.isArray(searchResult) ? searchResult.slice(-25) : [];
    if (uids.length === 0) return [];

    const messages: ImapMessage[] = [];
    for await (const msg of this.client.fetch(uids, { uid: true, source: true }, { uid: true })) {
      if (!msg.source) continue;
      const parsed = await parseRawEmailMessage(msg.source);
      messages.push({
        uid: String(msg.uid),
        ...parsed,
      });
    }
    return messages;
  }

  async markSeen(uid: string): Promise<void> {
    if (!this.client) throw new Error('IMAP client is not connected');
    await this.client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
  }

  async logout(): Promise<void> {
    try {
      this.lock?.release();
      this.lock = null;
      if (this.client) {
        await this.client.logout().catch(() => undefined);
      }
    } finally {
      this.client = null;
      this.lock = null;
    }
  }
}

export interface ImapPollResult {
  workspacesChecked: number;
  messagesProcessed: number;
  ticketsCreated: number;
  repliesAdded: number;
  unmatchedSkipped: number;
  errors: string[];
}

/**
 * Polls all enabled IMAP email-piping configurations across workspaces and converts
 * unseen emails into helpdesk tickets or replies on existing ticket threads.
 */
export async function processImapPipingJob(
  db: DbClient,
  encryptionKey: string,
  clientFactory: ImapClientFactory = cfg => new ImapFlowClient(cfg),
): Promise<ImapPollResult> {
  const configs = await db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.enabled, true));
  let workspacesChecked = 0;
  let messagesProcessed = 0;
  let ticketsCreated = 0;
  let repliesAdded = 0;
  let unmatchedSkipped = 0;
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
        // Never fall back to an arbitrary customer (wsCustomers[0]) for unrecognized senders
        const matchedCustomer =
          (matchedContact ? wsCustomers.find(c => c.id === matchedContact.customerId) : undefined) ??
          wsCustomers.find(c => c.email.toLowerCase() === msg.fromEmail.toLowerCase()) ??
          null;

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
        } else {
          unmatchedSkipped += 1;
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

  return { workspacesChecked, messagesProcessed, ticketsCreated, repliesAdded, unmatchedSkipped, errors };
}
