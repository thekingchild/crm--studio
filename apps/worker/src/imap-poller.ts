import { createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { isIP } from 'node:net';
import { assertSafeHost } from '@crm-studio/shared/node-outbound';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  and,
  contacts,
  customers,
  desc,
  documentNumberingConfigs,
  emailPipingConfigs,
  mailboxCursors,
  mailReceipts,
  mailFiles,
  notificationDeliveryLogs,
  emailProviderConfigs,
  inArray,
  eq,
  sql,
  portalTicketReplies,
  portalTickets,
  ticketDepartments,
  webhookDeliveries,
  webhookEndpoints,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import {
  EMAIL_TICKET_CREATED_EVENT_PREFIX,
  formatDocumentNumber,
  getResetPeriodKey,
  shouldResetCounter,
  type NumberingMode,
  type MailFile,
  type MailReceipt,
  type NumberingResetCycle,
} from '@crm-studio/shared';

export interface ImapMessage {
  uid: string;
  fromEmail: string;
  fromName: string;
  toEmail?: string;
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  references?: string[];
  autoSubmitted?: string | null;
  bodyText: string;
  bodyHtml: string;
  files?: (MailFile & { content?: string })[];
  report?: { event: 'bounce' | 'delivered'; recipient: string; originalId: string };
}

export interface ImapClient {
  connect(): Promise<void>;
  listUnseen(cursor?: { validity: string; lastUid: string }, backfill?: boolean): Promise<ImapMessage[]>;
  checkpoint?: { validity: string; lastUid: string };
  markSeen(uid: string): Promise<void>;
  deleteMessage?(uid: string): Promise<void>;
  logout(): Promise<void>;
}

export interface ImapConnectionConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  folder?: string;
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
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Sanitizes inbound HTML email bodies in the worker before persisting to DB
 * (defense-in-depth alongside API sanitize-html & frontend DOMPurify SafeHtml).
 */
export function sanitizeInboundEmailHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  let html = rawHtml;
  // Extract <body> inner content if full HTML document was sent
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch?.[1]) html = bodyMatch[1];
  // Remove dangerous tags & their contents
  html = html
    .replace(/<(script|style|iframe|object|embed|applet|form|input|button|textarea|select|meta|link|base|noscript|svg|math|template)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|applet|form|input|button|textarea|select|meta|link|base|svg|math|template)\b[^>]*\/?>/gi, '')
    // Strip inline event handlers (onclick=, onload=, etc.) and srcdoc=
    .replace(/\s(?:on[a-z]+|srcdoc)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize javascript:/vbscript:/data:text/html URLs in href/src (quoted or unquoted)
    .replace(/(href|src)\s*=\s*(["']?)\s*(?:javascript|vbscript|data:text\/html)[^"'\s>]*\2/gi, '$1="#"')
    .trim();
  return html.slice(0, 60_000);
}

export function extractTicketNumber(subject: string): string | null {
  const bracketed = subject.match(/\[#?([A-Z0-9]{2,12}-[A-Z0-9-]{2,32})\]/i);
  if (bracketed?.[1]) return bracketed[1].toUpperCase();
  const legacy = subject.match(/\b(TKT-[A-Z0-9-]{3,})\b/i);
  return legacy ? legacy[1]!.toUpperCase() : null;
}

async function allocateWorkerTicketNumber(
  db: DbClient,
  workspaceId: string,
  clientCode: string | undefined,
  existingTickets: Array<{ ticketNumber: string }>,
  fallback: () => string,
): Promise<string> {
  const cfgRows = await db
    .select()
    .from(documentNumberingConfigs)
    .where(and(eq(documentNumberingConfigs.workspaceId, workspaceId), eq(documentNumberingConfigs.documentType, 'ticket')))
    .limit(1);
  const cfg = cfgRows[0];
  if (!cfg) {
    return fallback();
  }

  const now = new Date();
  const resetCycle = (cfg.resetCycle || 'yearly') as NumberingResetCycle;
  const mode = (cfg.mode || 'date_serial') as NumberingMode;
  const period = getResetPeriodKey(resetCycle, now);
  let seq = cfg.nextSequence;
  let lastPeriod = cfg.lastResetPeriod;

  if (shouldResetCounter(resetCycle, lastPeriod, now)) {
    seq = 1;
    lastPeriod = period;
  } else if (period && !lastPeriod) {
    lastPeriod = period;
  }

  const existingSet = new Set(existingTickets.map(t => t.ticketNumber.toUpperCase()));
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = formatDocumentNumber(
      {
        mode,
        prefix: cfg.prefix,
        suffix: cfg.suffix,
        padding: cfg.padding,
        randomLength: cfg.randomLength,
        customPattern: cfg.customPattern,
      },
      { sequenceNumber: seq, date: now, clientCode },
    );

    if (!existingSet.has(candidate.toUpperCase())) {
      const nextSeq = mode === 'random_alnum' || mode === 'random_numeric' ? seq : seq + 1;
      await db
        .update(documentNumberingConfigs)
        .set({ nextSequence: nextSeq, lastResetPeriod: lastPeriod, updatedAt: new Date() })
        .where(eq(documentNumberingConfigs.id, cfg.id));
      return candidate;
    }

    if (mode !== 'random_alnum' && mode !== 'random_numeric') {
      seq += 1;
    }
  }

  return fallback();
}

/**
 * Standard RFC 822 / MIME email parser backed by `mailparser` (`simpleParser`).
 * Handles RFC 2047 UTF-8 encoded headers, nested multipart structures, charsets, and quoted-printable/base64 decoding.
 */
export async function parseRawEmailMessage(raw: string | Buffer): Promise<Omit<ImapMessage, 'uid'>> {
  const parsed = await simpleParser(raw, { keepDeliveryStatus: true });
  const firstFrom = parsed.from?.value?.[0];
  const fromEmail = (firstFrom?.address || 'unknown@sender.local').trim().toLowerCase();
  const fromName = (firstFrom?.name || fromEmail.split('@')[0] || 'Customer').trim();
  const toVal = Array.isArray(parsed.to) ? parsed.to[0]?.value?.[0] : parsed.to?.value?.[0];
  const toEmail = (toVal?.address || '').trim().toLowerCase();
  const subject = (parsed.subject || '(No Subject)').trim();
  const messageId = parsed.messageId && Buffer.byteLength(parsed.messageId) <= 998 ? parsed.messageId.trim() : null;
  const inReplyTo = parsed.inReplyTo ? parsed.inReplyTo.trim() : null;
  const refsRaw = parsed.references;
  const references = Array.isArray(refsRaw)
    ? refsRaw.map(r => r.trim()).filter(Boolean)
    : typeof refsRaw === 'string'
      ? refsRaw
          .split(/\s+/)
          .map(r => r.trim())
          .filter(Boolean)
      : [];
  const rawHtml = typeof parsed.html === 'string' ? parsed.html : '';
  const bodyHtml = rawHtml ? sanitizeInboundEmailHtml(rawHtml) : '';
  const bodyText = (parsed.text || stripHtml(rawHtml)).trim();
  const autoSubRaw = parsed.headers?.get('auto-submitted');
  const autoSubmitted = typeof autoSubRaw === 'string' ? autoSubRaw.trim().toLowerCase() : null;

  const reportPart = parsed.attachments.find(a => a.contentType === 'message/delivery-status');
  const reportText = reportPart?.content.toString('utf8') ?? '';
  const recipient = /^Final-Recipient:\s*rfc822;\s*([^\s]+)/im.exec(reportText)?.[1]?.toLowerCase();
  const originalId =
    /^Original-Message-ID:\s*([^\s]+)/im.exec(reportText)?.[1] ??
    parsed.attachments
      .filter(a => ['message/rfc822', 'text/rfc822-headers'].includes(a.contentType))
      .map(a => /^Message-ID:\s*([^\s]+)/im.exec(a.content.toString('utf8'))?.[1])
      .find(Boolean) ??
    inReplyTo;
  const action = /^Action:\s*(failed|delivered)\b/im.exec(reportText)?.[1]?.toLowerCase();
  const report: ImapMessage['report'] =
    recipient && originalId && action ? { recipient, originalId, event: action === 'failed' ? 'bounce' : 'delivered' } : undefined;
  let remaining = 5 * 1024 * 1024;
  const files = parsed.attachments.slice(0, 10).map(a => {
    const name = (a.filename || 'attachment').replace(/[\p{Cc}\p{Cf}/\\]/gu, '_').slice(0, 160);
    const size = a.content.length;
    if (!size || size > remaining || !/\.(pdf|jpe?g|png|txt|csv)$/i.test(name))
      return { name, size, error: 'Unsupported, empty or over the 5 MB message limit' };
    remaining -= size;
    return { name, size, content: a.content.toString('base64') };
  });
  if (parsed.attachments.length > 10) files.push({ name: 'Additional attachments', size: 0, error: 'More than ten files. Review the original email.' });
  return {
    fromEmail,
    files,
    report,
    fromName,
    toEmail,
    subject,
    messageId,
    inReplyTo,
    references,
    autoSubmitted,
    bodyText,
    bodyHtml,
  };
}

export async function assertSafeImapHost(rawHost: string): Promise<string> {
  const host = rawHost.trim();
  if (!host || /[\r\n\t\0\s]/.test(host)) throw new Error('SSRF_BLOCKED: Invalid IMAP host.');
  return process.env.ALLOW_PRIVATE_IMAP === 'true' ? host : assertSafeHost(host);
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
    const address = await assertSafeImapHost(this.cfg.host);
    this.client = new ImapFlow({
      host: address,
      servername: isIP(this.cfg.host) ? undefined : this.cfg.host,
      doSTARTTLS: this.cfg.secure ? undefined : true,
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
    this.lock = await this.client.getMailboxLock(this.cfg.folder || 'INBOX');
  }

  checkpoint?: { validity: string; lastUid: string };
  async listUnseen(cursor?: { validity: string; lastUid: string }, backfill = false): Promise<ImapMessage[]> {
    if (!this.client?.mailbox) throw new Error('IMAP mailbox is not open');
    const box = this.client.mailbox;
    const validity = String(box.uidValidity);
    const last = cursor?.validity === validity ? Number(cursor.lastUid) : undefined;
    const high = Math.max(0, box.uidNext - 1);
    this.checkpoint = undefined;
    const query = backfill ? { seq: Math.max(1, box.exists - 24) + ':*' } : last === undefined ? { seen: false } : { uid: last + 1 + ':*' };
    const found = await this.client.search(query, { uid: true });
    if (!Array.isArray(found)) throw new Error('Mailbox search did not complete');
    const available = found.filter(uid => uid <= high && (backfill || last === undefined || uid > last)).sort((a, b) => a - b);
    const uids = backfill ? available.slice(-25) : available.slice(0, 25);
    // A manual backfill never advances the automatic stream or deletes mail.
    // Drain an initial unseen backlog before switching to all new UIDs. This keeps old read mail out of normal sync.
    if (!backfill && (last !== undefined || available.length <= 25))
      this.checkpoint = { validity, lastUid: String(available.length > 25 ? uids.at(-1) : high) };
    if (!uids.length) return [];
    const messages: ImapMessage[] = [];
    for await (const msg of this.client.fetch(uids, { uid: true, source: true }, { uid: true })) {
      if (!msg.source) throw new Error('Incomplete mailbox fetch');
      const parsed = await parseRawEmailMessage(msg.source);
      messages.push({
        uid: String(msg.uid),
        ...parsed,
        messageId: parsed.messageId ?? `<crm-imap-${createHash('sha256').update(msg.source).digest('hex')}@local.invalid>`,
      });
    }
    if (messages.length !== uids.length) throw new Error('Mailbox changed during sync. Retry to resume.');
    return messages.sort((a, b) => Number(a.uid) - Number(b.uid));
  }

  async markSeen(uid: string): Promise<void> {
    if (!this.client) throw new Error('IMAP client is not connected');
    await this.client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
  }

  async deleteMessage(uid: string): Promise<void> {
    if (!this.client) throw new Error('IMAP client is not connected');
    await this.client.messageDelete(uid, { uid: true });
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
  checkedWorkspaceIds: string[];
  errors: string[];
}

export interface ImapPollFilter {
  backfill?: boolean;
  workspaceId?: string;
  departmentId?: string;
}

function isAutomatedOrSelfEmail(fromEmail: string, autoSubmitted: string | null | undefined, ownAddresses: Set<string>): boolean {
  const lower = fromEmail.trim().toLowerCase();
  if (!lower || !lower.includes('@')) return true;
  if (ownAddresses.has(lower)) return true;
  if (lower.startsWith('mailer-daemon@') || lower.startsWith('postmaster@')) return true;
  if (autoSubmitted && (autoSubmitted.startsWith('auto-replied') || autoSubmitted.startsWith('auto-generated'))) {
    return true;
  }
  return false;
}

/**
 * Polls all enabled IMAP email-piping and per-department IMAP configurations across workspaces
 * and converts unseen emails into helpdesk tickets or replies on existing ticket threads.
 * Unknown external senders automatically receive an individual Customer record so no support
 * inquiries are silently dropped.
 */
export async function processImapPipingJob(
  db: DbClient,
  encryptionKey: string,
  clientFactory: ImapClientFactory = cfg => new ImapFlowClient(cfg),
  filter?: ImapPollFilter,
): Promise<ImapPollResult> {
  const configs = await db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.enabled, true));
  const deptImapRows = await db
    .select()
    .from(ticketDepartments)
    .where(and(eq(ticketDepartments.isActive, true), eq(ticketDepartments.imapEnabled, true)));

  type ImapTarget = {
    sourceLabel: string;
    workspaceId: string;
    departmentId: string | null;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    passwordEnc: string | null;
    folder: string;
    deleteAfterImport: boolean;
    deptRecordId?: string;
    pipingConfigId?: string;
  };

  const rawTargets: ImapTarget[] = [
    ...deptImapRows
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter(d => d.imapEnabled && d.imapHost && d.imapUser && (!filter?.workspaceId || d.workspaceId === filter.workspaceId))
      .map(d => ({
        sourceLabel: `Department ${d.name} (${d.id})`,
        workspaceId: d.workspaceId,
        departmentId: d.id,
        host: d.imapHost,
        port: d.imapPort || 993,
        secure: d.imapSecure,
        user: d.imapUser,
        passwordEnc: d.imapPasswordEnc,
        folder: d.imapFolder || 'INBOX',
        deleteAfterImport: Boolean(d.imapDeleteAfterImport),
        deptRecordId: d.id,
      })),
    ...configs
      .filter(c => c.imapHost && c.imapUser && (!filter?.workspaceId || c.workspaceId === filter.workspaceId))
      .map(c => ({
        sourceLabel: `Workspace ${c.workspaceId}`,
        workspaceId: c.workspaceId,
        departmentId: c.defaultDepartmentId ?? null,
        host: c.imapHost,
        port: c.imapPort || 993,
        secure: c.imapSecure,
        user: c.imapUser,
        passwordEnc: c.imapPasswordEnc,
        folder: 'INBOX',
        deleteAfterImport: false,
        pipingConfigId: c.id,
      })),
  ];

  // Deduplicate identical (workspaceId, host, user, folder) mailboxes — prefer per-department target
  const seenMailboxKeys = new Set<string>();
  const targets: ImapTarget[] = [];
  for (const t of rawTargets) {
    const key = `${t.workspaceId}:${t.host.trim().toLowerCase()}:${t.user.trim().toLowerCase()}:${t.folder.trim().toLowerCase()}`;
    if (seenMailboxKeys.has(key)) continue;
    seenMailboxKeys.add(key);
    if (!filter?.departmentId || t.deptRecordId === filter.departmentId) targets.push(t);
  }

  let workspacesChecked = 0;
  let messagesProcessed = 0;
  let ticketsCreated = 0;
  let repliesAdded = 0;
  let unmatchedSkipped = 0;
  const errors: string[] = [];
  const checkedWorkspaceIds = new Set<string>();

  for (const target of targets) {
    workspacesChecked += 1;
    checkedWorkspaceIds.add(target.workspaceId);

    let client: ImapClient | undefined;
    let lastPollError: string | null = null;
    try {
      client = clientFactory({
        host: target.host,
        port: target.port,
        secure: target.secure,
        user: target.user,
        password: decryptSecret(target.passwordEnc, encryptionKey),
        folder: target.folder,
      });
      await client.connect();
      const mailbox = createHash('sha256')
        .update(JSON.stringify([target.host, target.user, target.folder].map(x => x.trim().toLowerCase())))
        .digest('hex');
      const cursorWhere = and(eq(mailboxCursors.workspaceId, target.workspaceId), eq(mailboxCursors.mailbox, mailbox));
      const [cursor] = await db.select().from(mailboxCursors).where(cursorWhere).limit(1);
      const unseen = await client.listUnseen(cursor, filter?.backfill);
      const checkpoint = client.checkpoint;
      if (!unseen.length && (!checkpoint || (cursor?.validity === checkpoint.validity && cursor?.lastUid === checkpoint.lastUid))) continue;

      const batch = await db.transaction(async db => {
        // Manual and scheduled polls can see the same unread messages. Lock before looking for prior imports.
        await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'helpdesk-imap:' + target.workspaceId}, 0))`);
        if (checkpoint && !filter?.backfill) {
          const [latest] = await db.select().from(mailboxCursors).where(cursorWhere).limit(1);
          if (latest?.validity !== cursor?.validity || latest?.lastUid !== cursor?.lastUid) throw new Error('Mailbox already advanced. Retry sync.');
          if (latest) await db.update(mailboxCursors).set(checkpoint).where(cursorWhere);
          else await db.insert(mailboxCursors).values({ workspaceId: target.workspaceId, mailbox, ...checkpoint });
        }
        const acknowledgements: Array<{ uid: string; remove: boolean }> = [];
        let importedCount = 0;
        let createdCount = 0;
        let replyCount = 0;
        let skipped = 0;
        if (!unseen.length) return { acknowledgements, importedCount, createdCount, replyCount, skipped };
        const [existingTickets, existingReplies, wsContacts, wsCustomers, wsDepts, wsRows, subscriptions] = await Promise.all([
          db.select().from(portalTickets).where(eq(portalTickets.workspaceId, target.workspaceId)).orderBy(desc(portalTickets.createdAt)),
          db
            .select({ id: portalTicketReplies.id, ticketId: portalTicketReplies.ticketId, emailMessageId: portalTicketReplies.emailMessageId })
            .from(portalTicketReplies)
            .where(eq(portalTicketReplies.workspaceId, target.workspaceId)),
          db.select().from(contacts).where(eq(contacts.workspaceId, target.workspaceId)),
          db.select().from(customers).where(eq(customers.workspaceId, target.workspaceId)),
          db.select().from(ticketDepartments).where(eq(ticketDepartments.workspaceId, target.workspaceId)),
          db.select().from(workspaces).where(eq(workspaces.id, target.workspaceId)),
          db
            .select({ id: webhookEndpoints.id, events: webhookEndpoints.events })
            .from(webhookEndpoints)
            .where(and(eq(webhookEndpoints.workspaceId, target.workspaceId), eq(webhookEndpoints.isActive, true))),
        ]);

        const workspaceId = target.workspaceId;
        const references = unseen.flatMap(m => [m.messageId, m.inReplyTo, ...(m.references ?? []).slice(-100)]).filter((id): id is string => !!id);
        const recipients = [...new Set(unseen.map(m => (m.report?.recipient ?? m.fromEmail).trim().toLowerCase()))];
        const previous = await db
          .select({ messageId: mailReceipts.messageId, logId: mailReceipts.logId })
          .from(mailReceipts)
          .where(and(eq(mailReceipts.workspaceId, workspaceId), inArray(mailReceipts.messageId, references)));
        const parents = new Map(previous.map(r => [r.messageId, r.logId]));
        const out = notificationDeliveryLogs;
        const outbound = await db
          .select({
            id: out.id,
            recipient: out.recipient,
            documentId: out.documentId,
            documentType: out.documentType,
            providerMessageId: out.providerMessageId,
            customerId: out.customerId,
          })
          .from(out)
          .where(
            and(
              eq(out.workspaceId, workspaceId),
              eq(out.channel, 'email'),
              inArray(sql`lower(trim(${out.recipient}))`, recipients),
              inArray(out.eventType, [
                'ticket.created',
                'ticket.replied',
                'invoice.sent',
                'invoice.upcoming',
                'invoice.overdue',
                'estimate.sent',
                'proposal.sent',
                'credit_note.sent',
                'contract.sent',
                'payment.receipt',
                'custom',
              ]),
            ),
          );
        const [provider] = await db
          .select({ from: emailProviderConfigs.fromEmail })
          .from(emailProviderConfigs)
          .where(eq(emailProviderConfigs.workspaceId, workspaceId))
          .limit(1);
        const endpoints = subscriptions.filter(endpoint => endpoint.events.length === 0 || endpoint.events.includes('ticket.created'));
        const wsCurrency = wsRows[0]?.defaultCurrency || 'NGN';
        const importedMessageIds = new Set(previous.map(m => m.messageId));
        for (const t of existingTickets) {
          if (t.emailMessageId) importedMessageIds.add(t.emailMessageId);
        }
        for (const r of existingReplies) {
          if (r.emailMessageId) importedMessageIds.add(r.emailMessageId);
        }

        const ownAddresses = new Set<string>([target.user.trim().toLowerCase()]);
        if (provider?.from) ownAddresses.add(provider.from.toLowerCase());
        for (const d of wsDepts) {
          if (d.email) ownAddresses.add(d.email.trim().toLowerCase());
          if (d.replyToEmail) ownAddresses.add(d.replyToEmail.trim().toLowerCase());
          if (d.imapUser) ownAddresses.add(d.imapUser.trim().toLowerCase());
        }

        const fallbackDept = wsDepts.find(d => d.id === target.departmentId) ?? wsDepts.find(d => d.isDefault && d.isActive) ?? wsDepts[0] ?? null;
        let maxSeq = existingTickets.reduce((max, t) => {
          const m = t.ticketNumber.match(/(\d+)$/);
          return Math.max(max, m ? parseInt(m[1]!, 10) : 0);
        }, 0);

        for (const msg of unseen) {
          const messageId =
            msg.messageId ??
            `<crm-imap-${createHash('sha256')
              .update(JSON.stringify([target.host, target.user, target.folder, msg.uid, msg.fromEmail, msg.subject, msg.bodyText, msg.bodyHtml]))
              .digest('hex')}@local.invalid>`;
          // Deduplicate already-imported emails by Message-ID
          if (importedMessageIds.has(messageId)) {
            acknowledgements.push({ uid: msg.uid, remove: false });
            continue;
          }

          const lowerFrom = msg.fromEmail.trim().toLowerCase();
          const refs = [msg.inReplyTo, ...(msg.references ?? []).slice(-100).reverse()].filter((ref): ref is string => !!ref);
          const normalize = (id: string) => id.trim().replace(/^<|>$/g, '');
          const findOutbound = (id: string, recipient: string) =>
            outbound.find(
              log =>
                log.customerId &&
                log.recipient.trim().toLowerCase() === recipient &&
                ((log.providerMessageId && normalize(log.providerMessageId) === normalize(id)) || id === log.id || log.id === parents.get(id)),
            );
          const record = async (event: MailReceipt['event'], ticketId: string | null, logId: string | null) => {
            const parts = event === 'bounce' || event === 'delivered' ? [] : (msg.files ?? []);
            const [receipt] = await db
              .insert(mailReceipts)
              .values({
                workspaceId,
                event,
                ticketId,
                logId,
                messageId,
                sender: lowerFrom,
                subject: msg.subject.slice(0, 240),
                body: event === 'email.reply' ? msg.bodyText.slice(0, 30000) : '',
                files: parts.map(({ content: _content, ...file }) => file),
                processedAt: filter?.backfill || !ticketId || event === 'bounce' || event === 'delivered' ? new Date() : null,
              })
              .returning({ id: mailReceipts.id });
            if (!receipt) throw new Error('Unable to record receipt');
            for (const [position, file] of parts.entries())
              if (file.content) await db.insert(mailFiles).values({ workspaceId, receiptId: receipt.id, position, content: file.content });
            importedMessageIds.add(messageId);
            parents.set(messageId, logId);
          };
          if (msg.report) {
            const log = findOutbound(msg.report.originalId, msg.report.recipient);
            if (log) await record(msg.report.event, log.documentType === 'ticket' ? log.documentId : null, log.id);
            else skipped++;
            acknowledgements.push({ uid: msg.uid, remove: false });
            importedCount++;
            continue;
          }
          // Prevent self-loops and bounce/auto-responder storms
          if (isAutomatedOrSelfEmail(msg.fromEmail, msg.autoSubmitted, ownAddresses)) {
            skipped += 1;
            acknowledgements.push({ uid: msg.uid, remove: false });
            importedCount += 1;
            continue;
          }

          const sanitizedHtml = msg.bodyHtml ? sanitizeInboundEmailHtml(msg.bodyHtml) : null;
          const body = (msg.bodyText || (sanitizedHtml ? stripHtml(sanitizedHtml) : '') || '(Empty email body)').slice(0, 30_000);
          // Prefer the nearest explicit parent over a stale subject or an older branch.
          let matched: (typeof existingTickets)[number] | undefined;
          let parent: (typeof outbound)[number] | undefined;
          const token = /\[crm:([0-9a-f-]{36})\]/i.exec(msg.subject)?.[1];
          for (const ref of [...refs, ...(token ? [token] : [])]) {
            const reply = existingReplies.find(r => r.emailMessageId === ref);
            matched = existingTickets.find(t => t.emailMessageId === ref || t.id === reply?.ticketId);
            if (matched) break;
            parent = findOutbound(ref, lowerFrom);
            if (parent) {
              if (parent.documentType === 'ticket') matched = existingTickets.find(t => t.id === parent?.documentId && t.customerId === parent.customerId);
              break;
            }
          }
          if (parent && parent.documentType !== 'ticket') {
            await record('email.reply', null, parent.id);
            acknowledgements.push({ uid: msg.uid, remove: target.deleteAfterImport && !msg.files?.some(f => f.error) });
            replyCount++;
            importedCount++;
            continue;
          }
          const subjectTkt = extractTicketNumber(msg.subject);
          if (!matched && subjectTkt) matched = existingTickets.find(t => t.ticketNumber.toUpperCase() === subjectTkt);
          const matchedContact = wsContacts.find(c => (c.email || '').trim().toLowerCase() === lowerFrom);
          let matchedCustomer =
            (matchedContact ? wsCustomers.find(c => c.id === matchedContact.customerId) : undefined) ??
            wsCustomers.find(c => (c.email || '').trim().toLowerCase() === lowerFrom) ??
            null;

          if (matched && matched.customerId !== matchedCustomer?.id && matched.emailFrom?.toLowerCase() !== lowerFrom) matched = undefined;
          if (matched?.deletedAt) {
            acknowledgements.push({ uid: msg.uid, remove: false });
            importedCount += 1;
            skipped += 1;
            continue;
          }

          // Auto-create an individual customer record for new external senders (consistent with webhook email piping)
          if (!matched && !matchedCustomer) {
            const derivedName = (msg.fromName || lowerFrom.split('@')[0] || 'Email Support Customer').trim().slice(0, 140);
            const [autoCustomer] = await db
              .insert(customers)
              .values({
                workspaceId: target.workspaceId,
                type: 'individual',
                companyName: derivedName,
                email: lowerFrom,
                currency: wsCurrency,
                status: 'active',
                notes: 'Auto-created from inbound support email (IMAP).',
              })
              .returning();
            if (autoCustomer) {
              matchedCustomer = autoCustomer;
              wsCustomers.push(autoCustomer);
            }
          }

          if (matched) {
            const [reply] = await db
              .insert(portalTicketReplies)
              .values({
                workspaceId: target.workspaceId,
                ticketId: matched.id,
                authorType: 'client',
                authorContactId: matchedContact?.id ?? matched.contactId ?? null,
                authorName: msg.fromName || msg.fromEmail,
                body,
                bodyHtml: sanitizedHtml,
                emailMessageId: messageId,
                isInternal: false,
                source: 'email',
              })
              .returning({ id: portalTicketReplies.id, ticketId: portalTicketReplies.ticketId, emailMessageId: portalTicketReplies.emailMessageId });
            if (!reply) throw new Error('Unable to save email reply');
            existingReplies.push(reply);
            await record('ticket.replied', matched.id, parent?.id ?? null);
            importedMessageIds.add(messageId);
            await db
              .update(portalTickets)
              .set({
                status: matched.status === 'answered' || matched.status === 'closed' ? 'open' : matched.status,
                updatedAt: new Date(),
              })
              .where(and(eq(portalTickets.workspaceId, target.workspaceId), eq(portalTickets.id, matched.id)));
            replyCount += 1;
          } else if (matchedCustomer) {
            const routedDept =
              (target.deptRecordId ? wsDepts.find(d => d.id === target.deptRecordId) : undefined) ??
              (msg.toEmail
                ? wsDepts.find(
                    d =>
                      d.isActive &&
                      ((d.email && d.email.trim().toLowerCase() === msg.toEmail) || (d.replyToEmail && d.replyToEmail.trim().toLowerCase() === msg.toEmail)),
                  )
                : undefined) ??
              fallbackDept;
            const rawClientCode = matchedCustomer.code?.trim() || matchedCustomer.companyName || '';
            const clientCode = rawClientCode
              ? rawClientCode
                  .replace(/[^A-Za-z0-9]/g, '')
                  .toUpperCase()
                  .slice(0, 4)
              : undefined;
            const ticketNumber = await allocateWorkerTicketNumber(db, target.workspaceId, clientCode, existingTickets, () => {
              maxSeq += 1;
              return `TKT-${String(maxSeq).padStart(5, '0')}`;
            });
            const nowMs = Date.now();
            const frMins = routedDept?.slaFirstResponseMinutes ?? 240;
            const resMins = routedDept?.slaResolutionMinutes ?? 2880;
            const [created] = await db
              .insert(portalTickets)
              .values({
                workspaceId: target.workspaceId,
                customerId: matchedCustomer.id,
                contactId: matchedContact?.id ?? null,
                departmentId: routedDept?.id ?? null,
                assignedToId: routedDept?.autoAssignMode === 'specific' ? (routedDept.defaultAssigneeId ?? null) : null,
                ticketNumber,
                subject: msg.subject.slice(0, 200),
                department: routedDept?.name ?? 'General Support',
                priority: (routedDept?.defaultPriority || 'medium') as 'low' | 'medium' | 'high' | 'urgent',
                status: 'open',
                source: 'email',
                emailMessageId: messageId,
                emailReferences: msg.references?.length ? msg.references.join(' ') : null,
                emailFrom: msg.fromEmail,
                emailTo: msg.toEmail || null,
                slaFirstResponseDueAt: new Date(nowMs + frMins * 60_000),
                slaResolutionDueAt: new Date(nowMs + resMins * 60_000),
                description: body,
                descriptionHtml: sanitizedHtml,
              })
              .returning();
            if (!created) throw new Error('Ticket could not be recorded');
            await record('ticket.created', created.id, null);
            existingTickets.unshift(created);
            importedMessageIds.add(messageId);
            createdCount += 1;
            if (!filter?.backfill && endpoints.length > 0) {
              const eventId = EMAIL_TICKET_CREATED_EVENT_PREFIX + created.id.replaceAll('-', '');
              const payloadJson = {
                id: eventId,
                event: 'ticket.created',
                workspaceId: target.workspaceId,
                createdAt: new Date(nowMs).toISOString(),
                data: {
                  ticketId: created.id,
                  ticketNumber: created.ticketNumber,
                  subject: created.subject,
                  customerId: created.customerId,
                  customerName: matchedCustomer.companyName,
                  department: created.department,
                  priority: created.priority,
                  status: created.status,
                  source: created.source,
                  slaTierName: 'Standard',
                  slaCoverage: 'none',
                },
              };
              await db.insert(webhookDeliveries).values(
                endpoints.map(endpoint => ({
                  workspaceId: target.workspaceId,
                  endpointId: endpoint.id,
                  eventType: 'ticket.created',
                  eventId,
                  payloadJson,
                  signature: '',
                  nextRetryAt: new Date(nowMs),
                })),
              );
            }
          } else {
            skipped += 1;
          }

          acknowledgements.push({ uid: msg.uid, remove: target.deleteAfterImport && !msg.files?.some(f => f.error) });
          importedCount += 1;
        }
        return { acknowledgements, importedCount, createdCount, replyCount, skipped };
      });

      messagesProcessed += batch.importedCount;
      ticketsCreated += batch.createdCount;
      repliesAdded += batch.replyCount;
      unmatchedSkipped += batch.skipped;

      // Acknowledge mail only after the ticket and its outgoing webhook are safely stored.
      if (!filter?.backfill)
        for (const { uid, remove } of batch.acknowledgements) {
          await client.markSeen(uid);
          if (remove && client.deleteMessage) await client.deleteMessage(uid).catch(() => undefined);
        }
    } catch (error) {
      lastPollError = `${target.sourceLabel} IMAP poll failed: ${error instanceof Error ? error.message : String(error)}`;
      errors.push(lastPollError);
    } finally {
      await client?.logout().catch(() => undefined);
      const health = { lastPolledAt: new Date(), lastPollError: lastPollError?.slice(0, 400) ?? null };
      if (target.deptRecordId) {
        await db
          .update(ticketDepartments)
          .set(health)
          .where(eq(ticketDepartments.id, target.deptRecordId))
          .catch(() => undefined);
      } else if (target.pipingConfigId) {
        await db
          .update(emailPipingConfigs)
          .set(health)
          .where(eq(emailPipingConfigs.id, target.pipingConfigId))
          .catch(() => undefined);
      }
    }
  }

  return { workspacesChecked, messagesProcessed, ticketsCreated, repliesAdded, unmatchedSkipped, checkedWorkspaceIds: [...checkedWorkspaceIds], errors };
}
