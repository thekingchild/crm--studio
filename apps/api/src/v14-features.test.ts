import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from 'vitest';
import { renderBrandedEmailHtml, resolveEmailLogoUrl } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { EmailTransportRegistry, type EmailSendRequest, type EmailTransportAdapter } from './services/email-providers.js';

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

class CapturingSmtpAdapter implements EmailTransportAdapter {
  readonly provider = 'smtp' as const;
  public readonly sent: EmailSendRequest[] = [];
  async send(_cfg: unknown, req: EmailSendRequest) {
    this.sent.push(req);
    return { provider: 'smtp' as const, messageId: `msg_${this.sent.length}` };
  }
}

describe('CRM Studio v1.4.0 Supplementary Features & Security Suite', () => {
  async function bootstrapWorkspace(opts?: { smtp?: CapturingSmtpAdapter }) {
    const env = loadEnv({
      NODE_ENV: 'test',
      APP_URL: 'https://crm.example.test',
      ENCRYPTION_KEY: 'test-v14-features-encryption-key-32b',
    });
    const emailTransports = opts?.smtp ? new EmailTransportRegistry({ smtp: opts.smtp }) : undefined;
    const app = createApp({ env, emailTransports });

    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Tally Inspired Co',
        defaultCurrency: 'USD',
        timezone: 'UTC',
        adminName: 'Femi Owner',
        adminEmail: 'femi@studio.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookieHeader(setupRes);
    const headers = { 'content-type': 'application/json', cookie };

    return { app, env, cookie, headers };
  }

  it('1. renders simple Tally-inspired outgoing email layout with left-aligned logo, clean typography, and XSS escaping', () => {
    const absLogo = resolveEmailLogoUrl('/api/v1/public/branding/logo-1.png', 'https://crm.example.test/');
    expect(absLogo).toBe('https://crm.example.test/api/v1/public/branding/logo-1.png');

    const html = renderBrandedEmailHtml({
      workspaceName: 'Tally Studio',
      brandColor: '#4b5bd6',
      logoUrl: absLogo,
      headline: 'Monthly update',
      showHeadline: false,
      bodyHtml: '<p>Hi Femi,</p><p>Your forms reach people all over the world.</p>',
      unsubscribeUrl: 'https://crm.example.test/api/v1/public/campaigns/unsubscribe/tok123',
      unsubscribeNote: 'Manage preferences',
      footerNote: 'Sent automatically by Tally Studio.',
    });

    expect(html).toContain('background-color:#ffffff');
    expect(html).toContain('https://crm.example.test/api/v1/public/branding/logo-1.png');
    expect(html).toContain('Hi Femi,');
    expect(html).toContain('Unsubscribe');
    // No legacy beige wrapper card or uppercase pill badge
    expect(html).not.toContain('#f4f3f0');
    expect(html).not.toContain('text-transform:uppercase');

    // Invalid/malicious CSS color falls back cleanly
    const xssSafe = renderBrandedEmailHtml({
      workspaceName: 'Acme <script>',
      brandColor: 'red;expression(alert(1))',
      headline: 'Test <img src=x>',
      bodyHtml: '<p>Hello</p>',
    });
    expect(xssSafe).not.toContain('expression(alert(1))');
    expect(xssSafe).toContain('Acme &lt;script&gt;');
  });

  it('2. persists saved Helpdesk ticket numbering format across staff & portal ticket creation', async () => {
    const { app, headers } = await bootstrapWorkspace();

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        companyName: 'Zenith Labs',
        code: 'ZENI',
        email: 'ops@zenith.test',
        currency: 'USD',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        firstName: 'Ada',
        lastName: 'Ops',
        email: 'ada@zenith.test',
        isPrimary: true,
        portalEnabled: true,
      }),
    });
    expect(contactRes.status).toBe(201);
    const { contact } = (await contactRes.json()) as { contact: { id: string } };

    const updNum = await app.request('/api/v1/billing/numbering/ticket', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        mode: 'custom',
        prefix: 'HELP-',
        suffix: '-VIP',
        padding: 4,
        randomLength: 6,
        customPattern: '{PREFIX}{CLIENT_CODE}-{SEQ:4}{SUFFIX}',
        resetCycle: 'never',
        nextSequence: 15,
      }),
    });
    expect(updNum.status).toBe(200);
    const { config } = (await updNum.json()) as { config: { preview: string; nextSequence: number } };
    expect(config.preview).toBe('HELP-ACME-0015-VIP');
    expect(config.nextSequence).toBe(15);

    const t1Res = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        contactId: contact.id,
        subject: 'Custom ticket numbering test',
        description: 'Testing saved ticket number config',
      }),
    });
    expect(t1Res.status).toBe(201);
    const { ticket: t1 } = (await t1Res.json()) as { ticket: { ticketNumber: string } };
    expect(t1.ticketNumber).toBe('HELP-ZENI-0015-VIP');

    // Second ticket increments saved sequence
    const t2Res = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        contactId: contact.id,
        subject: 'Second ticket',
        description: 'Should increment sequence',
      }),
    });
    expect(t2Res.status).toBe(201);
    const { ticket: t2 } = (await t2Res.json()) as { ticket: { ticketNumber: string } };
    expect(t2.ticketNumber).toBe('HELP-ZENI-0016-VIP');
  });

  it('3. searches customers (company & individual) by customer email OR contact email across REST API, Global Search & MCP', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    // Company with two distinct contact emails
    const compRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'company',
        companyName: 'Orion Aerospace',
        email: 'accounts@orion.test',
        currency: 'USD',
      }),
    });
    const { customer: orion } = (await compRes.json()) as { customer: { id: string } };

    await app.request(`/api/v1/customers/${orion.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        firstName: 'Clara',
        lastName: 'Buyer',
        email: 'clara.procurement@orion.test',
        isPrimary: false,
      }),
    });

    // Individual customer
    const indivRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'individual',
        companyName: 'Tunde Bakare',
        email: 'tunde.personal@gmail.com',
        currency: 'USD',
      }),
    });
    const { customer: tunde } = (await indivRes.json()) as { customer: { id: string } };

    // Create invoice & ticket for Orion
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: orion.id,
        currency: 'USD',
        issueDate: '2026-12-01',
        dueDate: '2026-12-20',
        status: 'sent',
        items: [{ name: 'Telemetry Suite', quantity: 1, unitPriceMinor: 250_000 }],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice: orionInv } = (await invRes.json()) as { invoice: { id: string; invoiceNumber: string } };

    const tktRes = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: orion.id,
        subject: 'Telemetry token refresh',
        description: 'Need refresh help',
      }),
    });
    expect(tktRes.status).toBe(201);

    // Search customers by contact email
    const custSearchRes = await app.request('/api/v1/customers?search=clara.procurement%40orion.test', { headers: { cookie } });
    expect(custSearchRes.status).toBe(200);
    const custSearchBody = (await custSearchRes.json()) as { customers: Array<{ id: string; contactEmails?: string[] }> };
    expect(custSearchBody.customers.map(c => c.id)).toEqual([orion.id]);
    expect(custSearchBody.customers[0]!.contactEmails).toContain('clara.procurement@orion.test');

    // Search customers by individual email
    const indivSearchRes = await app.request('/api/v1/customers?email=tunde.personal%40gmail.com', { headers: { cookie } });
    expect(indivSearchRes.status).toBe(200);
    const indivBody = (await indivSearchRes.json()) as { customers: Array<{ id: string }> };
    expect(indivBody.customers.map(c => c.id)).toEqual([tunde.id]);

    // Fetch invoices by contact email
    const invSearchRes = await app.request('/api/v1/invoices?search=clara.procurement%40orion.test', { headers: { cookie } });
    expect(invSearchRes.status).toBe(200);
    const invBody = (await invSearchRes.json()) as { invoices: Array<{ id: string }> };
    expect(invBody.invoices.map(i => i.id)).toEqual([orionInv.id]);

    // Fetch tickets by contact email
    const tktSearchRes = await app.request('/api/v1/tickets?q=clara.procurement%40orion.test', { headers: { cookie } });
    expect(tktSearchRes.status).toBe(200);
    const tktBody = (await tktSearchRes.json()) as { tickets: Array<{ customerId: string }> };
    expect(tktBody.tickets.length).toBe(1);
    expect(tktBody.tickets[0]!.customerId).toBe(orion.id);

    // Global Search returns customer, invoice, and ticket via contact email
    const gsRes = await app.request('/api/v1/search?q=clara.procurement%40orion.test', { headers: { cookie } });
    expect(gsRes.status).toBe(200);
    const gsBody = (await gsRes.json()) as {
      groups: {
        customers: Array<{ id: string; subtitle: string }>;
        invoices: Array<{ id: string }>;
        tickets: Array<{ id: string }>;
      };
    };
    expect(gsBody.groups.customers.map(c => c.id)).toContain(orion.id);
    expect(gsBody.groups.customers[0]!.subtitle).toContain('clara.procurement@orion.test');
    expect(gsBody.groups.invoices.map(i => i.id)).toContain(orionInv.id);
    expect(gsBody.groups.tickets.length).toBe(1);

    // MCP Tools search by contact email
    const keyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Search MCP Key', scopes: ['customers:read', 'invoices:read', 'tickets:read'] }),
    });
    const { plainTextKey } = (await keyRes.json()) as { plainTextKey: string };
    const appFetch: typeof fetch = (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.fetch(req));
    };
    const mcpClient = new Client({ name: 'v14-mcp-test', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL('https://crm.example.test/mcp'), {
      fetch: appFetch,
      requestInit: { headers: { Authorization: `Bearer ${plainTextKey}` } },
    });
    await mcpClient.connect(transport);

    const mcpCust = await mcpClient.callTool({ name: 'search_customers', arguments: { email: 'clara.procurement@orion.test' } });
    const mcpCustJson = JSON.parse((mcpCust.content as Array<{ text: string }>)[0]!.text) as { customers: Array<{ id: string }> };
    expect(mcpCustJson.customers.map(c => c.id)).toEqual([orion.id]);

    const mcp360 = await mcpClient.callTool({ name: 'get_customer_360', arguments: { email: 'clara.procurement@orion.test' } });
    const mcp360Json = JSON.parse((mcp360.content as Array<{ text: string }>)[0]!.text) as {
      customer: { id: string };
      recentInvoices: Array<{ id: string }>;
    };
    expect(mcp360Json.customer.id).toBe(orion.id);
    expect(mcp360Json.recentInvoices.map(i => i.id)).toContain(orionInv.id);

    const mcpInv = await mcpClient.callTool({ name: 'list_invoices', arguments: { email: 'clara.procurement@orion.test' } });
    const mcpInvJson = JSON.parse((mcpInv.content as Array<{ text: string }>)[0]!.text) as {
      invoices: Array<{ id: string; contactEmails: string[] }>;
    };
    expect(mcpInvJson.invoices.map(i => i.id)).toEqual([orionInv.id]);
    expect(mcpInvJson.invoices[0]!.contactEmails).toContain('clara.procurement@orion.test');
    await mcpClient.close();
  });

  it('4. delivers email campaigns end-to-end with dedicated sender setup, SSRF guards, segmentation, tracking, and RFC 8058 unsubscribe', async () => {
    const smtp = new CapturingSmtpAdapter();
    const { app, cookie, headers } = await bootstrapWorkspace({ smtp });

    // SSRF guard rejects loopback / metadata SMTP hosts
    const ssrfRes = await app.request('/api/v1/campaigns/senders', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Bad SSRF Sender',
        transportMode: 'dedicated',
        provider: 'smtp',
        fromName: 'Hacker',
        fromEmail: 'hacker@studio.test',
        smtpHost: '169.254.169.254',
        smtpPort: 25,
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // Valid dedicated campaign sender
    const senderRes = await app.request('/api/v1/campaigns/senders', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Newsletter Mailer',
        isDefault: true,
        transportMode: 'dedicated',
        provider: 'smtp',
        fromName: 'Tally Studio',
        fromEmail: 'newsletter@studio.test',
        replyTo: 'reply@studio.test',
        smtpHost: 'smtp.mailgun.org',
        smtpPort: 587,
        smtpUser: 'postmaster@studio.test',
        smtpPass: 'super-secret-smtp-pass',
        companyAddress: '100 Market St, Lagos',
      }),
    });
    expect(senderRes.status).toBe(201);
    const senderBody = (await senderRes.json()) as {
      sender: { id: string; hasSmtpPass: boolean; smtpPass?: string };
    };
    expect(senderBody.sender.hasSmtpPass).toBe(true);
    expect(senderBody.sender.smtpPass).toBeUndefined();

    // Seed customers & contacts (one opted in, one opted out)
    const c1Res = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({ companyName: 'Alpha Co', email: 'alpha@client.test', currency: 'USD' }),
    });
    const { customer: c1 } = (await c1Res.json()) as { customer: { id: string } };
    await app.request(`/api/v1/customers/${c1.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ firstName: 'Jane', lastName: 'Doe', email: 'jane@client.test', emailOptIn: true }),
    });
    await app.request(`/api/v1/customers/${c1.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ firstName: 'Opted', lastName: 'Out', email: 'optout@client.test', emailOptIn: false }),
    });

    // Preview audience excludes opted-out contact
    const audRes = await app.request('/api/v1/campaigns/audience/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source: 'customers',
        includeCustomerEmail: true,
        includeContacts: true,
        onlyEmailOptIn: true,
      }),
    });
    expect(audRes.status).toBe(200);
    const { preview: aud } = (await audRes.json()) as { preview: { deliverableCount: number; optedOutCount: number; reviewToken: string } };
    expect(aud.deliverableCount).toBe(2); // alpha@client.test + jane@client.test
    expect(aud.optedOutCount).toBe(1);
    const manualPreview = await app.request('/api/v1/campaigns/audience/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ source: 'manual', manualEmails: ['OPTOUT@client.test', 'jane@client.test', 'JANE@client.test'] }),
    });
    expect(await manualPreview.json()).toMatchObject({ preview: { deliverableCount: 1, optedOutCount: 1 } });

    // Create & send campaign
    const campRes = await app.request('/api/v1/campaigns', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'December Release',
        subject: 'Hello {{first_name}} from {{workspace_name}}',
        senderProfileId: senderBody.sender.id,
        layoutStyle: 'simple',
        bodyHtml: '<p>Hi {{first_name}},</p><p>Check out <a href="https://tally.so/features">our new release</a>.</p>',
        trackOpens: true,
        trackClicks: true,
      }),
    });
    expect(campRes.status).toBe(201);
    const { campaign } = (await campRes.json()) as { campaign: { id: string } };

    const pastSchedule = await app.request(`/api/v1/campaigns/${campaign.id}/schedule`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scheduledAt: '2000-01-01T00:00:00.000Z', reviewToken: aud.reviewToken }),
    });
    expect(pastSchedule.status).toBe(400);
    expect(await pastSchedule.json()).toMatchObject({ code: 'SCHEDULE_IN_PAST' });

    const blockedSend = await app.request(`/api/v1/campaigns/${campaign.id}/send`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reviewToken: '0'.repeat(64) }),
    });
    expect(blockedSend.status).toBe(409);
    expect(await blockedSend.json()).toMatchObject({ code: 'AUDIENCE_CHANGED' });
    expect(smtp.sent).toHaveLength(0);

    const send = () =>
      app.request(`/api/v1/campaigns/${campaign.id}/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ reviewToken: aud.reviewToken }),
      });
    const concurrentResponses = await Promise.all([send(), send()]);
    expect(concurrentResponses.map(response => response.status).sort()).toEqual([200, 409]);
    const sentBody = (await concurrentResponses.find(response => response.ok)!.json()) as { campaign: { status: string; sentCount: number } };
    expect(sentBody.campaign.status).toBe('sent');
    expect(sentBody.campaign.sentCount).toBe(2);
    expect(smtp.sent.length).toBe(2);
    expect(smtp.sent[0]!.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    // Extract open pixel & signed click URL from captured email for jane@client.test
    const janeMail = smtp.sent.find(m => m.to === 'jane@client.test')!;
    expect(janeMail.subject).toBe('Hello Jane from Tally Inspired Co');
    const openMatch = janeMail.html.match(/\/api\/v1\/public\/campaigns\/o\/([^"']+)/);
    expect(openMatch?.[1]).toBeTruthy();
    const clickMatch = janeMail.html.match(/href="(https:\/\/crm\.example\.test\/api\/v1\/public\/campaigns\/c\/[^"]+)"/);
    expect(clickMatch?.[1]).toBeTruthy();
    const unsubMatch = janeMail.html.match(/\/api\/v1\/public\/campaigns\/unsubscribe\/([^"']+)/);
    expect(unsubMatch?.[1]).toBeTruthy();

    // Record open pixel
    const openRes = await app.request(`/api/v1/public/campaigns/o/${openMatch![1]}`);
    expect(openRes.status).toBe(200);
    expect(openRes.headers.get('content-type')).toBe('image/gif');

    // Tampered click signature & unsafe javascript: protocol rejected (400)
    const badSigRes = await app.request(
      `/api/v1/public/campaigns/c/${openMatch![1]}?u=${encodeURIComponent('https://evil.test')}&s=00000000000000000000000000000000`,
    );
    expect(badSigRes.status).toBe(400);
    const jsProtoRes = await app.request(
      `/api/v1/public/campaigns/c/${openMatch![1]}?u=${encodeURIComponent('javascript:alert(1)')}&s=00000000000000000000000000000000`,
    );
    expect(jsProtoRes.status).toBe(400);

    // Valid signed click redirects cleanly
    const clickPath = new URL(clickMatch![1]!).pathname + new URL(clickMatch![1]!).search;
    const clickRes = await app.request(clickPath);
    expect(clickRes.status).toBe(302);
    expect(clickRes.headers.get('location')).toBe('https://tally.so/features');

    // RFC 8058 One-Click Unsubscribe updates stats + suppression list + contact.emailOptIn
    const unsubRes = await app.request(`/api/v1/public/campaigns/unsubscribe/${unsubMatch![1]}`, { method: 'POST' });
    expect(unsubRes.status).toBe(200);

    const detailRes = await app.request(`/api/v1/campaigns/${campaign.id}`, { headers: { cookie } });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      campaign: { uniqueOpenCount: number; uniqueClickCount: number; unsubscribeCount: number };
      topLinks: Array<{ url: string; clicks: number }>;
    };
    expect(detail.campaign.uniqueOpenCount).toBe(1);
    expect(detail.campaign.uniqueClickCount).toBe(1);
    expect(detail.campaign.unsubscribeCount).toBe(1);
    expect(detail.topLinks[0]).toEqual({ url: 'https://tally.so/features', clicks: 1 });

    // Future audience preview now excludes unsubscribed jane@client.test
    const postUnsubAud = await app.request('/api/v1/campaigns/audience/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ source: 'customers', includeCustomerEmail: true, includeContacts: true, onlyEmailOptIn: true }),
    });
    const postAudBody = (await postUnsubAud.json()) as { preview: { deliverableCount: number } };
    expect(postAudBody.preview.deliverableCount).toBe(1);
  });

  it('5. filters dashboard widgets by preset ranges, custom date range, and per-section queries', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({ companyName: 'DateFilter Co', email: 'df@co.test', currency: 'USD' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    // Invoice in Jan 2026 vs Invoice in Dec 2026
    await app.request('/api/v1/invoices', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'USD',
        issueDate: '2026-01-10',
        dueDate: '2026-01-25',
        status: 'sent',
        items: [{ name: 'Jan Retainer', quantity: 1, unitPriceMinor: 100_000 }],
      }),
    });
    await app.request('/api/v1/invoices', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'USD',
        issueDate: '2026-12-05',
        dueDate: '2026-12-20',
        status: 'sent',
        items: [{ name: 'Dec Retainer', quantity: 1, unitPriceMinor: 350_000 }],
      }),
    });

    // Custom Jan-only filter returns only Jan 100_000 invoiced
    const janRes = await app.request('/api/v1/dashboard/summary?range=custom&from=2026-01-01&to=2026-01-31', {
      headers: { cookie },
    });
    expect(janRes.status).toBe(200);
    const janBody = (await janRes.json()) as {
      summary: { range: { key: string; from: string; to: string }; finance: { invoicedMinor: number } };
    };
    expect(janBody.summary.range.key).toBe('custom');
    expect(janBody.summary.finance.invoicedMinor).toBe(100_000);

    // All-time returns both (450_000)
    const allRes = await app.request('/api/v1/dashboard/summary?range=all', { headers: { cookie } });
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as { summary: { finance: { invoicedMinor: number } } };
    expect(allBody.summary.finance.invoicedMinor).toBe(450_000);

    // 7d preset uses daily buckets (7 bars) and section=finance omits unrelated sections
    const secRes = await app.request('/api/v1/dashboard/summary?range=7d&section=finance', { headers: { cookie } });
    expect(secRes.status).toBe(200);
    const secBody = (await secRes.json()) as {
      summary: { finance?: { monthlyCashflow: unknown[] }; crm?: unknown; projects?: unknown };
    };
    expect(secBody.summary.finance?.monthlyCashflow.length).toBe(7);
    expect(secBody.summary.crm).toBeUndefined();
    expect(secBody.summary.projects).toBeUndefined();

    // Invalid custom date range returns 400
    const badRange = await app.request('/api/v1/dashboard/summary?range=custom&from=2026-12-10&to=2026-01-01', {
      headers: { cookie },
    });
    expect(badRange.status).toBe(400);
  });
});
