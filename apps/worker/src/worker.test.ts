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
  invoices,
  notificationDeliveryLogs,
  portalTicketReplies,
  portalTickets,
  recurringInvoices,
  taxRates,
  ticketDepartments,
  type DbClient,
} from '@crm-studio/db';
import { extractTicketNumber, parseRawEmailMessage, processImapPipingJob, type ImapClient, type ImapMessage } from './imap-poller.js';
import { processContractRenewalsJob, processOverdueInvoicesJob, processRecurringScanJob, type NotificationQueueHooks } from './index.js';

/** Minimal Drizzle-compatible query mock for deterministic unit testing of worker jobs without live Postgres. */
function createMockDb(seed: Record<string, unknown[]>) {
  const tables = new Map<unknown, unknown[]>();
  const inserted = new Map<unknown, unknown[]>();
  const updated = new Map<unknown, unknown[]>();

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
  register(emailPipingConfigs, 'emailPipingConfigs');
  register(portalTickets, 'portalTickets');
  register(portalTicketReplies, 'portalTicketReplies');
  register(ticketDepartments, 'ticketDepartments');

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const rows = tables.get(table) ?? [];
        const chain = {
          where: () => chain,
          orderBy: () => chain,
          limit: (n: number) => Promise.resolve(rows.slice(0, n)),
          then: (resolve: (v: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
        };
        return chain;
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: unknown) => {
        const arr = Array.isArray(vals) ? vals : [vals];
        const stamped = arr.map((v, i) => ({ id: `gen_${Date.now()}_${i}`, ...(v as Record<string, unknown>) }));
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
          return Promise.resolve([]);
        },
      }),
    }),
  } as unknown as DbClient;

  return { db, inserted, updated };
}

describe('CRM Studio Background Worker Execution', () => {
  it('parses RFC 822 plain, HTML, and multipart MIME messages and extracts ticket numbers', () => {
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

    const parsed = parseRawEmailMessage(rawMultipart);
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
    expect(result.messagesProcessed).toBe(2);
    expect(result.repliesAdded).toBe(1);
    expect(result.ticketsCreated).toBe(1);
    expect(result.errors).toEqual([]);
    expect(seenUids).toEqual(['101', '102']);
    expect((inserted.get(portalTicketReplies) ?? []).length).toBe(1);
    expect(((inserted.get(portalTickets) ?? [])[0] as { ticketNumber: string }).ticketNumber).toBe('TKT-00002');
  });
});
