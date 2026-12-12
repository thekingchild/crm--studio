import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ReportLedgerDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { EmailTransportRegistry, type EmailSendRequest, type EmailTransportAdapter } from './services/email-providers.js';
import { MetaWhatsAppProvider, type DecryptedWhatsappConfig, type WhatsAppSendRequest } from './services/whatsapp-provider.js';

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie');
  if (!raw) return '';
  return raw.split(';')[0] ?? '';
}

describe('Phase 6 — Notifications (Email + Meta WhatsApp), Helpdesk/KB & Reports', () => {
  it('verifies Email + Meta WhatsApp dispatch with PDFs, Meta status webhooks, Helpdesk/Email Piping/KB, and all 7 reconciled Reports', async () => {
    const sentEmails: EmailSendRequest[] = [];
    let failNextEmail = false;

    const mockResend: EmailTransportAdapter = {
      provider: 'resend',
      async send(_cfg, req) {
        if (failNextEmail) {
          failNextEmail = false;
          throw new Error('Temporary provider outage');
        }
        sentEmails.push(req);
        return { provider: 'resend', messageId: `re_msg_${sentEmails.length}` };
      },
    };

    const sentWhatsApps: Array<{ config: DecryptedWhatsappConfig; req: WhatsAppSendRequest }> = [];
    const realWa = new MetaWhatsAppProvider();
    const mockWhatsapp: MetaWhatsAppProvider = Object.assign(Object.create(MetaWhatsAppProvider.prototype), {
      async send(config: DecryptedWhatsappConfig, req: WhatsAppSendRequest) {
        sentWhatsApps.push({ config, req });
        return {
          messageId: `wamid.TEST_${sentWhatsApps.length}`,
          documentMessageId: req.document ? `wamid.DOC_${sentWhatsApps.length}` : undefined,
        };
      },
      verifyWebhookSignature: realWa.verifyWebhookSignature.bind(realWa),
      parseStatusWebhook: realWa.parseStatusWebhook.bind(realWa),
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      APP_URL: 'https://studio.crm.test',
      ENCRYPTION_KEY: 'phase6-test-encryption-key-32bytes!',
    });

    const app = createApp({
      env,
      emailTransports: new EmailTransportRegistry({ resend: mockResend }),
      whatsappProvider: mockWhatsapp,
      pdfRenderer: async ({ html }) => new Uint8Array(Buffer.from(`%PDF-1.4\n% ${html.slice(0, 48)}\n%%EOF`)),
    });

    // 1. Setup workspace & admin auth
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Kora Digital Studio',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Tunde Adeyemi',
        adminEmail: 'tunde@korastudio.test',
        password: 'Password123!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookie(setupRes);
    const setupBody = (await setupRes.json()) as { user: { id: string }; workspace: { id: string } };
    const authHeaders = { 'content-type': 'application/json', cookie };

    // 2. Create Customer, Primary Contact (with portal + WhatsApp), and Project
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        companyName: 'NaijaTech Logistics',
        email: 'finance@naijatech.test',
        whatsappPhone: '+2348091112233',
        currency: 'NGN',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        firstName: 'Chidinma',
        lastName: 'Eze',
        email: 'chidinma@naijatech.test',
        whatsappPhone: '+2348091112233',
        isPrimary: true,
        emailOptIn: true,
        whatsappOptIn: true,
        whatsappConsentRecorded: true,
      }),
    });
    expect(contactRes.status).toBe(201);
    const { contact } = (await contactRes.json()) as { contact: { id: string } };

    // Enable portal access for contact so we can verify internal notes are hidden in Portal
    const portalAccessRes = await app.request(`/api/v1/contacts/${contact.id}/portal`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        portalEnabled: true,
        password: 'ClientPassword123!',
        permissions: { tickets: true, invoices: true },
      }),
    });
    expect(portalAccessRes.status).toBe(200);

    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Fleet Portal Redesign',
        key: 'FLT',
        customerId: customer.id,
        billingType: 'project_hours',
        hourlyRateMinor: 25_000_00, // ₦25,000/hr
      }),
    });
    expect(projRes.status).toBe(201);
    const { project } = (await projRes.json()) as { project: { id: string } };

    // =========================================================================
    // 6.1 & 6.2: Configure Email (Resend) & Meta WhatsApp Cloud API
    // =========================================================================
    const saveEmailRes = await app.request('/api/v1/notifications/email-config', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'resend',
        enabled: true,
        fromName: 'Kora Digital Billing',
        fromEmail: 'billing@korastudio.test',
        apiKey: 're_live_secret_123456789',
      }),
    });
    expect(saveEmailRes.status).toBe(200);
    const savedEmail = (await saveEmailRes.json()) as { config: { hasApiKey: boolean; apiKeyMasked: string; enabled: boolean } };
    expect(savedEmail.config.enabled).toBe(true);
    expect(savedEmail.config.hasApiKey).toBe(true);
    expect(savedEmail.config.apiKeyMasked).not.toContain('secret_123456789');

    const waAppSecret = 'meta_app_secret_xyz987';
    const waVerifyToken = 'meta_verify_token_abc123';
    const saveWaRes = await app.request('/api/v1/notifications/whatsapp-config', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        enabled: true,
        phoneNumberId: '104499887766',
        wabaId: '205599887766',
        accessToken: 'EAAG_permanent_token_9999',
        webhookVerifyToken: waVerifyToken,
        appSecret: waAppSecret,
        sendPdfDocuments: true,
      }),
    });
    expect(saveWaRes.status).toBe(200);

    // Verify Meta webhook handshake challenge
    const challengeRes = await app.request(`/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${waVerifyToken}&hub.challenge=CHALLENGE_OK_42`);
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.text()).toBe('CHALLENGE_OK_42');

    // Verify live merge-tag template preview
    const previewRes = await app.request('/api/v1/notifications/templates/preview', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        eventType: 'invoice.sent',
        channel: 'email',
        subject: 'Invoice {{document_number}} — {{amount_formatted}}',
        bodyText: 'Hi {{contact_name}}, pay at {{public_url}}',
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as { subject: string; bodyText: string };
    expect(previewBody.subject).toContain('INV-2026-000142');
    expect(previewBody.bodyText).toContain('Adaeze Okafor');

    // Create VAT (7.5%) and WHT (5%) tax rates for tax summary report + invoice
    const vatRes = await app.request('/api/v1/billing/taxes', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Nigeria VAT', code: 'VAT', rateBps: 750, taxType: 'standard' }),
    });
    expect(vatRes.status).toBe(201);
    const { tax: vatTax } = (await vatRes.json()) as { tax: { id: string } };

    const whtRes = await app.request('/api/v1/billing/taxes', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Withholding Tax', code: 'WHT', rateBps: 500, taxType: 'withholding' }),
    });
    expect(whtRes.status).toBe(201);
    const { tax: whtTax } = (await whtRes.json()) as { tax: { id: string } };

    // Create Invoice #1 (2026-10-01, due 2026-10-15 -> overdue for AR Aging) and Invoice #2 (paid)
    const inv1Res = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customer.id,
        projectId: project.id,
        issueDate: '2026-10-01',
        dueDate: '2026-10-15',
        currency: 'NGN',
        items: [{ name: 'UX Architecture', quantity: 1, unitPriceMinor: 200_000_00, taxRateIds: [vatTax.id, whtTax.id] }],
      }),
    });
    expect(inv1Res.status).toBe(201);
    const { invoice: inv1 } = (await inv1Res.json()) as { invoice: { id: string; invoiceNumber: string; totalMinor: number } };

    // Send Invoice #1 -> automatically dispatches Email (with PDF!) + Meta WhatsApp (with CTA + PDF!)
    const sendInv1Res = await app.request(`/api/v1/invoices/${inv1.id}/send`, { method: 'POST', headers: authHeaders });
    expect(sendInv1Res.status).toBe(200);
    const sendInv1Body = (await sendInv1Res.json()) as {
      deliveries: Array<{ id: string; channel: string; status: string; providerMessageId: string; attachmentName: string | null }>;
    };
    expect(sendInv1Body.deliveries.length).toBe(2);
    const emailLog = sendInv1Body.deliveries.find(d => d.channel === 'email')!;
    const waLog = sendInv1Body.deliveries.find(d => d.channel === 'whatsapp')!;
    expect(emailLog.status).toBe('sent');
    expect(emailLog.attachmentName).toMatch(/\.pdf$/);
    expect(sentEmails[0]?.attachments?.[0]?.contentType).toBe('application/pdf');
    expect(waLog.status).toBe('sent');
    expect(sentWhatsApps[0]?.req.templateName).toBe('crm_invoice_sent');
    expect(sentWhatsApps[0]?.req.ctaUrl).toContain('/p/invoice/');
    expect(sentWhatsApps[0]?.req.document?.filename).toMatch(/\.pdf$/);

    // Send signed Meta WhatsApp status webhook -> delivered & read -> verify Customer 360 logs reflect it
    const waWebhookPayload = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [
                  { id: waLog.providerMessageId, status: 'delivered', timestamp: '1765180000', recipient_id: '2348091112233' },
                  { id: waLog.providerMessageId, status: 'read', timestamp: '1765180060', recipient_id: '2348091112233' },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${createHmac('sha256', waAppSecret).update(waWebhookPayload).digest('hex')}`;
    const waHookRes = await app.request('/api/v1/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
      body: waWebhookPayload,
    });
    expect(waHookRes.status).toBe(200);

    const custLogsRes = await app.request(`/api/v1/notifications/logs?customerId=${customer.id}`, { headers: authHeaders });
    const { logs: custLogs } = (await custLogsRes.json()) as { logs: Array<{ id: string; status: string; readAt: string | null }> };
    const updatedWaLog = custLogs.find(l => l.id === waLog.id);
    expect(updatedWaLog?.status).toBe('read');
    expect(updatedWaLog?.readAt).toBeTruthy();

    // Verify failed email delivery & retry flow
    failNextEmail = true;
    const failedTestRes = await app.request('/api/v1/notifications/test', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channel: 'email', recipient: 'ops@naijatech.test', eventType: 'invoice.sent' }),
    });
    expect(failedTestRes.status).toBe(201);
    const { log: failedLog } = (await failedTestRes.json()) as { log: { id: string; status: string; errorMessage: string | null } };
    expect(failedLog.status).toBe('failed');
    expect(failedLog.errorMessage).toContain('Temporary provider outage');

    const retryRes = await app.request(`/api/v1/notifications/logs/${failedLog.id}/retry`, { method: 'POST', headers: authHeaders });
    expect(retryRes.status).toBe(200);
    const { log: retriedLog } = (await retryRes.json()) as { log: { status: string; attempts: number } };
    expect(retriedLog.status).toBe('sent');
    expect(retriedLog.attempts).toBe(2);

    // =========================================================================
    // 6.3: Helpdesk Tickets, SLA Timers, Email Piping, Internal Notes, Task Link & KB
    // =========================================================================
    const pipeCfgRes = await app.request('/api/v1/tickets/email-piping', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        enabled: true,
        inboundAddress: 'support@korastudio.test',
        webhookSecret: 'pipe_secret_777',
      }),
    });
    expect(pipeCfgRes.status).toBe(200);

    // Ingest new inbound support email -> opens a ticket with SLA timers!
    const inboundRes = await app.request('/api/v1/webhooks/tickets/email-pipe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-email-pipe-secret': 'pipe_secret_777' },
      body: JSON.stringify({
        fromEmail: 'chidinma@naijatech.test',
        fromName: 'Chidinma Eze',
        toEmail: 'support@korastudio.test',
        subject: 'Cannot download invoice receipt',
        bodyText: 'Hi team, clicking Download PDF gives a timeout.',
        messageId: '<msg-001@naijatech.test>',
      }),
    });
    expect(inboundRes.status).toBe(201);
    const inboundBody = (await inboundRes.json()) as { action: string; ticket: { id: string; ticketNumber: string; slaFirstResponseDueAt: string | null } };
    expect(inboundBody.action).toBe('created');
    expect(inboundBody.ticket.slaFirstResponseDueAt).toBeTruthy();

    // Second inbound email with [#TKT-...] appends reply to the same ticket
    const inboundReplyRes = await app.request('/api/v1/webhooks/tickets/email-pipe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-email-pipe-secret': 'pipe_secret_777' },
      body: JSON.stringify({
        fromEmail: 'chidinma@naijatech.test',
        fromName: 'Chidinma Eze',
        subject: `Re: [#${inboundBody.ticket.ticketNumber}] Cannot download invoice receipt`,
        bodyText: 'Happens on Chrome desktop too.',
      }),
    });
    expect(inboundReplyRes.status).toBe(200);
    expect(((await inboundReplyRes.json()) as { action: string }).action).toBe('replied');

    // Staff adds an INTERNAL NOTE + a PUBLIC REPLY + creates a Linked PM Task
    const internalNoteRes = await app.request(`/api/v1/tickets/${inboundBody.ticket.id}/replies`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ body: 'Internal: check Gotenberg container memory.', isInternal: true }),
    });
    expect(internalNoteRes.status).toBe(201);

    const publicReplyRes = await app.request(`/api/v1/tickets/${inboundBody.ticket.id}/replies`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ body: 'We have fixed the PDF worker — please retry now!', isInternal: false }),
    });
    expect(publicReplyRes.status).toBe(201);

    const linkTaskRes = await app.request(`/api/v1/tickets/${inboundBody.ticket.id}/link-task`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(linkTaskRes.status).toBe(201);
    const linkedBody = (await linkTaskRes.json()) as { taskId: string; ticket: { linkedTaskId: string; firstResponseAt: string | null } };
    expect(linkedBody.ticket.linkedTaskId).toBe(linkedBody.taskId);
    expect(linkedBody.ticket.firstResponseAt).toBeTruthy();

    // Verify Client Portal hides internal staff notes from the client!
    const portalLoginRes = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'chidinma@naijatech.test', password: 'ClientPassword123!' }),
    });
    expect(portalLoginRes.status).toBe(200);
    const portalCookie = extractCookie(portalLoginRes);
    const portalTicketsRes = await app.request('/api/v1/portal/tickets', { headers: { cookie: portalCookie } });
    const { tickets: portalTickets } = (await portalTicketsRes.json()) as { tickets: Array<{ id: string; replies: Array<{ body: string }> }> };
    const clientView = portalTickets.find(t => t.id === inboundBody.ticket.id)!;
    expect(clientView.replies.some(r => r.body.includes('Gotenberg container memory'))).toBe(false);
    expect(clientView.replies.some(r => r.body.includes('fixed the PDF worker'))).toBe(true);
    const ticketPath = `/api/v1/tickets/${inboundBody.ticket.id}`;
    const trashed = await app.request(ticketPath, { method: 'DELETE', headers: authHeaders });
    expect(trashed.status).toBe(200);
    expect((await app.request(ticketPath, { headers: authHeaders })).status).toBe(404);
    const trash = await app.request('/api/v1/tickets/trash', { headers: authHeaders });
    expect(await trash.json()).toMatchObject({ tickets: [{ id: inboundBody.ticket.id, deletedAt: expect.any(String) }] });
    const visiblePortalTickets = await app.request('/api/v1/portal/tickets', { headers: { cookie: portalCookie } });
    expect(await visiblePortalTickets.json()).toEqual({ tickets: [] });
    const replyToTrashed = await app.request('/api/v1/webhooks/tickets/email-pipe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-email-pipe-secret': 'pipe_secret_777' },
      body: JSON.stringify({
        fromEmail: 'chidinma@naijatech.test',
        subject: `Re: [#${inboundBody.ticket.ticketNumber}] Follow-up`,
        bodyText: 'Reply to a ticket in Trash',
      }),
    });
    expect(await replyToTrashed.json()).toMatchObject({ action: 'duplicate' });
    expect((await app.request(`${ticketPath}/restore`, { method: 'POST', headers: authHeaders })).status).toBe(200);
    expect((await app.request(ticketPath, { headers: authHeaders })).status).toBe(200);

    // Knowledge Base: public & internal articles + public search + voting
    const kbCatRes = await app.request('/api/v1/kb/categories', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Billing & Payments', visibility: 'public' }),
    });
    expect(kbCatRes.status).toBe(201);
    const { category: kbCat } = (await kbCatRes.json()) as { category: { id: string } };

    const pubArtRes = await app.request('/api/v1/kb/articles', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        categoryId: kbCat.id,
        title: 'How to Pay Invoices via Paystack',
        summary: 'Step-by-step guide to paying invoices online.',
        bodyHtml: '<p>Open your public invoice link and click Pay with Paystack.</p>',
        visibility: 'public',
        status: 'published',
      }),
    });
    expect(pubArtRes.status).toBe(201);
    const { article: pubArt } = (await pubArtRes.json()) as { article: { slug: string } };

    const internalArtRes = await app.request('/api/v1/kb/articles', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        categoryId: kbCat.id,
        title: 'Internal Escalation Runbook',
        bodyHtml: '<p>Staff only instructions.</p>',
        visibility: 'internal',
        status: 'published',
      }),
    });
    expect(internalArtRes.status).toBe(201);

    const publicKbSearch = await app.request('/api/v1/public/kb?q=Paystack');
    expect(publicKbSearch.status).toBe(200);
    const kbSearchBody = (await publicKbSearch.json()) as { articles: Array<{ slug: string; visibility: string }> };
    expect(kbSearchBody.articles.length).toBe(1);
    expect(kbSearchBody.articles[0]?.slug).toBe(pubArt.slug);

    const voteRes = await app.request(`/api/v1/public/kb/articles/${pubArt.slug}/vote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ helpful: true }),
    });
    expect(voteRes.status).toBe(200);
    expect(((await voteRes.json()) as { article: { helpfulYes: number } }).article.helpfulYes).toBe(1);

    // =========================================================================
    // 6.4: Financial, CRM & Productivity Reports Reconciliation + CSV/PDF Export
    // =========================================================================
    // Create Invoice #2 (paid via manual payment -> triggers receipt email!)
    const inv2Res = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customer.id,
        projectId: project.id,
        issueDate: '2026-11-10',
        dueDate: '2026-11-24',
        currency: 'NGN',
        items: [{ name: 'Frontend Implementation', quantity: 1, unitPriceMinor: 500_000_00, taxRateIds: [vatTax.id] }],
      }),
    });
    const { invoice: inv2 } = (await inv2Res.json()) as { invoice: { id: string; totalMinor: number } };
    await app.request(`/api/v1/invoices/${inv2.id}/send`, { method: 'POST', headers: authHeaders });

    const payRes = await app.request('/api/v1/payments/manual', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        invoiceId: inv2.id,
        amountMinor: inv2.totalMinor,
        method: 'bank_transfer',
        paymentDate: '2026-11-12',
        reference: 'TRF-2026-9001',
      }),
    });
    expect(payRes.status).toBe(201);

    // Create Recurring Invoice schedule (₦120,000/month -> MRR = ₦120,000, ARR = ₦1,440,000)
    await app.request('/api/v1/billing/recurring', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customer.id,
        projectId: project.id,
        title: 'Monthly Hosting & Retainer',
        frequency: 'monthly',
        intervalCount: 1,
        nextRunDate: '2027-01-01',
        currency: 'NGN',
        items: [{ name: 'Managed Cloud Retainer', quantity: 1, unitPriceMinor: 120_000_00, taxRateIds: [] }],
      }),
    });

    // Log Expense (₦80,000) & Time Entries (6h billable, 2h non-billable -> 75% utilization)
    await app.request('/api/v1/expenses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId: project.id,
        customerId: customer.id,
        title: 'Cloud Hosting Infrastructure',
        amountMinor: 80_000_00,
        currency: 'NGN',
        expenseDate: '2026-11-15',
        isBillable: true,
      }),
    });

    const te1 = await app.request('/api/v1/time-entries', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId: project.id,
        description: 'Design system build',
        startedAt: '2026-11-14T09:00:00Z',
        endedAt: '2026-11-14T15:00:00Z',
        durationMinutes: 360,
        isBillable: true,
        hourlyRateMinor: 25_000_00,
      }),
    });
    expect(te1.status).toBe(201);

    const te2 = await app.request('/api/v1/time-entries', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId: project.id,
        description: 'Internal sprint retro',
        startedAt: '2026-11-14T16:00:00Z',
        endedAt: '2026-11-14T18:00:00Z',
        durationMinutes: 120,
        isBillable: false,
      }),
    });
    expect(te2.status).toBe(201);

    // Query all 7 reports and assert exact ledger reconciliation!
    const revRes = await app.request('/api/v1/reports/revenue-mrr?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(revRes.status).toBe(200);
    const { report: rev } = (await revRes.json()) as {
      report: { totals: { invoicedMinor: number; netCollectedMinor: number; mrrMinor: number; arrMinor: number } };
    };
    expect(rev.totals.invoicedMinor).toBe(inv1.totalMinor + inv2.totalMinor);
    expect(rev.totals.netCollectedMinor).toBe(inv2.totalMinor);
    expect(rev.totals.mrrMinor).toBe(120_000_00);
    expect(rev.totals.arrMinor).toBe(1_440_000_00);

    const arRes = await app.request('/api/v1/reports/ar-aging?asOfDate=2026-12-08', { headers: authHeaders });
    expect(arRes.status).toBe(200);
    const { report: ar } = (await arRes.json()) as { report: { totals: { days31To60Minor: number; totalOutstandingMinor: number } } };
    // inv1 due 2026-10-15 -> 54 days past due as of 2026-12-08 -> 31_60 bucket!
    expect(ar.totals.days31To60Minor).toBe(inv1.totalMinor);
    expect(ar.totals.totalOutstandingMinor).toBe(inv1.totalMinor);

    const taxRes = await app.request('/api/v1/reports/tax-summary?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(taxRes.status).toBe(200);
    const { report: taxRep } = (await taxRes.json()) as {
      report: { totals: { standardTaxMinor: number; withholdingTaxMinor: number; netTaxMinor: number } };
    };
    // VAT on 200k + 500k = 7.5% of 700k = 52,500_00; WHT on 200k = 5% = 10,000_00
    expect(taxRep.totals.standardTaxMinor).toBe(52_500_00);
    expect(taxRep.totals.withholdingTaxMinor).toBe(10_000_00);
    expect(taxRep.totals.netTaxMinor).toBe(42_500_00);

    const pnlRes = await app.request('/api/v1/reports/income-expenses?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(pnlRes.status).toBe(200);
    const { report: pnl } = (await pnlRes.json()) as { report: { totals: { incomeMinor: number; expensesMinor: number; netProfitMinor: number } } };
    expect(pnl.totals.incomeMinor).toBe(inv2.totalMinor);
    expect(pnl.totals.expensesMinor).toBe(80_000_00);
    expect(pnl.totals.netProfitMinor).toBe(inv2.totalMinor - 80_000_00);

    const projProfRes = await app.request('/api/v1/reports/project-profitability?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(projProfRes.status).toBe(200);
    const { report: projProf } = (await projProfRes.json()) as { report: { totals: { collectedMinor: number; expensesMinor: number; totalHours: number } } };
    expect(projProf.totals.collectedMinor).toBe(inv2.totalMinor);
    expect(projProf.totals.expensesMinor).toBe(80_000_00);
    expect(projProf.totals.totalHours).toBe(8);

    const utilRes = await app.request('/api/v1/reports/timesheet-utilization?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(utilRes.status).toBe(200);
    const { report: util } = (await utilRes.json()) as {
      report: { totals: { totalHours: number; billableHours: number; utilizationPct: number; billableValueMinor: number } };
    };
    expect(util.totals.totalHours).toBe(8);
    expect(util.totals.billableHours).toBe(6);
    expect(util.totals.utilizationPct).toBe(75);
    expect(util.totals.billableValueMinor).toBe(150_000_00);

    const pipeRes = await app.request('/api/v1/reports/sales-pipeline?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(pipeRes.status).toBe(200);

    // Export CSV & PDF
    const csvRes = await app.request('/api/v1/reports/ar-aging/export.csv?asOfDate=2026-12-08', { headers: authHeaders });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    expect(await csvRes.text()).toContain('NaijaTech Logistics');

    const pdfRes = await app.request('/api/v1/reports/income-expenses/export.pdf?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await pdfRes.arrayBuffer()).toString('utf8')).toContain('%PDF-1.4');

    expect(setupBody.user.id).toBeTruthy();
  });

  it('converts foreign-currency invoices, payments, and expenses into workspace base currency across financial reports', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      APP_URL: 'https://studio.crm.test',
      ENCRYPTION_KEY: 'fx-report-test-encryption-key-32b!',
    });
    const app = createApp({ env });

    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'FX Studio',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Amina CFO',
        adminEmail: 'amina@fxstudio.test',
        password: 'Password123!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookie(setupRes);
    const authHeaders = { 'content-type': 'application/json', cookie };

    // Configure USD exchange rate: 1 USD = 1,500 NGN (1_500_000_000 micros)
    const currRes = await app.request('/api/v1/billing/currencies', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        code: 'USD',
        name: 'US Dollar',
        symbol: '$',
        exchangeRateMicros: 1_500_000_000,
        isBase: false,
      }),
    });
    expect(currRes.status).toBe(200);

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ companyName: 'Global Client Inc', email: 'ap@global.test', currency: 'USD' }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    // Create a $100.00 (10_000 cents) USD invoice -> equals ₦150,000.00 (15_000_000 kobo)
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'USD',
        exchangeRateMicros: 1_500_000_000,
        status: 'sent',
        issueDate: '2026-10-01',
        dueDate: '2026-10-15',
        items: [{ name: 'Advisory Retainer', quantity: 1, unitPriceMinor: 10_000, taxRateIds: [] }],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice } = (await invRes.json()) as { invoice: { id: string; totalMinor: number } };
    expect(invoice.totalMinor).toBe(10_000);

    // Create a $20.00 (2_000 cents) USD expense -> equals ₦30,000.00 (3_000_000 kobo)
    const expRes = await app.request('/api/v1/expenses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customer.id,
        title: 'Cloud Hosting',
        amountMinor: 2_000,
        currency: 'USD',
        expenseDate: '2026-10-05',
      }),
    });
    expect(expRes.status).toBe(201);

    // Revenue & MRR report converts USD invoice into NGN base currency
    const revRes = await app.request('/api/v1/reports/revenue-mrr?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(revRes.status).toBe(200);
    const { report: rev } = (await revRes.json()) as { report: { currency: string; totals: { invoicedMinor: number } } };
    expect(rev.currency).toBe('NGN');
    expect(rev.totals.invoicedMinor).toBe(15_000_000);
    async function openLedger(report: string, metric: string, group?: string) {
      const filter = new URLSearchParams({ from: '2026-01-01', to: '2026-12-31', asOfDate: '2026-10-20', metric });
      if (group) filter.set('group', group);
      const res = await app.request(`/api/v1/reports/${report}/ledger?${filter}`, { headers: authHeaders });
      expect(res.status).toBe(200);
      const { ledger } = (await res.json()) as { ledger: ReportLedgerDto };
      expect(ledger.rows.reduce((sum, row) => sum + row.contribution, 0)).toBe(ledger.total);
      return ledger;
    }
    const invoiceLedger = await openLedger('revenue-mrr', 'invoiced', 'month:2026-10');
    expect(invoiceLedger.total).toBe(rev.totals.invoicedMinor);
    expect(invoiceLedger.rows).toMatchObject([{ kind: 'invoice', id: invoice.id, originalMinor: 10_000, originalCurrency: 'USD' }]);
    expect((await app.request(`/api/v1/invoices/${invoiceLedger.rows[0]!.id}`, { headers: authHeaders })).status).toBe(200);

    // AR Aging report converts USD outstanding balance into NGN
    const arRes = await app.request('/api/v1/reports/ar-aging?asOfDate=2026-10-20', { headers: authHeaders });
    expect(arRes.status).toBe(200);
    const { report: ar } = (await arRes.json()) as { report: { totals: { totalOutstandingMinor: number } } };
    expect(ar.totals.totalOutstandingMinor).toBe(15_000_000);
    const agingLedger = await openLedger('ar-aging', 'balance', 'bucket:1_30');
    expect(agingLedger.total).toBe(ar.totals.totalOutstandingMinor);
    expect(agingLedger.rows[0]?.id).toBe(invoice.id);

    // Record a $100.00 manual payment and verify P&L converts both income & expense to NGN
    const payRes = await app.request('/api/v1/payments/manual', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        invoiceId: invoice.id,
        amountMinor: 10_000,
        method: 'bank_transfer',
        paymentDate: '2026-10-10',
        reference: 'WIRE-USD-001',
      }),
    });
    expect(payRes.status).toBe(201);
    const { payment } = (await payRes.json()) as { payment: { id: string } };

    const pnlRes = await app.request('/api/v1/reports/income-expenses?from=2026-01-01&to=2026-12-31', { headers: authHeaders });
    expect(pnlRes.status).toBe(200);
    const { report: pnl } = (await pnlRes.json()) as {
      report: { currency: string; totals: { incomeMinor: number; expensesMinor: number; netProfitMinor: number } };
    };
    expect(pnl.currency).toBe('NGN');
    expect(pnl.totals.incomeMinor).toBe(15_000_000);
    expect(pnl.totals.expensesMinor).toBe(3_000_000);
    expect(pnl.totals.netProfitMinor).toBe(12_000_000);
    const paymentLedger = await openLedger('revenue-mrr', 'collected', 'month:2026-10');
    expect(paymentLedger.total).toBe(pnl.totals.incomeMinor);
    expect(paymentLedger.rows).toMatchObject([{ kind: 'payment', id: payment.id, invoiceId: invoice.id, originalMinor: 10_000, originalCurrency: 'USD' }]);
    expect((await app.request(`/api/v1/payments/${paymentLedger.rows[0]!.id}`, { headers: authHeaders })).status).toBe(200);
    const profitLedger = await openLedger('income-expenses', 'profit');
    expect(profitLedger.total).toBe(pnl.totals.netProfitMinor);
    expect(profitLedger.rows.map(row => row.contribution).sort((a, b) => a - b)).toEqual([-3_000_000, 15_000_000]);

    // Use a fractional rate and a one-cent refund to exercise per-entry FX rounding.
    const fractionalRate = await app.request('/api/v1/billing/currencies', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ code: 'USD', name: 'US Dollar', symbol: '$', exchangeRateMicros: 1_500_500_000, isBase: false }),
    });
    expect(fractionalRate.status).toBe(200);
    const refund = await app.request(`/api/v1/payments/${payment.id}/refund`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ amountMinor: 1, reason: 'Test rounding' }),
    });
    expect(refund.status).toBe(200);
    const net = await openLedger('revenue-mrr', 'collected');
    const income = await openLedger('income-expenses', 'income');
    expect(net.total).toBe(15_003_499);
    expect(income.total).toBe(net.total);
    expect(net.rows[0]?.refundedMinor).toBe(1);
  });
});
