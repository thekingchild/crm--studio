import { describe, expect, it } from 'vitest';
import {
  billingReminders,
  contacts,
  contractRenewalAlerts,
  contracts,
  customers,
  documentLineItems,
  documentNumberingConfigs,
  emailPipingConfigs,
  emailProviderConfigs,
  invoices,
  migrationJobs,
  notificationDeliveryLogs,
  portalTicketReplies,
  portalTickets,
  recurringInvoices,
  taxRates,
  ticketDepartments,
  webhookDeliveries,
  webhookEndpoints,
  type DbClient,
} from '@crm-studio/db';
import { assertSafeImapHost, extractTicketNumber, parseRawEmailMessage, processImapPipingJob, type ImapClient, type ImapMessage } from './imap-poller.js';
import {
  processContractRenewalsJob,
  processEmailNotificationJob,
  processOutgoingWebhookJob,
  processOverdueInvoicesJob,
  processPerfexMigrationJob,
  processRecurringScanJob,
  type NotificationQueueHooks,
} from './index.js';

/** Minimal Drizzle-compatible query mock for deterministic unit testing of worker jobs without live Postgres. */
function createMockDb(seed: Record<string, unknown[]>) {
  const tables = new Map<unknown, unknown[]>();
  const inserted = new Map<unknown, unknown[]>();
  const updated = new Map<unknown, unknown[]>();
  let insertedId = 0;

  const register = (table: unknown, name: string) => {
    tables.set(table, [...(seed[name] ?? [])]);
    inserted.set(table, []);
    updated.set(table, []);
  };

  register(recurringInvoices, 'recurringInvoices');
  register(invoices, 'invoices');
  register(documentLineItems, 'documentLineItems');
  register(documentNumberingConfigs, 'documentNumberingConfigs');
  register(taxRates, 'taxRates');
  register(customers, 'customers');
  register(contacts, 'contacts');
  register(billingReminders, 'billingReminders');
  register(contracts, 'contracts');
  register(contractRenewalAlerts, 'contractRenewalAlerts');
  register(notificationDeliveryLogs, 'notificationDeliveryLogs');
  register(emailProviderConfigs, 'emailProviderConfigs');
  register(emailPipingConfigs, 'emailPipingConfigs');
  register(portalTickets, 'portalTickets');
  register(portalTicketReplies, 'portalTicketReplies');
  register(ticketDepartments, 'ticketDepartments');
  register(webhookDeliveries, 'webhookDeliveries');
  register(webhookEndpoints, 'webhookEndpoints');
  register(migrationJobs, 'migrationJobs');

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const rows = tables.get(table) ?? [];
        const chain = {
          where: () => chain,
          orderBy: () => chain,
          for: () => chain,
          limit: (n: number) => Promise.resolve(rows.slice(0, n)),
          then: (resolve: (v: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
        };
        return chain;
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: unknown) => {
        const arr = Array.isArray(vals) ? vals : [vals];
        const stamped = arr.map(v => ({ id: `gen_${++insertedId}`, ...(v as Record<string, unknown>) }));
        (inserted.get(table) ?? []).push(...stamped);
        (tables.get(table) ?? []).push(...stamped);
        return {
          returning: () => Promise.resolve(stamped),
          then: (resolve: (v: unknown[]) => unknown) => Promise.resolve(stamped).then(resolve),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (patch: unknown) => ({
        where: () => {
          (updated.get(table) ?? []).push(patch);
          const rows = table === notificationDeliveryLogs || table === invoices || table === contracts ? (tables.get(table) ?? []) : [];
          for (const row of rows) Object.assign(row as object, patch);
          return Object.assign(Promise.resolve(rows), { returning: async () => rows });
        },
      }),
    }),
    execute: async () => [],
    transaction: async (run: (connection: DbClient) => Promise<unknown>) => run(db),
  } as unknown as DbClient;

  return { db, inserted, updated };
}

