import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

describe('CRM Studio v1.1 Improvements Suite', () => {
  async function bootstrapWorkspace() {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-improvements-suite-key-32b' });
    const app = createApp({ env });
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Gr8r Digital Studio',
        defaultCurrency: 'NGN',
        timezone: 'UTC',
        adminName: 'Femi Admin',
        adminEmail: 'femi@gr8r.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookieHeader(setupRes);
    const headers = { 'content-type': 'application/json', cookie };

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        companyName: 'Acme Logistics Ltd',
        email: 'billing@acme.test',
        currency: 'NGN',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string; companyName: string } };

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        firstName: 'Ngozi',
        lastName: 'Finance',
        email: 'ngozi@acme.test',
        isPrimary: true,
      }),
    });
    expect(contactRes.status).toBe(201);
    const { contact } = (await contactRes.json()) as { contact: { id: string; email: string } };

    return { app, cookie, headers, customer, contact };
  }

  it('1. supports professional helpdesk departments CRUD, routing, IMAP config, and portal visibility', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const createRes = await app.request('/api/v1/tickets/departments', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Billing Support',
        email: 'billing-desk@gr8r.test',
        fromName: 'Gr8r Billing',
        replyToEmail: 'billing-desk@gr8r.test',
        color: '#16a34a',
        defaultPriority: 'high',
        autoAssignMode: 'round_robin',
        slaFirstResponseMinutes: 60,
        slaResolutionMinutes: 480,
        isPublic: true,
        imapEnabled: true,
        imapHost: 'imap.gr8r.test',
        imapPort: 993,
        imapSecure: true,
        imapUser: 'billing-desk@gr8r.test',
        imapPassword: 'super-secret-imap-pass',
        imapFolder: 'INBOX',
      }),
    });
    expect(createRes.status).toBe(201);
    const { department } = (await createRes.json()) as {
      department: {
        id: string;
        name: string;
        hasImapPassword: boolean;
        autoAssignMode: string;
        isPublic: boolean;
      };
    };
    expect(department.name).toBe('Billing Support');
    expect(department.hasImapPassword).toBe(true);
    expect(department.autoAssignMode).toBe('round_robin');
    expect(department.isPublic).toBe(true);

    // Update department to hidden from portal
    const patchRes = await app.request(`/api/v1/tickets/departments/${department.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isPublic: false, color: '#dc2626' }),
    });
    expect(patchRes.status).toBe(200);
    const { department: updated } = (await patchRes.json()) as { department: { isPublic: boolean; color: string } };
    expect(updated.isPublic).toBe(false);
    expect(updated.color).toBe('#dc2626');

    // Delete department succeeds
    const delRes = await app.request(`/api/v1/tickets/departments/${department.id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(delRes.status).toBe(200);
  });

  it('2. regulates billing & WhatsApp notifications with anti-spam caps and event allowlist', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const getRes = await app.request('/api/v1/notifications/policy', { headers: { cookie } });
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as { policy: { whatsappMaxPerWorkspacePerMonth: number } };
    expect(initial.policy.whatsappMaxPerWorkspacePerMonth).toBeGreaterThan(0);

    // Restrict WhatsApp to only invoice.overdue and set strict cap
    const putRes = await app.request('/api/v1/notifications/policy', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        invoiceReminderChannels: ['email'],
        whatsappAllowedEventTypes: ['invoice.overdue'],
        whatsappMaxPerRecipientPerDay: 1,
        whatsappMaxPerWorkspacePerMonth: 50,
        emailMaxPerRecipientPerDay: 2,
        minDaysBetweenInvoiceReminders: 7,
        maxRemindersPerInvoice: 3,
      }),
    });
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()) as {
      policy: { invoiceReminderChannels: string[]; whatsappAllowedEventTypes: string[]; minDaysBetweenInvoiceReminders: number };
    };
    expect(saved.policy.invoiceReminderChannels).toEqual(['email']);
    expect(saved.policy.whatsappAllowedEventTypes).toEqual(['invoice.overdue']);
    expect(saved.policy.minDaysBetweenInvoiceReminders).toBe(7);

    // Check usage stats endpoint
    const usageRes = await app.request('/api/v1/notifications/usage', { headers: { cookie } });
    expect(usageRes.status).toBe(200);
    const usage = (await usageRes.json()) as { usage: { emailSentToday: number; whatsappSentThisMonth: number } };
    expect(typeof usage.usage.emailSentToday).toBe('number');
    expect(typeof usage.usage.whatsappSentThisMonth).toBe('number');
  });

  it('3. serves live PDF template previews and HTML report previews with SAMEORIGIN framing headers', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const previewRes = await app.request('/api/v1/billing/templates/classic/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        brandColor: '#1e40af',
        paperSize: 'Letter',
        footerText: 'Custom Preview Footer Text',
      }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(previewRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    const html = await previewRes.text();
    expect(html).toContain('Custom Preview Footer Text');
    expect(html).toContain('#1e40af');

    const reportHtmlRes = await app.request('/api/v1/reports/revenue-mrr/export.html', {
      headers: { cookie },
    });
    expect(reportHtmlRes.status).toBe(200);
    expect(reportHtmlRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const reportHtml = await reportHtmlRes.text();
    expect(reportHtml.toLowerCase()).toContain('<!doctype html>');

    // Verify deploy/nginx.conf does not block /api/ iframes at the server {} level
    const nginxConf = readFileSync(resolve(process.cwd(), '../../deploy/nginx.conf'), 'utf8');
    const serverHeaderSection = nginxConf.split('location = /index.html')[0] ?? '';
    expect(serverHeaderSection).not.toContain('X-Frame-Options "DENY"');
  });

  it('4. enables audited admin impersonation of customer portal accounts without losing staff session', async () => {
    const { app, cookie, headers, customer, contact } = await bootstrapWorkspace();

    // Enable portal access for the contact first
    const enableRes = await app.request(`/api/v1/contacts/${contact.id}/portal`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ portalEnabled: true }),
    });
    expect(enableRes.status).toBe(200);

    // Start impersonation
    const impRes = await app.request(`/api/v1/customers/${customer.id}/portal/impersonate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ contactId: contact.id, reason: 'Verifying client invoice view' }),
    });
    expect(impRes.status).toBe(201);
    const portalCookie = extractCookieHeader(impRes);
    expect(portalCookie).toContain('crm_studio_portal_session=');

    // Portal /me shows impersonation metadata
    const meRes = await app.request('/api/v1/portal/auth/me', {
      headers: { cookie: portalCookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      session: {
        contact: { id: string };
        impersonation: { staffName: string; reason: string } | null;
      };
    };
    expect(me.session.contact.id).toBe(contact.id);
    expect(me.session.impersonation?.staffName).toBe('Femi Admin');
    expect(me.session.impersonation?.reason).toBe('Verifying client invoice view');

    // Password change is blocked during impersonation
    const pwRes = await app.request('/api/v1/portal/profile/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({ currentPassword: 'anything', newPassword: 'NewStrongPassword1!' }),
    });
    expect(pwRes.status).toBe(403);

    // Staff session is completely untouched
    const staffMeRes = await app.request('/api/v1/auth/me', { headers: { cookie } });
    expect(staffMeRes.status).toBe(200);

    // Exit impersonation revokes the portal session
    const exitRes = await app.request('/api/v1/portal/impersonation/exit', {
      method: 'POST',
      headers: { cookie: portalCookie },
    });
    expect(exitRes.status).toBe(200);

    const afterExitRes = await app.request('/api/v1/portal/auth/me', {
      headers: { cookie: portalCookie },
    });
    expect(afterExitRes.status).toBe(401);

    // API keys cannot impersonate customer portal accounts
    const keyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Test Bot', scopes: ['customers:impersonate', 'customers:read'] }),
    });
    expect(keyRes.status).toBe(201);
    const { plainTextKey } = (await keyRes.json()) as { plainTextKey: string };
    const apiKeyImpRes = await app.request(`/api/v1/customers/${customer.id}/portal/impersonate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${plainTextKey}` },
      body: JSON.stringify({ contactId: contact.id }),
    });
    expect(apiKeyImpRes.status).toBe(403);
  });

  it('6. provides automation trigger/operator schema and evaluates ALL/ANY condition rules', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const schemaRes = await app.request('/api/v1/automations/schema', { headers: { cookie } });
    expect(schemaRes.status).toBe(200);
    const schema = (await schemaRes.json()) as {
      triggers: string[];
      triggerFields: Record<string, Array<{ path: string; label: string }>>;
      operators: string[];
    };
    expect(schema.triggers.length).toBeGreaterThanOrEqual(15);
    expect(schema.operators).toContain('is_empty');
    expect(schema.operators).toContain('in');
    expect(schema.triggerFields['ticket.created']?.length).toBeGreaterThan(0);

    // Create rule with ANY logic
    const ruleRes = await app.request('/api/v1/automations', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'High Priority or VIP Ticket',
        trigger: 'ticket.created',
        conditionLogic: 'any',
        conditions: [
          { field: 'priority', operator: 'in', value: 'high, urgent' },
          { field: 'subject', operator: 'contains', value: 'outage' },
        ],
        actions: [{ type: 'create_task', config: { title: 'Follow up {{subject}}' } }],
        isActive: true,
      }),
    });
    expect(ruleRes.status).toBe(201);
    const { rule } = (await ruleRes.json()) as { rule: { id: string; conditionLogic: string } };
    expect(rule.conditionLogic).toBe('any');

    // Test dry run matches when ONLY the second condition holds
    const testRes = await app.request(`/api/v1/automations/${rule.id}/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        samplePayload: { priority: 'low', subject: 'Server outage alert' },
        evaluateConditions: true,
      }),
    });
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as {
      conditionEvaluation: { matched: boolean; results: Array<{ passed: boolean }> };
    };
    expect(testBody.conditionEvaluation.matched).toBe(true);
    expect(testBody.conditionEvaluation.results[0]?.passed).toBe(false);
    expect(testBody.conditionEvaluation.results[1]?.passed).toBe(true);
  });

  it('7 & 8. sanitizes HTML helpdesk messages/emails and appends agent signature to public replies only', async () => {
    const { app, headers, customer } = await bootstrapWorkspace();

    // Save agent signature in profile preferences
    const prefRes = await app.request('/api/v1/auth/profile', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        prefs: {
          helpdeskSignatureHtml: '<p><strong>Femi Admin</strong><br/>Head of Support</p><script>alert(1)</script>',
          helpdeskSignatureAutoInsert: true,
        },
      }),
    });
    expect(prefRes.status).toBe(200);
    const prefJson = (await prefRes.json()) as { user: { prefs: { helpdeskSignatureHtml: string } } };
    expect(prefJson.user.prefs.helpdeskSignatureHtml).toContain('Femi Admin');
    expect(prefJson.user.prefs.helpdeskSignatureHtml).not.toContain('<script>');

    // Create HTML ticket
    const ticketRes = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        subject: 'HTML Email Layout Question',
        description: 'Plain fallback',
        descriptionHtml: '<p>Hello <b>Support</b><img src="x" onerror="alert(1)"/></p>',
        priority: 'medium',
      }),
    });
    expect(ticketRes.status).toBe(201);
    const { ticket } = (await ticketRes.json()) as { ticket: { id: string; descriptionHtml: string | null } };
    expect(ticket.descriptionHtml).toContain('<b>Support</b>');
    expect(ticket.descriptionHtml).not.toContain('onerror');
    const counts = async () => {
      const response = await app.request('/api/v1/tickets/queue-counts', { headers });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await counts()).toEqual({ active: 1, waitingOnCustomer: 0 });
    const needsReply = await app.request('/api/v1/tickets?view=needs_reply', { headers });
    expect(await needsReply.json()).toMatchObject({ tickets: [{ id: ticket.id }] });

    // Public reply with signature enabled
    const pubReplyRes = await app.request(`/api/v1/tickets/${ticket.id}/replies`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        body: 'Here is our HTML answer.',
        bodyHtml: '<p>Here is our <em>HTML</em> answer.</p>',
        isInternal: false,
        includeSignature: true,
      }),
    });
    expect(pubReplyRes.status).toBe(201);
    const { reply: pubReply } = (await pubReplyRes.json()) as { reply: { bodyHtml: string | null } };
    expect(pubReply.bodyHtml).toContain('<em>HTML</em>');
    expect(pubReply.bodyHtml).toContain('Head of Support');
    expect(await counts()).toEqual({ active: 0, waitingOnCustomer: 1 });

    // Internal note must NEVER include agent signature even if includeSignature: true
    const intReplyRes = await app.request(`/api/v1/tickets/${ticket.id}/replies`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        body: 'Internal escalation note',
        bodyHtml: '<p>Internal escalation note</p>',
        isInternal: true,
        includeSignature: true,
      }),
    });
    expect(intReplyRes.status).toBe(201);
    const { reply: intReply } = (await intReplyRes.json()) as { reply: { bodyHtml: string | null } };
    expect(intReply.bodyHtml).not.toContain('Head of Support');
    expect(await counts()).toEqual({ active: 0, waitingOnCustomer: 1 });
  });

  it('9. manages log retention policies, dry-run/live pruning, gzip archive export, and paginated activity search', async () => {
    const { app, cookie, headers } = await bootstrapWorkspace();

    const overviewRes = await app.request('/api/v1/logs/overview', { headers: { cookie } });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      overview: { totalRows: number; categories: Array<{ category: string; rowCount: number }>; policy: { activityLogsRetentionDays: number } };
    };
    expect(overview.overview.categories.length).toBeGreaterThanOrEqual(4);
    expect(overview.overview.policy.activityLogsRetentionDays).toBeGreaterThan(0);

    // Update retention policy
    const policyRes = await app.request('/api/v1/logs/policy', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        activityLogsRetentionDays: 90,
        activityLogsMaxRows: 50_000,
        notificationLogsRetentionDays: 30,
        stripNotificationPayloadsAfterDays: 7,
      }),
    });
    expect(policyRes.status).toBe(200);
    const updatedPolicy = (await policyRes.json()) as {
      policy: { activityLogsRetentionDays: number; stripNotificationPayloadsAfterDays: number };
    };
    expect(updatedPolicy.policy.activityLogsRetentionDays).toBe(90);
    expect(updatedPolicy.policy.stripNotificationPayloadsAfterDays).toBe(7);

    // Dry-run cleanup
    const dryRes = await app.request('/api/v1/logs/prune', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as { result: { dryRun: boolean; totalDeleted: number } };
    expect(dryBody.result.dryRun).toBe(true);

    // Paginated activity search
    const actRes = await app.request('/api/v1/logs/activity?page=1&pageSize=10', { headers: { cookie } });
    expect(actRes.status).toBe(200);
    const actBody = (await actRes.json()) as { logs: unknown[]; total: number; pageSize: number };
    expect(actBody.pageSize).toBe(10);
    expect(typeof actBody.total).toBe('number');

    // Gzip archive export
    const exportRes = await app.request('/api/v1/logs/export?category=activity_logs', { headers: { cookie } });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('gzip');
    expect(exportRes.headers.get('x-content-type-options')).toBe('nosniff');
    const gzBuf = Buffer.from(await exportRes.arrayBuffer());
    const parsed = JSON.parse(gunzipSync(gzBuf).toString('utf8')) as { category: string; rows: unknown[] };
    expect(parsed.category).toBe('activity_logs');
    expect(Array.isArray(parsed.rows)).toBe(true);
  });

  it('security hardening: blocks IMAP SSRF & credential exfiltration, validates preview CSS/logo overrides, and blocks prototype path traversal', async () => {
    const { app, headers } = await bootstrapWorkspace();

    // Create a department with saved IMAP credentials
    const deptRes = await app.request('/api/v1/tickets/departments', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'SecOps Queue',
        email: 'secops@gr8r.test',
        imapEnabled: true,
        imapHost: 'imap.gr8r.test',
        imapPort: 993,
        imapSecure: true,
        imapUser: 'secops@gr8r.test',
        imapPassword: 'real-secret-password',
      }),
    });
    expect(deptRes.status).toBe(201);
    const { department } = (await deptRes.json()) as { department: { id: string } };

    // 1. Credential exfiltration attempt: override host without supplying password
    const exfilRes = await app.request(`/api/v1/tickets/departments/${department.id}/test-imap`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ imapHost: 'attacker.example.com' }),
    });
    expect(exfilRes.status).toBe(400);
    const exfilJson = (await exfilRes.json()) as { ok: boolean; message: string };
    expect(exfilJson.ok).toBe(false);
    expect(exfilJson.message).toMatch(/enter the IMAP password/i);

    // 2. SSRF attempt against internal services & cloud metadata
    for (const blockedHost of ['127.0.0.1', '169.254.169.254', 'postgres', 'localhost']) {
      const ssrfRes = await app.request(`/api/v1/tickets/departments/${department.id}/test-imap`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ imapHost: blockedHost, imapPassword: 'probe-password' }),
      });
      expect(ssrfRes.status).toBe(400);
      const ssrfJson = (await ssrfRes.json()) as { ok: boolean; message: string };
      expect(ssrfJson.ok).toBe(false);
      expect(ssrfJson.message).toContain('SSRF_BLOCKED');
    }

    // 3. CSS injection & SSRF logoUrl validation on live template preview
    const cssInjRes = await app.request('/api/v1/billing/templates/classic/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ brandColor: '#000; } body { background: red; }' }),
    });
    expect(cssInjRes.status).toBe(400);

    const badLogoRes = await app.request('/api/v1/billing/templates/classic/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ logoUrl: 'http://169.254.169.254/latest/meta-data/' }),
    });
    expect(badLogoRes.status).toBe(400);

    // 4. Prototype traversal in automation condition evaluation is blocked
    const protoRuleRes = await app.request('/api/v1/automations', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Proto Guard Test',
        trigger: 'ticket.created',
        conditionLogic: 'all',
        conditions: [{ field: 'constructor.name', operator: 'equals', value: 'Object' }],
        actions: [{ type: 'create_task', config: { title: 'Nope' } }],
      }),
    });
    expect(protoRuleRes.status).toBe(201);
    const { rule } = (await protoRuleRes.json()) as { rule: { id: string } };
    const protoTestRes = await app.request(`/api/v1/automations/${rule.id}/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ samplePayload: { subject: 'Hello' }, evaluateConditions: true }),
    });
    expect(protoTestRes.status).toBe(200);
    const protoTest = (await protoTestRes.json()) as { conditionEvaluation: { matched: boolean } };
    expect(protoTest.conditionEvaluation.matched).toBe(false);
  });
});
