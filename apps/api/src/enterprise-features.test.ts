import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { verifyWebhookSignature } from './services/webhook-dispatcher.js';

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function setupWorkspace(app: ReturnType<typeof createApp>, email = 'owner@enterprise.test', workspaceName = 'Enterprise Studio') {
  const res = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName,
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Amina Owner',
      adminEmail: email,
      password: 'Password123!',
    }),
  });
  expect(res.status).toBe(201);
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  const data = (await res.json()) as { workspace: { id: string; name: string } };
  return { cookie, workspaceId: data.workspace.id };
}

function extractSetCookies(res: Response): string {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const list = getSetCookie ? getSetCookie.call(res.headers) : res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : [];
  return list.map(c => c.split(';')[0]).join('; ');
}

describe('Enterprise Features — Backup/Restore, Public Docs & PDF Templates, Webhooks, Client Registration, Google OAuth, Turnstile & Granular Roles', () => {
  it('1. Custom Granular Roles & Permissions: CRUD, RBAC enforcement, and safe reassignment on delete', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
    const { cookie } = await setupWorkspace(app);

    // Fetch roles list + catalog + presets
    const listRes = await app.request('/api/v1/roles', { headers: { cookie } });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      roles: Array<{ id: string; key: string; name: string; isSystem: boolean; permissions: string[]; memberCount: number }>;
      permissionCatalog: Array<{ module: string; permissions: Array<{ key: string }> }>;
      presets: Array<{ key: string; name: string; permissions: string[] }>;
    };
    expect(listBody.roles.length).toBeGreaterThanOrEqual(4);
    expect(listBody.permissionCatalog.length).toBeGreaterThanOrEqual(10);
    expect(listBody.presets.length).toBeGreaterThanOrEqual(3);

    const memberRole = listBody.roles.find(r => r.key === 'member')!;
    const ownerRole = listBody.roles.find(r => r.key === 'owner')!;
    expect(memberRole).toBeDefined();
    expect(ownerRole.isSystem).toBe(true);

    // Create a custom role with granular permissions (can read/write customers, cannot manage backups or roles)
    const createRes = await app.request('/api/v1/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'CRM Specialist',
        description: 'Can manage customers and estimates only',
        permissions: ['customers:read', 'customers:write', 'estimates:read', 'estimates:send'],
      }),
    });
    expect(createRes.status).toBe(201);
    const { role: customRole } = (await createRes.json()) as { role: { id: string; key: string; name: string; isSystem: boolean; permissions: string[] } };
    expect(customRole.isSystem).toBe(false);
    expect(customRole.permissions).toContain('estimates:send');

    // Update custom role permissions
    const patchRes = await app.request(`/api/v1/roles/${customRole.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'CRM & Billing Approver',
        permissions: ['customers:read', 'customers:write', 'estimates:read', 'estimates:send', 'invoices:read'],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { role: { name: string; permissions: string[] } };
    expect(patched.role.name).toBe('CRM & Billing Approver');
    expect(patched.role.permissions).toContain('invoices:read');

    // Invite a member assigned to this custom role and accept invitation
    const inviteRes = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        email: 'specialist@enterprise.test',
        name: 'Tunde Specialist',
        roleId: customRole.id,
      }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as { temporaryPassword: string; member: { id: string; email: string } };
    expect(inviteBody.temporaryPassword).toBeTruthy();

    const acceptRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'specialist@enterprise.test',
        password: inviteBody.temporaryPassword,
      }),
    });
    expect(acceptRes.status).toBe(200);
    const specialistCookie = acceptRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    // Verify RBAC: specialist CAN create customer, CANNOT manage backups or roles
    const allowedCustomer = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: specialistCookie },
      body: JSON.stringify({ companyName: 'Specialist Client Ltd', currency: 'NGN' }),
    });
    expect(allowedCustomer.status).toBe(201);

    const deniedBackup = await app.request('/api/v1/backups', {
      headers: { cookie: specialistCookie },
    });
    expect(deniedBackup.status).toBe(403);

    const deniedCreateRole = await app.request('/api/v1/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: specialistCookie },
      body: JSON.stringify({ name: 'Hacker Role', permissions: ['workspace:manage'] }),
    });
    expect(deniedCreateRole.status).toBe(403);

    // System role cannot be deleted
    const delOwner = await app.request(`/api/v1/roles/${ownerRole.id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(delOwner.status).toBe(403);

    // Deleting custom role assigned to a member without reassignRoleId returns 409
    const delInUse = await app.request(`/api/v1/roles/${customRole.id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(delInUse.status).toBe(409);

    // Deleting custom role WITH reassignRoleId succeeds and moves the member safely
    const delReassign = await app.request(`/api/v1/roles/${customRole.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ reassignRoleId: memberRole.id }),
    });
    expect(delReassign.status).toBe(200);
  });

  it('2. Full Backup & Portable Migration Restore, Scheduler, and Retention Policy', async () => {
    const sourceApp = createApp({
      env: loadEnv({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'source-installation-secret-key-32-chars!!',
      }),
    });
    const { cookie } = await setupWorkspace(sourceApp, 'founder@migrate.test', 'Migrate Source Workspace');

    // Configure backup scheduler & retention (keep max 1 backup)
    const schedRes = await sourceApp.request('/api/v1/backups/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        enabled: true,
        frequency: 'daily',
        hourUtc: 2,
        retentionCount: 1,
        retentionDays: 14,
        includeFiles: true,
        includeSecrets: true,
      }),
    });
    expect(schedRes.status).toBe(200);
    const { settings } = (await schedRes.json()) as { settings: { enabled: boolean; frequency: string; nextRunAt: string | null; retentionCount: number } };
    expect(settings.enabled).toBe(true);
    expect(settings.frequency).toBe('daily');
    expect(settings.nextRunAt).toBeTruthy();
    expect(settings.retentionCount).toBe(1);

    // Run first backup
    const run1Res = await sourceApp.request('/api/v1/backups/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ includeFiles: true, includeSecrets: true, migrationPassphrase: 'PortableMigrationPassword!' }),
    });
    expect(run1Res.status).toBe(201);
    const { run: run1 } = (await run1Res.json()) as { run: { id: string; checksumSha256: string; status: string } };
    expect(run1.status).toBe('completed');
    expect(run1.checksumSha256).toHaveLength(64);

    // Run second backup — retentionCount=1 should prune run1 automatically
    const run2Res = await sourceApp.request('/api/v1/backups/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ includeFiles: true, includeSecrets: true, migrationPassphrase: 'PortableMigrationPassword!' }),
    });
    expect(run2Res.status).toBe(201);
    const { run: run2 } = (await run2Res.json()) as { run: { id: string; checksumSha256: string } };

    const listAfterRetention = await sourceApp.request('/api/v1/backups', { headers: { cookie } });
    const listJson = (await listAfterRetention.json()) as { runs: Array<{ id: string }> };
    expect(listJson.runs.length).toBe(1);
    expect(listJson.runs[0]?.id).toBe(run2.id);

    // Download the gzipped backup archive
    const downloadRes = await sourceApp.request(`/api/v1/backups/${run2.id}/download`, { headers: { cookie } });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-type')).toContain('gzip');
    expect(downloadRes.headers.get('x-backup-checksum')).toBe(run2.checksumSha256);
    const archiveBytes = new Uint8Array(await downloadRes.arrayBuffer());
    const archiveBase64 = Buffer.from(archiveBytes).toString('base64');

    // Spin up a brand-new installation with a DIFFERENT ENCRYPTION_KEY
    const targetApp = createApp({
      env: loadEnv({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'brand-new-target-installation-key-32ch!!',
      }),
    });

    // Validate on fresh target installation with correct passphrase
    const valRes = await targetApp.request('/api/v1/auth/setup/restore/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archiveBase64, migrationPassphrase: 'PortableMigrationPassword!' }),
    });
    expect(valRes.status).toBe(200);
    const valBody = (await valRes.json()) as { valid: boolean; checksumMatched: boolean; manifest?: { sourceWorkspaceName: string } };
    expect(valBody.valid).toBe(true);
    expect(valBody.checksumMatched).toBe(true);
    expect(valBody.manifest?.sourceWorkspaceName).toBe('Migrate Source Workspace');

    // Restore onto fresh installation
    const restoreRes = await targetApp.request('/api/v1/auth/setup/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archiveBase64, migrationPassphrase: 'PortableMigrationPassword!' }),
    });
    expect(restoreRes.status).toBe(201);
    const restoreBody = (await restoreRes.json()) as { restored: boolean; totalRowsRestored: number; workspaceName: string };
    expect(restoreBody.restored).toBe(true);
    expect(restoreBody.workspaceName).toBe('Migrate Source Workspace');
    expect(restoreBody.totalRowsRestored).toBeGreaterThan(0);

    // Verify migrated admin can log into the brand-new installation!
    const loginRes = await targetApp.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'founder@migrate.test', password: 'Password123!' }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as { workspace: { name: string }; user: { email: string } };
    expect(loginData.workspace.name).toBe('Migrate Source Workspace');
    expect(loginData.user.email).toBe('founder@migrate.test');
    const audit = await targetApp.request('/api/v1/security-audit/events', { headers: { cookie: loginRes.headers.get('set-cookie')!.split(';')[0]! } });
    expect(await audit.json()).toMatchObject({ events: [{ action: 'restore', channel: 'setup', after: { status: 'restored' } }] });
  });

  it('3. Logo Upload, Distinct PDF Template Previews, Fixed CSP Print View, & Public Receipt JSON', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.studio.test' }) });
    const { cookie } = await setupWorkspace(app);

    // Upload workspace logo PNG
    const uploadRes = await app.request('/api/v1/billing/branding/logo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`,
      }),
    });
    expect(uploadRes.status).toBe(201);
    const { logoUrl } = (await uploadRes.json()) as { logoUrl: string };
    expect(logoUrl).toMatch(/^\/api\/v1\/public\/logos\//);

    // Fetch public logo file
    const logoFetch = await app.request(logoUrl);
    expect(logoFetch.status).toBe(200);
    expect(logoFetch.headers.get('content-type')).toBe('image/png');

    // Fetch CSP-safe print toolbar script
    const toolbarRes = await app.request('/api/v1/public/print-toolbar.js');
    expect(toolbarRes.status).toBe(200);
    expect(toolbarRes.headers.get('content-type')).toContain('javascript');
    const toolbarJs = await toolbarRes.text();
    expect(toolbarJs).toContain('window.print()');

    // Live preview all 4 PDF templates and confirm SAMEORIGIN + distinct designs + logo present
    const previews: Record<string, string> = {};
    for (const key of ['studio_minimal', 'executive_classic', 'bold_brand', 'compact']) {
      const pRes = await app.request(`/api/v1/billing/templates/${key}/preview`, { headers: { cookie } });
      expect(pRes.status).toBe(200);
      expect(pRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(pRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
      const html = await pRes.text();
      expect(html).toContain(logoUrl);
      expect(html).toContain('data-print-trigger="1"');
      expect(html).not.toContain('onclick=');
      previews[key] = html;
    }
    expect(previews.bold_brand).toContain('class="bold-hero"');
    expect(previews.executive_classic).toContain('class="classic-top-rule"');
    expect(previews.compact).toContain('class="compact-head"');

    // Create customer, invoice, and payment to verify public invoice + public receipt JSON & HTML
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Lagos Cloud Ltd', currency: 'NGN', email: 'billing@lagoscloud.test' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        issueDate: '2026-12-08',
        dueDate: '2026-12-22',
        items: [{ name: 'Cloud Architecture', quantity: 1, unit: 'project', unitPriceMinor: 500_000_00, taxRateIds: [] }],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice } = (await invRes.json()) as { invoice: { id: string; publicToken: string } };

    const payRes = await app.request('/api/v1/payments/manual', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        invoiceId: invoice.id,
        method: 'bank_transfer',
        amountMinor: 500_000_00,
        paymentDate: '2026-12-08',
        reference: 'NIP-2026-881',
      }),
    });
    expect(payRes.status).toBe(201);
    const { payment } = (await payRes.json()) as { payment: { id: string; receiptNumber: string } };

    // Public invoice JSON includes workspace logo & publicReceiptUrl on payment
    const pubInvRes = await app.request(`/api/v1/public/invoice/${invoice.publicToken}`);
    expect(pubInvRes.status).toBe(200);
    const pubInv = (await pubInvRes.json()) as {
      workspace: { logoUrl: string | null };
      payments: Array<{ id: string; publicReceiptUrl: string }>;
    };
    expect(pubInv.workspace.logoUrl).toBe(logoUrl);
    expect(pubInv.payments[0]?.publicReceiptUrl).toContain(`/p/receipt/${invoice.publicToken}/${payment.id}`);

    // Public invoice HTML print view has SAMEORIGIN header & CSP-safe toolbar
    const pubHtmlRes = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/html`);
    expect(pubHtmlRes.status).toBe(200);
    expect(pubHtmlRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const pubHtml = await pubHtmlRes.text();
    expect(pubHtml).toContain('/api/v1/public/print-toolbar.js');
    expect(pubHtml).toContain(logoUrl);

    // Public receipt JSON endpoint for responsive /p/receipt/:token/:paymentId page
    const pubReceiptRes = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/payments/${payment.id}/receipt`);
    expect(pubReceiptRes.status).toBe(200);
    const pubReceipt = (await pubReceiptRes.json()) as {
      workspace: { logoUrl: string | null };
      payment: { receiptNumber: string; amountMinor: number };
      htmlUrl: string;
      pdfUrl: string;
    };
    expect(pubReceipt.workspace.logoUrl).toBe(logoUrl);
    expect(pubReceipt.payment.receiptNumber).toBe(payment.receiptNumber);
    expect(pubReceipt.payment.amountMinor).toBe(500_000_00);
    expect(pubReceipt.htmlUrl).toContain(`/payments/${payment.id}/receipt/html`);
    expect(pubReceipt.pdfUrl).toContain(`/payments/${payment.id}/receipt/pdf`);
  });

  it('4. Outgoing Webhooks dispatch HMAC-SHA256 signed payloads across CRM, Estimates, Invoices, Credit Notes, & Payments', async () => {
    const receivedEvents: Array<{ event: string; signature: string; timestamp: string; rawBody: string }> = [];
    const webhookFetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      receivedEvents.push({
        event: headers.get('x-crm-event') ?? '',
        signature: headers.get('x-crm-signature-256') ?? '',
        timestamp: headers.get('x-crm-timestamp') ?? '',
        rawBody,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), webhookFetchImpl });
    const { cookie } = await setupWorkspace(app);

    const whRes = await app.request('/api/v1/webhooks/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'All Business Events',
        url: 'https://hooks.example.test/crm',
        events: [
          'customer.created',
          'contact.created',
          'estimate.created',
          'estimate.accepted',
          'invoice.created',
          'credit_note.created',
          'credit_note.applied',
          'payment.created',
          'payment.succeeded',
          'invoice.paid',
        ],
      }),
    });
    expect(whRes.status).toBe(201);
    const { signingSecret } = (await whRes.json()) as { signingSecret: string };

    // Create customer + contact
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Webhook Client Co', currency: 'NGN' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ firstName: 'Chidi', lastName: 'Okonkwo', email: 'chidi@webhook.test', isPrimary: true }),
    });
    expect(contactRes.status).toBe(201);

    // Create estimate & accept via public link
    const estRes = await app.request('/api/v1/estimates', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        issueDate: '2026-12-08',
        expiryDate: '2026-12-30',
        items: [{ name: 'Discovery Phase', quantity: 1, unit: 'phase', unitPriceMinor: 200_000_00, taxRateIds: [] }],
      }),
    });
    expect(estRes.status).toBe(201);
    const { estimate } = (await estRes.json()) as { estimate: { id: string; publicToken: string } };

    const acceptEst = await app.request(`/api/v1/public/estimate/${estimate.publicToken}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signerName: 'Chidi Okonkwo', signerEmail: 'chidi@webhook.test', signatureData: 'Chidi Okonkwo' }),
    });
    expect(acceptEst.status).toBe(200);

    // Create invoice, credit note + apply, and pay remaining balance
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        issueDate: '2026-12-08',
        dueDate: '2026-12-22',
        status: 'sent',
        items: [{ name: 'Implementation', quantity: 1, unit: 'project', unitPriceMinor: 300_000_00, taxRateIds: [] }],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice } = (await invRes.json()) as { invoice: { id: string } };

    const cnRes = await app.request('/api/v1/credit-notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        issueDate: '2026-12-08',
        reason: 'Early-bird discount credit',
        items: [{ name: 'Loyalty Credit', quantity: 1, unit: 'credit', unitPriceMinor: 50_000_00, taxRateIds: [] }],
      }),
    });
    expect(cnRes.status).toBe(201);
    const { creditNote } = (await cnRes.json()) as { creditNote: { id: string } };

    const applyCnRes = await app.request(`/api/v1/credit-notes/${creditNote.id}/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ invoiceId: invoice.id, amountMinor: 50_000_00 }),
    });
    expect(applyCnRes.status).toBe(201);

    const payRes = await app.request('/api/v1/payments/manual', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        invoiceId: invoice.id,
        method: 'bank_transfer',
        amountMinor: 250_000_00,
        paymentDate: '2026-12-08',
        reference: 'WH-PAY-001',
      }),
    });
    expect(payRes.status).toBe(201);

    // Wait briefly for fire-and-forget webhook promises to settle
    await new Promise(resolve => setTimeout(resolve, 60));

    const eventNames = receivedEvents.map(e => e.event);
    for (const expectedEvent of [
      'customer.created',
      'contact.created',
      'estimate.created',
      'estimate.accepted',
      'invoice.created',
      'credit_note.created',
      'credit_note.applied',
      'payment.created',
      'payment.succeeded',
      'invoice.paid',
    ]) {
      expect(eventNames).toContain(expectedEvent);
    }

    // Verify every single signature is cryptographically valid
    for (const ev of receivedEvents) {
      expect(verifyWebhookSignature(signingSecret, ev.timestamp, ev.rawBody, ev.signature)).toBe(true);
    }
  });

  it('5. Client Self-Registration supports both Admin Manual Approval and Instant Auto-Approval', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
    const { cookie } = await setupWorkspace(app);

    // Mode A: Manual Approval
    const cfgManual = await app.request('/api/v1/security/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        clientRegistration: { enabled: true, approvalMode: 'manual', requireCompanyName: true },
      }),
    });
    expect(cfgManual.status).toBe(200);

    const regPendingRes = await app.request('/api/v1/auth/client-register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Zainab',
        lastName: 'Bello',
        email: 'zainab@clienta.test',
        password: 'ClientPassword123!',
        companyName: 'Client A Ventures',
        phone: '+2348011112222',
      }),
    });
    expect(regPendingRes.status).toBe(202);
    const pendingBody = (await regPendingRes.json()) as { status: string; registration: { id: string } };
    expect(pendingBody.status).toBe('pending');

    // Cannot log in to portal before admin approval
    const loginBeforeApprove = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'zainab@clienta.test', password: 'ClientPassword123!' }),
    });
    expect(loginBeforeApprove.status).toBe(401);

    // Admin reviews & approves
    const listPending = await app.request('/api/v1/client-registrations?status=pending', { headers: { cookie } });
    expect(listPending.status).toBe(200);
    const listPendingJson = (await listPending.json()) as { registrations: Array<{ id: string }> };
    expect(listPendingJson.registrations.length).toBe(1);

    const approveRes = await app.request(`/api/v1/client-registrations/${pendingBody.registration.id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ action: 'approve' }),
    });
    expect(approveRes.status).toBe(200);

    // Now client logs into portal successfully!
    const loginAfterApprove = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'zainab@clienta.test', password: 'ClientPassword123!' }),
    });
    expect(loginAfterApprove.status).toBe(200);

    // Mode B: Instant Auto-Approval
    const cfgAuto = await app.request('/api/v1/security/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        clientRegistration: { enabled: true, approvalMode: 'auto', requireCompanyName: false },
      }),
    });
    expect(cfgAuto.status).toBe(200);

    const regAutoRes = await app.request('/api/v1/auth/client-register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Kemi',
        lastName: 'Adeyemi',
        email: 'kemi@instantclient.test',
        password: 'ClientPassword123!',
        companyName: 'Instant Client Ltd',
      }),
    });
    expect(regAutoRes.status).toBe(201);
    const autoBody = (await regAutoRes.json()) as { status: string; session: { contact: { email: string } } };
    expect(autoBody.status).toBe('approved');
    expect(autoBody.session.contact.email).toBe('kemi@instantclient.test');

    // Immediate portal session cookie works right away!
    const portalCookie = extractSetCookies(regAutoRes);
    const meRes = await app.request('/api/v1/portal/auth/me', { headers: { cookie: portalCookie } });
    expect(meRes.status).toBe(200);
  });

  it('6. Google OAuth 2.0 + PKCE Signup & Login for both Staff (with domain allowlist) and Client Portal', async () => {
    let mockProfile = {
      sub: 'google-sub-staff-1',
      email: 'newstaff@agency.test',
      emailVerified: true,
      name: 'David Designer',
      givenName: 'David',
      familyName: 'Designer',
    };

    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.agency.test' }),
      googleCodeExchanger: async () => mockProfile,
      googleIdTokenVerifier: async () => mockProfile,
    });
    const { cookie } = await setupWorkspace(app);

    // Configure Google OAuth + Auto-approved portal registration
    const cfgRes = await app.request('/api/v1/security/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        googleAuth: {
          enabled: true,
          clientId: '1234567890-mock.apps.googleusercontent.com',
          clientSecret: 'GOCSPX-mock-secret',
          allowStaffLogin: true,
          allowStaffSignup: true,
          allowedStaffDomains: ['agency.test'],
          allowClientPortalAuth: true,
        },
        clientRegistration: {
          enabled: true,
          approvalMode: 'auto',
        },
      }),
    });
    expect(cfgRes.status).toBe(200);

    // Verify public config exposes Google enabled, NEVER clientSecret
    const pubCfgRes = await app.request('/api/v1/auth/public-config');
    expect(pubCfgRes.status).toBe(200);
    const pubCfg = (await pubCfgRes.json()) as { googleAuth: { enabled: boolean; staffEnabled: boolean; portalEnabled: boolean } };
    expect(pubCfg.googleAuth.enabled).toBe(true);
    expect(pubCfg.googleAuth.staffEnabled).toBe(true);
    expect(pubCfg.googleAuth.portalEnabled).toBe(true);
    expect(JSON.stringify(pubCfg)).not.toContain('GOCSPX-mock-secret');

    // Start Staff OAuth flow (PKCE + CSRF state cookie)
    const startRes = await app.request('/api/v1/auth/google/start?audience=staff');
    expect(startRes.status).toBe(302);
    const authUrl = new URL(startRes.headers.get('location')!);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const state = authUrl.searchParams.get('state')!;
    const oauthCookie = extractSetCookies(startRes);

    // Complete Staff OAuth callback -> auto-creates staff account matching @agency.test & sets session cookie
    const cbRes = await app.request(`/api/v1/auth/google/callback?code=auth_code_1&state=${encodeURIComponent(state)}`, {
      headers: { cookie: oauthCookie },
    });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toBe('https://crm.agency.test/');
    const staffSessionCookie = extractSetCookies(cbRes);

    const staffMe = await app.request('/api/v1/auth/me', { headers: { cookie: staffSessionCookie } });
    expect(staffMe.status).toBe(200);
    const staffMeJson = (await staffMe.json()) as { user: { email: string; name: string } };
    expect(staffMeJson.user.email).toBe('newstaff@agency.test');

    // Non-allowlisted domain is rejected for staff auto-signup
    mockProfile = {
      sub: 'google-sub-outsider',
      email: 'intruder@gmail.com',
      emailVerified: true,
      name: 'Random Person',
      givenName: 'Random',
      familyName: 'Person',
    };
    const outsiderRes = await app.request('/api/v1/auth/google/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: 'mock-id-token-outsider', audience: 'staff' }),
    });
    expect(outsiderRes.status).toBe(403);

    // Client Portal Google Sign-Up / Sign-In creates client profile & logs them into portal
    mockProfile = {
      sub: 'google-sub-client-1',
      email: 'buyer@clientcorp.com',
      emailVerified: true,
      name: 'Grace Buyer',
      givenName: 'Grace',
      familyName: 'Buyer',
    };
    const portalGoogleRes = await app.request('/api/v1/auth/google/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: 'mock-id-token-portal', audience: 'portal' }),
    });
    expect(portalGoogleRes.status).toBe(200);
    const portalBody = (await portalGoogleRes.json()) as { status: string; session: { contact: { email: string } } };
    expect(portalBody.status).toBe('authenticated');
    expect(portalBody.session.contact.email).toBe('buyer@clientcorp.com');
  });

  it('7. Cloudflare Turnstile protects Login & Forms via server-side siteverify', async () => {
    const securityFetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const bodyStr = init?.body ? String(init.body) : '';
      const params = new URLSearchParams(bodyStr);
      const token = params.get('response');
      if (token === 'valid-turnstile-token') {
        return new Response(
          JSON.stringify({
            success: true,
            hostname: 'crm.studio.test',
            action: params.get('action') || undefined,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), securityFetchImpl });
    const { cookie } = await setupWorkspace(app, 'admin@turnstile.test');

    // Enable Turnstile on staffLogin and clientRegistration
    const cfgRes = await app.request('/api/v1/security/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        turnstile: {
          enabled: true,
          siteKey: '0x4AAAAAA_MOCK_SITE_KEY',
          secretKey: '0x4AAAAAA_MOCK_SECRET_KEY',
          appearance: 'interaction-only',
          allowedHostnames: ['crm.studio.test'],
          forms: {
            staffLogin: true,
            forgotPassword: true,
            portalLogin: true,
            clientRegistration: true,
            webToLead: true,
          },
        },
        clientRegistration: {
          enabled: true,
          approvalMode: 'auto',
        },
      }),
    });
    expect(cfgRes.status).toBe(200);

    // Public config exposes siteKey + appearance + per-form flags, never secretKey
    const pubCfgRes = await app.request('/api/v1/auth/public-config');
    const pubCfg = (await pubCfgRes.json()) as { turnstile: { enabled: boolean; siteKey: string; appearance: string } };
    expect(pubCfg.turnstile.enabled).toBe(true);
    expect(pubCfg.turnstile.siteKey).toBe('0x4AAAAAA_MOCK_SITE_KEY');
    expect(pubCfg.turnstile.appearance).toBe('interaction-only');
    expect(JSON.stringify(pubCfg)).not.toContain('0x4AAAAAA_MOCK_SECRET_KEY');

    // Staff login without Turnstile token -> 403 TURNSTILE_REQUIRED
    const missingTokenLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@turnstile.test', password: 'Password123!' }),
    });
    expect(missingTokenLogin.status).toBe(403);
    const missingBody = (await missingTokenLogin.json()) as { code: string };
    expect(missingBody.code).toBe('TURNSTILE_REQUIRED');

    // Staff login with invalid Turnstile token -> 403 TURNSTILE_VERIFICATION_FAILED
    const badTokenLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@turnstile.test', password: 'Password123!', turnstileToken: 'forged-token' }),
    });
    expect(badTokenLogin.status).toBe(403);
    const badBody = (await badTokenLogin.json()) as { code: string };
    expect(badBody.code).toBe('TURNSTILE_VERIFICATION_FAILED');

    // Staff login with valid Turnstile token -> 200 OK
    const okLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@turnstile.test', password: 'Password123!', turnstileToken: 'valid-turnstile-token' }),
    });
    expect(okLogin.status).toBe(200);

    // Client self-registration without token -> 403, with valid token -> 201
    const regNoToken = await app.request('/api/v1/auth/client-register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Bot',
        lastName: 'Check',
        email: 'human@client.test',
        password: 'ClientPassword123!',
      }),
    });
    expect(regNoToken.status).toBe(403);

    const regValidToken = await app.request('/api/v1/auth/client-register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Real',
        lastName: 'Human',
        email: 'human@client.test',
        password: 'ClientPassword123!',
        turnstileToken: 'valid-turnstile-token',
      }),
    });
    expect(regValidToken.status).toBe(201);
  });
});