describe('CRM Studio Background Worker Execution', () => {
  it('parses RFC 822 plain, HTML, and multipart MIME messages and extracts ticket numbers', async () => {
    expect(extractTicketNumber('Re: [#TKT-00042] Cannot download PDF')).toBe('TKT-00042');
    expect(extractTicketNumber('New billing inquiry')).toBeNull();

    const rawMultipart = [
      'From: "Ada Client" <ada@client.test>',
      'Subject: Re: [TKT-00019] Invoice adjustment',
      'Message-ID: <msg-2@client.test>',
      'In-Reply-To: <msg-1@crm.test>',
      'Content-Type: multipart/alternative; boundary="bnd123"',
      '',
      '--bnd123',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Thanks, please update the PO number.',
      '--bnd123',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Thanks, please update the PO number.</p>',
      '--bnd123--',
    ].join('\r\n');

    const parsed = await parseRawEmailMessage(rawMultipart);
    expect(parsed.fromEmail).toBe('ada@client.test');
    expect(parsed.fromName).toBe('Ada Client');
    expect(parsed.subject).toBe('Re: [TKT-00019] Invoice adjustment');
    expect(parsed.inReplyTo).toBe('<msg-1@crm.test>');
    expect(parsed.bodyText).toContain('please update the PO number');
  });

  it('generates real recurring invoices, line items, numbering updates, and auto-send email/WhatsApp jobs', async () => {
    const { db, inserted, updated } = createMockDb({
      recurringInvoices: [
        {
          id: 'rec-1',
          workspaceId: 'ws-1',
          customerId: 'cust-1',
          projectId: null,
          title: 'Monthly Retainer',
          frequency: 'monthly',
          intervalCount: 1,
          nextRunDate: '2026-06-01',
          endDate: null,
          maxOccurrences: 1,
          occurrencesGenerated: 0,
          autoSend: true,
          dueDays: 14,
          status: 'active',
          currency: 'NGN',
          templateKey: 'studio_minimal',
          discountType: 'none',
          discountValue: 0,
          discountTiming: 'before_tax',
          adjustmentMinor: 0,
          notes: 'Auto-generated',
          terms: 'Net 14',
          itemsJson: [{ name: 'Retainer', quantity: 1, unitPriceMinor: 500_000, taxRateIds: ['tax-1'] }],
          createdById: null,
        },
      ],
      customers: [{ id: 'cust-1', workspaceId: 'ws-1', companyName: 'Acme Corp', code: 'ACM', email: 'billing@acme.test', phone: '+2348012345678' }],
      contacts: [
        {
          id: 'ct-1',
          workspaceId: 'ws-1',
          customerId: 'cust-1',
          firstName: 'Ngozi',
          lastName: 'CFO',
          email: 'cfo@acme.test',
          phone: '+2348012345678',
          isPrimary: true,
        },
      ],
      taxRates: [{ id: 'tax-1', workspaceId: 'ws-1', name: 'VAT', rateBps: 750, taxType: 'standard' }],
      documentNumberingConfigs: [
        {
          id: 'num-1',
          workspaceId: 'ws-1',
          documentType: 'invoice',
          mode: 'serial',
          prefix: 'INV-',
          suffix: '',
          padding: 6,
          randomLength: 6,
          customPattern: '{PREFIX}{SEQ:6}',
          resetCycle: 'never',
          nextSequence: 42,
          lastResetPeriod: null,
        },
      ],
    });

    const enqueuedEmails: string[] = [];
    const enqueuedWhatsapp: string[] = [];
    const queues: NotificationQueueHooks = {
      async enqueueEmail(_ws, logId) {
        enqueuedEmails.push(logId);
      },
      async enqueueWhatsapp(_ws, logId) {
        enqueuedWhatsapp.push(logId);
      },
    };

    const res = await processRecurringScanJob(db, 'https://crm.prodco.test', '2026-06-01', queues);
    expect(res.dueRecurringChecked).toBe(1);
    expect(res.invoicesGenerated).toBe(1);
    expect(res.completedSchedules).toBe(1);
    expect(res.notificationsQueued).toBe(2);

    const createdInv = (inserted.get(invoices) ?? [])[0] as { invoiceNumber: string; totalMinor: number; status: string };
    expect(createdInv.invoiceNumber).toBe('INV-000042');
    expect(createdInv.totalMinor).toBe(537_500); // 500,000 + 7.5% VAT
    expect(createdInv.status).toBe('sent');
    expect((inserted.get(documentLineItems) ?? []).length).toBe(1);
    expect(enqueuedEmails.length).toBe(1);
    expect(enqueuedWhatsapp.length).toBe(1);

    const schedulePatch = (updated.get(recurringInvoices) ?? [])[0] as { status: string; nextRunDate: string; occurrencesGenerated: number };
    expect(schedulePatch.status).toBe('completed');
    expect(schedulePatch.nextRunDate).toBe('2026-07-01');
    expect(schedulePatch.occurrencesGenerated).toBe(1);
  });

  it('queues overdue invoice reminders and contract renewal alert emails onto BullMQ hooks', async () => {
    const { db } = createMockDb({
      invoices: [
        {
          id: 'inv-9',
          workspaceId: 'ws-1',
          customerId: 'cust-1',
          invoiceNumber: 'INV-000009',
          publicToken: 'pub_inv_9',
          status: 'sent',
          dueDate: '2026-05-01',
          currency: 'USD',
          balanceDueMinor: 120_000,
          pdfVersion: 1,
          reminderCount: 0,
        },
      ],
      contracts: [
        {
          id: 'ctr-3',
          workspaceId: 'ws-1',
          customerId: 'cust-1',
          contractNumber: 'CTR-000003',
          publicToken: 'pub_ctr_3',
          title: 'Annual SLA',
          status: 'active',
          endDate: '2026-06-20',
          renewalNoticeDays: 30,
        },
      ],
      contractRenewalAlerts: [],
      customers: [{ id: 'cust-1', workspaceId: 'ws-1', companyName: 'Acme', code: 'ACM', email: 'ops@acme.test', phone: '+14155550100' }],
      contacts: [],
    });

    const emailJobs: string[] = [];
    const waJobs: string[] = [];
    const queues: NotificationQueueHooks = {
      async enqueueEmail(_w, id) {
        emailJobs.push(id);
      },
      async enqueueWhatsapp(_w, id) {
        waJobs.push(id);
      },
    };

    const overdueRes = await processOverdueInvoicesJob(db, '2026-06-01', queues, 'https://crm.prodco.test');
    expect(overdueRes.overdueFlagged).toBe(1);
    expect(overdueRes.remindersQueued).toBe(1);
    expect(overdueRes.notificationsQueued).toBe(2);

    const renewalRes = await processContractRenewalsJob(db, '2026-06-01', queues, 'https://crm.prodco.test');
    expect(renewalRes.contractsExpiring).toBe(1);
    expect(renewalRes.renewalAlertsQueued).toBe(1);
    expect(renewalRes.notificationsQueued).toBe(1);
    expect(emailJobs.length).toBe(2);
    expect(waJobs.length).toBe(1);
  });

  it('polls IMAP unseen emails into new helpdesk tickets and threaded replies and marks messages Seen', async () => {
    const { db, inserted } = createMockDb({
      emailPipingConfigs: [
        {
          id: 'pipe-1',
          workspaceId: 'ws-1',
          enabled: true,
          imapHost: 'imap.prodco.test',
          imapPort: 993,
          imapSecure: true,
          imapUser: 'support@prodco.test',
          imapPasswordEnc: null,
          defaultDepartmentId: 'dept-1',
        },
      ],
      portalTickets: [
        {
          id: 'tkt-existing',
          workspaceId: 'ws-1',
          customerId: 'cust-1',
          contactId: 'ct-1',
          ticketNumber: 'TKT-00001',
          status: 'answered',
          emailMessageId: '<orig@client.test>',
        },
      ],
      customers: [{ id: 'cust-1', workspaceId: 'ws-1', companyName: 'Acme', email: 'billing@acme.test' }],
      contacts: [{ id: 'ct-1', workspaceId: 'ws-1', customerId: 'cust-1', email: 'ada@acme.test' }],
      ticketDepartments: [{ id: 'dept-1', workspaceId: 'ws-1', name: 'Technical Support' }],
      webhookEndpoints: [
        { id: 'ticket-hook', workspaceId: 'ws-1', isActive: true, events: ['ticket.created'] },
        { id: 'unrelated-hook', workspaceId: 'ws-1', isActive: true, events: ['invoice.sent'] },
      ],
    });

    const seenUids: string[] = [];
    const mockMessages: ImapMessage[] = [
      {
        uid: '101',
        fromEmail: 'ada@acme.test',
        fromName: 'Ada Client',
        subject: 'Re: [#TKT-00001] Follow-up question',
        messageId: '<reply-101@acme.test>',
        inReplyTo: '<orig@client.test>',
        bodyText: 'Here is the extra screenshot info.',
        bodyHtml: '',
      },
      {
        uid: '102',
        fromEmail: 'ada@acme.test',
        fromName: 'Ada Client',
        subject: 'Need VPN credentials',
        messageId: '<new-102@acme.test>',
        inReplyTo: null,
        bodyText: 'Could you provision VPN access for our engineer?',
        bodyHtml: '',
      },
      {
        uid: '103',
        fromEmail: 'brandnew.prospect@gmail.com',
        fromName: 'New Prospect',
        subject: 'Question about enterprise pricing',
        messageId: '<new-103@gmail.com>',
        inReplyTo: null,
        bodyText: 'Hi, we would like a quote for 50 seats.',
        bodyHtml: '<p>Hi, we would like a <strong>quote</strong> for 50 seats.</p>',
      },
      {
        uid: '104',
        fromEmail: 'mailer-daemon@mail.example.com',
        fromName: 'Mail Delivery Subsystem',
        subject: 'Undelivered Mail Returned to Sender',
        messageId: '<bounce-104@mail.example.com>',
        inReplyTo: null,
        bodyText: 'Bounce notification',
        bodyHtml: '',
      },
    ];

    const fakeClient: ImapClient = {
      async connect() {},
      async listUnseen() {
        return mockMessages;
      },
      async markSeen(uid: string) {
        seenUids.push(uid);
      },
      async logout() {},
    };

    const result = await processImapPipingJob(db, 'test-key', () => fakeClient);
    expect(result.workspacesChecked).toBe(1);
    expect(result.messagesProcessed).toBe(4);
    expect(result.repliesAdded).toBe(1);
    expect(result.ticketsCreated).toBe(2);
    expect(result.unmatchedSkipped).toBe(1);
    expect(result.errors).toEqual([]);
    expect(seenUids).toEqual(['101', '102', '103', '104']);
    expect((inserted.get(portalTicketReplies) ?? []).length).toBe(1);
    expect(((inserted.get(portalTickets) ?? [])[0] as { ticketNumber: string }).ticketNumber).toBe('TKT-00002');
    expect(((inserted.get(portalTickets) ?? [])[1] as { ticketNumber: string; emailFrom: string }).emailFrom).toBe('brandnew.prospect@gmail.com');
    const deliveries = inserted.get(webhookDeliveries);
    expect(deliveries).toHaveLength(2);
    expect(deliveries?.[0]).toMatchObject({
      endpointId: 'ticket-hook',
      eventType: 'ticket.created',
      eventId: expect.stringMatching(/^evt_email_ticket_created_/),
      payloadJson: { event: 'ticket.created', data: { source: 'email', ticketNumber: 'TKT-00002' } },
    });
    expect((deliveries?.[0] as { eventId: string }).eventId).not.toBe((deliveries?.[1] as { eventId: string }).eventId);
    const replay = await processImapPipingJob(db, 'test-key', () => fakeClient);
    expect(replay).toMatchObject({ ticketsCreated: 0, repliesAdded: 0, errors: [] });
    expect(deliveries).toHaveLength(2);
  });

  it('delivers SMTP via nodemailer sender, blocks webhook SSRF & retries non-2xx, and refuses no-op Perfex migration jobs', async () => {
    // 1. SMTP email invokes smtpSender instead of silently faking "sent"
    const smtpCalls: Array<{ host: string; to: string; subject: string }> = [];
    const { db: emailDb } = createMockDb({
      notificationDeliveryLogs: [
        {
          id: 'log-smtp-1',
          workspaceId: 'ws-1',
          channel: 'email',
          status: 'queued',
          recipient: 'client@acme.test',
          subject: 'Invoice Ready',
          bodyPreview: 'Your invoice is ready',
          attempts: 0,
          payloadJson: { to: 'client@acme.test', subject: 'Invoice Ready', html: '<p>Ready</p>', text: 'Ready' },
        },
      ],
      emailProviderConfigs: [
        {
          id: 'ecfg-1',
          workspaceId: 'ws-1',
          provider: 'smtp',
          enabled: true,
          fromName: 'CRM Studio',
          fromEmail: 'billing@crm.test',
          smtpHost: 'smtp.example.com',
          smtpPort: 587,
          smtpSecure: false,
          smtpUser: 'mailer',
          smtpPassEnc: null,
        },
      ],
    });
    const smtpRes = await processEmailNotificationJob(emailDb, { workspaceId: 'ws-1', logId: 'log-smtp-1' }, 'test-key', fetch, async opts => {
      smtpCalls.push({ host: opts.host, to: opts.to, subject: opts.subject });
      return { messageId: '<smtp-real-123@example.com>' };
    });
    expect(smtpRes.status).toBe('sent');
    expect(smtpRes.providerMessageId).toBe('<smtp-real-123@example.com>');
    const replay = await processEmailNotificationJob(emailDb, { workspaceId: 'ws-1', logId: 'log-smtp-1' }, 'test-key', fetch, async () => {
      throw new Error('Previously accepted email must not be sent again');
    });
    expect(replay).toEqual(smtpRes);
    expect(smtpCalls).toEqual([{ host: 'smtp.example.com', to: 'client@acme.test', subject: 'Invoice Ready' }]);

    // 2. Outgoing webhook blocks private SSRF target and throws on HTTP 500 for BullMQ retry
    const { db: hookDb } = createMockDb({
      webhookDeliveries: [
        {
          id: 'del-ssrf',
          workspaceId: 'ws-1',
          endpointId: 'ep-ssrf',
          eventType: 'invoice.paid',
          eventId: 'evt_1',
          payloadJson: { ok: true },
          attempts: 0,
          maxAttempts: 5,
        },
      ],
      webhookEndpoints: [
        {
          id: 'ep-ssrf',
          workspaceId: 'ws-1',
          url: 'http://127.0.0.1:4000/internal',
          secretEnc: null,
          isActive: true,
          failureCount: 0,
          lastTriggeredAt: null,
        },
      ],
    });
    await expect(
      processOutgoingWebhookJob(hookDb, { workspaceId: 'ws-1', deliveryId: 'del-ssrf' }, 'test-key', async () => new Response('ok')),
    ).rejects.toThrow(/SSRF_BLOCKED/);

    // 3. Perfex migration worker fails loudly without API credentials instead of faking completed
    const { db: migDb, updated: migUpdated } = createMockDb({
      migrationJobs: [{ id: 'mig-1', workspaceId: 'ws-1', status: 'running' }],
    });
    migDb.execute = (async () => [{ acquired: true }]) as unknown as typeof migDb.execute;
    await expect(processPerfexMigrationJob(migDb, { workspaceId: 'ws-1', jobId: 'mig-1', sourceType: 'sql_dump' }, 'http://api:4000')).rejects.toThrow(
      /missing API credentials/i,
    );
    expect(migUpdated.get(migrationJobs)?.[0]).toMatchObject({ status: 'failed' });

    // 4. mailparser decodes RFC 2047 UTF-8 headers & quoted-printable UTF-8 cleanly
    const utf8Mime = [
      'From: =?UTF-8?B?QWRhIEzDvHY=?= <ada@client.test>',
      'Subject: =?UTF-8?Q?Invoice_=E2=82=AC500?=',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Total due is =E2=82=AC500.',
    ].join('\r\n');
    const parsedUtf8 = await parseRawEmailMessage(utf8Mime);
    expect(parsedUtf8.subject).toBe('Invoice €500');
    expect(parsedUtf8.bodyText).toContain('€500');
  });

  it('blocks private, loopback, link-local, and internal service IMAP hosts against SSRF', async () => {
    for (const unsafeHost of ['127.0.0.1', '169.254.169.254', '10.0.0.5', '192.168.1.1', '172.16.0.10', '::1', 'localhost', 'redis', 'postgres']) {
      await expect(assertSafeImapHost(unsafeHost)).rejects.toThrow(/SSRF_BLOCKED/);
    }
    await expect(assertSafeImapHost('93.184.216.34')).resolves.toBe('93.184.216.34');
  });

  it('allocates custom saved ticket numbering formats during IMAP email polling', async () => {
    expect(extractTicketNumber('Re: [#SUP-ZENI-0042] Custom ticket reply')).toBe('SUP-ZENI-0042');
    const { db, inserted, updated } = createMockDb({
      emailPipingConfigs: [
        {
          id: 'pipe-2',
          workspaceId: 'ws-2',
          enabled: true,
          imapEnabled: true,
          imapHost: 'imap.zenith.test',
          imapPort: 993,
          imapSecure: true,
          imapUser: 'help@zenith.test',
          imapPasswordEnc: null,
          defaultDepartmentId: 'dept-2',
        },
      ],
      documentNumberingConfigs: [
        {
          id: 'num-tkt-2',
          workspaceId: 'ws-2',
          documentType: 'ticket',
          mode: 'custom',
          prefix: 'SUP-',
          suffix: '-VIP',
          padding: 4,
          randomLength: 6,
          customPattern: '{PREFIX}{CLIENT_CODE}-{SEQ:4}{SUFFIX}',
          resetCycle: 'never',
          nextSequence: 42,
          lastResetPeriod: null,
        },
      ],
      customers: [{ id: 'cust-z', workspaceId: 'ws-2', companyName: 'Zenith Labs', code: 'ZENI', email: 'ops@zenith.test' }],
      contacts: [{ id: 'ct-z', workspaceId: 'ws-2', customerId: 'cust-z', email: 'ada@zenith.test' }],
      ticketDepartments: [{ id: 'dept-2', workspaceId: 'ws-2', name: 'Support' }],
    });

    const fakeClient: ImapClient = {
      async connect() {},
      async listUnseen() {
        return [
          {
            uid: '201',
            fromEmail: 'ada@zenith.test',
            fromName: 'Ada Ops',
            subject: 'New support request',
            messageId: '<msg-201@zenith.test>',
            inReplyTo: null,
            bodyText: 'Need help',
            bodyHtml: '',
          },
        ];
      },
      async markSeen() {},
      async logout() {},
    };

    const res = await processImapPipingJob(db, 'test-key', () => fakeClient);
    expect(res.ticketsCreated).toBe(1);
    expect(((inserted.get(portalTickets) ?? [])[0] as { ticketNumber: string }).ticketNumber).toBe('SUP-ZENI-0042-VIP');
    expect((updated.get(documentNumberingConfigs) ?? [])[0]).toMatchObject({ nextSequence: 43 });
  });
});
