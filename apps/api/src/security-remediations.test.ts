import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSafePdfImageSrc, renderProposalHtml } from '@crm-studio/pdf-templates';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { encryptSecret, generateTotpCode, generateTotpSecret } from './lib/crypto.js';
import { assertSafeHost } from './lib/ssrf.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { EmailTransportRegistry } from './services/email-providers.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { extractPerfexFromMysql } from './services/perfex-parser.js';

function extractCookie(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function setupWorkspace(app: ReturnType<typeof createApp>) {
  const res = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'SecTest Studio',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Ada Owner',
      adminEmail: 'owner@sectest.local',
      password: 'OwnerPassword1!',
    }),
  });
  expect(res.status).toBe(201);
  return {
    cookie: extractCookie(res),
    session: (await res.json()) as { user: { id: string }; workspace: { id: string } },
  };
}

async function inviteAndLogin(app: ReturnType<typeof createApp>, ownerCookie: string, roleId: string, email: string, name: string) {
  const inviteRes = await app.request('/api/v1/members/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ email, name, roleId }),
  });
  expect(inviteRes.status).toBe(201);
  const { member, temporaryPassword } = (await inviteRes.json()) as { member: { id: string }; temporaryPassword: string };

  const loginRes = await app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: temporaryPassword }),
  });
  expect(loginRes.status).toBe(200);
  return { memberId: member.id, cookie: extractCookie(loginRes) };
}

describe('Security Remediations Regression Suite (P0 & P1)', () => {
  it('requires the enrolled factor after Google staff sign-in', async () => {
    const authStore = new MemoryAuthStore();
    const env = loadEnv({ NODE_ENV: 'test', APP_URL: 'https://fixture.example.test' });
    const profile = {
      sub: 'fixture-staff',
      email: 'owner@sectest.local',
      emailVerified: true,
      name: 'Fixture Owner',
      givenName: 'Fixture',
      familyName: 'Owner',
    };
    const app = createApp({ env, authStore, googleIdTokenVerifier: async () => profile });
    const { cookie, session } = await setupWorkspace(app);
    const secret = generateTotpSecret();
    await authStore.updateUser(session.user.id, { totpEnabled: true, totpSecretEnc: encryptSecret(secret, env.ENCRYPTION_KEY) });
    const settings = await app.request('/api/v1/security/settings', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ googleAuth: { enabled: true, clientId: 'fixture-client', allowStaffLogin: true } }),
    });
    expect(settings.status).toBe(200);
    const verifiedIdentity = await app.request('/api/v1/auth/google/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: 'synthetic-google-identity-token' }),
    });
    expect(verifiedIdentity.status).toBe(202);
    expect(verifiedIdentity.headers.get('set-cookie')).not.toContain('crm_studio_session=');
    const completion = await app.request('/api/v1/auth/google/totp', {
      method: 'POST',
      headers: { cookie: extractCookie(verifiedIdentity), 'content-type': 'application/json', origin: env.APP_URL },
      body: JSON.stringify({ totpCode: generateTotpCode(secret) }),
    });
    expect(completion.status).toBe(200);
    expect(completion.headers.get('set-cookie')).toContain('crm_studio_session=');
  });

  it('keeps authentication links in the delivered email and out of the delivery log', async () => {
    const notificationStore = new MemoryNotificationStore();
    const messages: string[] = [];
    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      authStore: new MemoryAuthStore(),
      notificationStore,
      emailTransports: new EmailTransportRegistry({
        resend: {
          provider: 'resend',
          async send(_config, message) {
            messages.push(message.text);
            return { provider: 'resend', messageId: 'fixture-auth-mail' };
          },
        },
      }),
    });
    const { cookie, session } = await setupWorkspace(app);
    const config = await app.request('/api/v1/notifications/email-config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ provider: 'resend', enabled: true, fromEmail: 'no-reply@example.test', apiKey: 'synthetic-mail-fixture' }),
    });
    expect(config.status).toBe(200);
    const reset = await app.request('/api/v1/auth/forgot-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@sectest.local' }),
    });
    expect(reset.status).toBe(200);
    expect(messages[0]).toContain('/reset-password?token=');
    const response = await app.request('/api/v1/notifications/logs', { headers: { cookie } });
    const { logs } = (await response.json()) as { logs: Array<{ id: string; eventType: string; bodyPreview: string; publicUrl: string | null }> };
    const log = logs.find(row => row.eventType === 'auth.password_reset');
    expect(log).toMatchObject({ bodyPreview: '', publicUrl: null });
    const stored = await notificationStore.getDeliveryLog(session.workspace.id, log!.id);
    expect(Object.keys(stored!.payload)).toEqual(['emailPayloadEnc']);
    expect(JSON.stringify(stored)).not.toContain('/reset-password?token=');
  });

  it('enforces mailbox, document delivery, and project read permissions before side effects', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore() });
    const { cookie: owner } = await setupWorkspace(app);
    const send = (path: string, method: string, cookie = owner, body?: Record<string, unknown>) =>
      app.request(`/api/v1${path}`, { method, headers: { 'content-type': 'application/json', cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const roleResponse = await send('/roles', 'POST', owner, {
      name: 'Taskless editor',
      permissions: ['tickets:read', 'tickets:write', 'invoices:read', 'invoices:write', 'proposals:write', 'contracts:write'],
    });
    expect(roleResponse.status).toBe(201);
    const { role } = (await roleResponse.json()) as { role: { id: string } };
    const editor = (await inviteAndLogin(app, owner, role.id, 'editor@fixture.test', 'Fixture Editor')).cookie;

    const departmentResponse = await send('/tickets/departments', 'POST', owner, {
      name: 'Fixture Inbox',
      imapEnabled: true,
      imapHost: 'imap.fixture.test',
      imapUser: 'fixture',
      imapPassword: 'fixture-password',
    });
    expect(departmentResponse.status).toBe(201);
    const { department } = (await departmentResponse.json()) as { department: { id: string } };
    const departmentPath = `/tickets/departments/${department.id}`;
    expect((await send(departmentPath, 'PATCH', editor, { imapHost: 'other.fixture.test' })).status).toBe(403);
    expect((await send(`${departmentPath}/test-imap`, 'POST', editor)).status).toBe(403);
    for (const input of [{ imapHost: 'other.fixture.test' }, { imapSecure: false }]) {
      const response = await send(departmentPath, 'PATCH', owner, input);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'IMAP_PASSWORD_REQUIRED' });
    }
    expect((await send(departmentPath, 'PATCH', editor, { description: 'Ordinary department edit' })).status).toBe(200);
    expect((await send(departmentPath, 'PATCH', owner, { imapHost: 'other.fixture.test', imapPassword: 'replacement-fixture-password' })).status).toBe(200);

    const customerResponse = await send('/customers', 'POST', owner, { companyName: 'Release Fixture', email: 'billing@fixture.test' });
    const { customer } = (await customerResponse.json()) as { customer: { id: string } };
    const schedule = {
      customerId: customer.id,
      frequency: 'monthly',
      nextRunDate: '2026-01-01',
      currency: 'NGN',
      items: [{ name: 'Item', quantity: 1, unitPriceMinor: 10_000 }],
    };
    expect((await send('/billing/recurring', 'POST', editor, { ...schedule, title: 'Auto denied', autoSend: true })).status).toBe(403);
    expect((await send('/billing/recurring', 'POST', owner, { ...schedule, title: 'Scheduled only for sender', autoSend: true })).status).toBe(201);
    expect((await send('/billing/recurring', 'POST', editor, { ...schedule, title: 'Draft only', autoSend: false })).status).toBe(201);
    const run = await send('/billing/recurring/run-due', 'POST', editor, { asOfDate: '2026-01-10' });
    expect(run.status).toBe(200);
    const { generated } = (await run.json()) as { generated: Array<{ status: string }> };
    expect(generated.map(item => item.status)).toEqual(['draft']);
    for (const kind of ['proposals', 'contracts']) {
      expect((await send(`/${kind}/00000000-0000-4000-8000-000000000001/send`, 'POST', editor)).status).toBe(403);
    }

    const projectResponse = await send('/projects', 'POST', owner, { name: 'Fixture project', key: 'FIX' });
    const { project } = (await projectResponse.json()) as { project: { id: string } };
    const taskIds: string[] = [];
    for (const title of ['Prerequisite', 'Dependent']) {
      const response = await send('/tasks', 'POST', owner, { title, projectId: project.id });
      expect(response.status).toBe(201);
      taskIds.push(((await response.json()) as { task: { id: string } }).task.id);
    }
    const [first, second] = taskIds;
    expect((await send(`/tasks/${second}/dependencies`, 'PUT', owner, { dependsOnTaskIds: [first] })).status).toBe(200);
    expect((await send(`/tasks/${first}/dependencies`, 'PUT', owner, { dependsOnTaskIds: [second] })).status).toBe(400);
    expect(await (await send('/workspace/bootstrap', 'GET', editor)).json()).toMatchObject({ projects: [], tasks: [] });
    const visible = (await (await send('/workspace/bootstrap', 'GET')).json()) as { tasks: Array<{ id: string; dependsOnTaskIds?: string[] }> };
    expect(visible.tasks.find(task => task.id === second)?.dependsOnTaskIds).toEqual([first]);
  });

  it('SEC-01: blocks RBAC vertical privilege escalation via member promotion, role editing, and API key minting', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore() });
    const { cookie: ownerCookie } = await setupWorkspace(app);

    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string; permissions: string[] }> };
    const ownerRole = roles.find(r => r.key === 'owner')!;
    const memberRole = roles.find(r => r.key === 'member')!;

    // Owner creates a delegated manager role with members:manage, roles:manage, api_keys:manage (but NOT backups:manage or workspace:manage)
    const mgrRoleRes = await app.request('/api/v1/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        name: 'Team Ops',
        permissions: ['members:manage', 'roles:manage', 'api_keys:manage', 'customers:read'],
      }),
    });
    expect(mgrRoleRes.status).toBe(201);
    const { role: mgrRole } = (await mgrRoleRes.json()) as { role: { id: string } };

    const mgr = await inviteAndLogin(app, ownerCookie, mgrRole.id, 'ops@sectest.local', 'Ops Manager');
    const regular = await inviteAndLogin(app, ownerCookie, memberRole.id, 'dev@sectest.local', 'Regular Dev');

    // 1. Non-owner CANNOT promote another user to Owner
    const promoteToOwner = await app.request(`/api/v1/members/${regular.memberId}/role`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({ roleId: ownerRole.id }),
    });
    expect(promoteToOwner.status).toBe(403);
    expect(((await promoteToOwner.json()) as { code: string }).code).toBe('OWNER_ROLE_RESTRICTED');

    // 2. Non-owner CANNOT promote themselves
    const selfPromote = await app.request(`/api/v1/members/${mgr.memberId}/role`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({ roleId: memberRole.id }),
    });
    expect(selfPromote.status).toBe(403);
    expect(((await selfPromote.json()) as { code: string }).code).toBe('CANNOT_MODIFY_OWN_ROLE');

    // 3. Non-owner CANNOT create a custom role with permissions they do not hold
    const escalateRole = await app.request('/api/v1/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({
        name: 'Shadow Superadmin',
        permissions: ['backups:manage', 'workspace:manage', 'security:manage'],
      }),
    });
    expect(escalateRole.status).toBe(403);
    expect(((await escalateRole.json()) as { code: string }).code).toBe('PRIVILEGE_ESCALATION_DENIED');

    // 4. Non-owner CANNOT edit their own role
    const editOwnRole = await app.request(`/api/v1/roles/${mgrRole.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({ permissions: ['members:manage', 'customers:read'] }),
    });
    expect(editOwnRole.status).toBe(403);
    expect(((await editOwnRole.json()) as { code: string }).code).toBe('CANNOT_MODIFY_OWN_ROLE');

    const deleteOwnRole = await app.request(`/api/v1/roles/${mgrRole.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({ reassignRoleId: memberRole.id }),
    });
    expect(deleteOwnRole.status).toBe(403);
    expect(((await deleteOwnRole.json()) as { code: string }).code).toBe('CANNOT_MODIFY_OWN_ROLE');

    // 5. Non-owner CANNOT mint an API key with scopes they do not hold
    const escalateKey = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({
        name: 'Escalated Key',
        scopes: ['backups:manage', 'payments:write'],
      }),
    });
    expect(escalateKey.status).toBe(403);
    expect(((await escalateKey.json()) as { code: string }).code).toBe('PRIVILEGE_ESCALATION_DENIED');

    // 6. Non-owner CAN mint an API key within their own held scopes
    const validKey = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: mgr.cookie },
      body: JSON.stringify({
        name: 'Scoped Reader Key',
        scopes: ['customers:read'],
      }),
    });
    expect(validKey.status).toBe(201);
    const { apiKey } = (await validKey.json()) as { apiKey: { id: string } };
    const update = (scopes: string[]) =>
      app.request('/api/v1/api-keys/' + apiKey.id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: mgr.cookie },
        body: JSON.stringify({ scopes }),
      });
    expect((await update(['backups:manage'])).status).toBe(403);
    expect((await update(['members:manage', 'customers:read'])).status).toBe(200);
  });

  it('SEC-02: blocks HTML/SVG payment proofs & SVG logos and serves valid proofs as sandboxed attachments', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore() });
    const { cookie } = await setupWorkspace(app);

    // Create customer + invoice
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'ProofTest Corp', currency: 'NGN' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Audit', quantity: 1, unitPriceMinor: 500_000 }],
      }),
    });
    const { invoice } = (await invRes.json()) as { invoice: { publicToken: string } };

    // 1. Reject HTML & SVG & disguised-HTML payment proofs
    for (const bad of [
      { proofFileName: 'receipt.html', proofFileMime: 'text/html', data: '<html><script>alert(1)</script></html>' },
      { proofFileName: 'receipt.svg', proofFileMime: 'image/svg+xml', data: '<svg onload=alert(1)></svg>' },
      { proofFileName: 'receipt.png', proofFileMime: 'image/png', data: '<html><body>phishing</body></html>' },
    ]) {
      const res = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/pay/offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'bank_transfer',
          amountMinor: 100_000,
          reference: `BAD-${Math.random().toString(36).slice(2, 8)}`,
          payerName: 'Mallory',
          proofFileName: bad.proofFileName,
          proofFileMime: bad.proofFileMime,
          proofFileDataBase64: Buffer.from(bad.data).toString('base64'),
        }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('INVALID_PROOF_FILE_TYPE');
    }

    // 2. Valid PNG proof downloads with attachment + sandbox CSP + nosniff
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const okRes = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/pay/offline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'bank_transfer',
        amountMinor: 100_000,
        reference: 'VALID-PROOF-01',
        payerName: 'Alice',
        proofFileName: 'bank-slip.png',
        proofFileMime: 'image/png',
        proofFileDataBase64: tinyPng.toString('base64'),
      }),
    });
    expect(okRes.status).toBe(201);
    const { payment } = (await okRes.json()) as { payment: { id: string } };

    const dlRes = await app.request(`/api/v1/payments/${payment.id}/proof`, { headers: { cookie } });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('attachment;');
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    const proofPolicy = dlRes.headers.get('content-security-policy');
    expect(proofPolicy).toContain("default-src 'none'; sandbox");
    expect(proofPolicy).toContain("frame-ancestors 'none'");

    // 3. Reject SVG upload in /api/v1/billing/branding/logo
    const svgLogoRes = await app.request('/api/v1/billing/branding/logo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        dataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`,
      }),
    });
    expect(svgLogoRes.status).toBe(400);
  });

  it('SEC-03: prevents cross-user Idempotency-Key cache replay and excludes sensitive secret-minting routes', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore() });
    const { cookie: ownerCookie } = await setupWorkspace(app);

    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const guestRole = roles.find(r => r.key === 'guest')!;
    const guest = await inviteAndLogin(app, ownerCookie, guestRole.id, 'guest@sectest.local', 'Guest User');

    const sharedKey = 'idem-shared-cross-role-01';
    const body = JSON.stringify({ companyName: 'Owner Created Co', currency: 'NGN' });

    const ownerCreate = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie, 'idempotency-key': sharedKey },
      body,
    });
    expect(ownerCreate.status).toBe(201);

    // Guest attempting to replay the same Idempotency-Key + body MUST hit RBAC (403), NOT receive cached 201
    const guestReplay = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: guest.cookie, 'idempotency-key': sharedKey },
      body,
    });
    expect(guestReplay.status).toBe(403);
    expect(guestReplay.headers.get('idempotency-replayed')).toBeNull();

    // Sensitive route (/api/v1/api-keys) must NOT replay cached plaintext secrets
    const keyRes1 = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie, 'idempotency-key': 'idem-apikey-01' },
      body: JSON.stringify({ name: 'Key A', scopes: ['customers:read'] }),
    });
    expect(keyRes1.status).toBe(201);
    expect(keyRes1.headers.get('idempotency-replayed')).toBeNull();
  });

  it('SEC-04: blocks SSRF targets in MySQL migration connector and PDF image URLs', async () => {
    for (const unsafeHost of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.4', 'postgres', 'redis', 'gotenberg']) {
      await expect(assertSafeHost(unsafeHost, { resolveDns: false })).rejects.toThrow(/SSRF_BLOCKED/);
      await expect(extractPerfexFromMysql({ host: unsafeHost, port: 3306, user: 'root', password: '', database: 'perfex' })).rejects.toThrow(/SSRF_BLOCKED/);
    }

    // PDF image SSRF allowlist checks
    expect(isSafePdfImageSrc('http://api:4000/health')).toBe(false);
    expect(isSafePdfImageSrc('http://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isSafePdfImageSrc('http://2130706433/secret')).toBe(false);
    expect(isSafePdfImageSrc('http://0x7f000001/secret')).toBe(false);
    expect(isSafePdfImageSrc('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false);
    expect(isSafePdfImageSrc('https://cdn.example.com/logo.png')).toBe(true);
    expect(isSafePdfImageSrc('/api/v1/public/logos/ws-123/logo.png')).toBe(true);

    // Unsafe coverImageUrl & SVG signature are omitted in rendered proposal HTML
    const html = renderProposalHtml({
      proposalNumber: 'PRP-001',
      title: 'Test Proposal',
      status: 'sent',
      issueDate: '2026-12-09',
      expiryDate: '2026-12-30',
      currency: 'NGN',
      workspace: { name: 'Studio', brandColor: '#4b5bd6', logoUrl: 'http://gotenberg:3000/secret' },
      customer: { companyName: 'Acme' },
      blocks: [{ id: 'b1', type: 'cover', title: 'Cover', coverImageUrl: 'http://169.254.169.254/latest/meta-data/' }],
      subtotalMinor: 0,
      discountMinor: 0,
      taxTotalMinor: 0,
      adjustmentMinor: 0,
      totalMinor: 0,
      taxBreakdown: [],
    });
    expect(html).not.toContain('gotenberg:3000');
    expect(html).not.toContain('169.254.169.254');
  });

  it('SEC-07: requires current password before re-enrolling already-enabled TOTP 2FA', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore() });
    const { cookie } = await setupWorkspace(app);

    // Initial enrollment succeeds without password
    const init = await app.request('/api/v1/auth/2fa/setup', { method: 'POST', headers: { cookie } });
    expect(init.status).toBe(200);
    const { secret } = (await init.json()) as { secret: string };

    const confirm = await app.request('/api/v1/auth/2fa/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ code: generateTotpCode(secret) }),
    });
    expect(confirm.status).toBe(200);

    // Calling /2fa/setup again WITHOUT password must fail (403) and keep 2FA active
    const unverifiedReset = await app.request('/api/v1/auth/2fa/setup', { method: 'POST', headers: { cookie } });
    expect(unverifiedReset.status).toBe(403);
    expect(((await unverifiedReset.json()) as { code: string }).code).toBe('TOTP_ALREADY_ENABLED');

    const meRes = await app.request('/api/v1/auth/me', { headers: { cookie } });
    expect(((await meRes.json()) as { user: { totpEnabled: boolean } }).user.totpEnabled).toBe(true);

    // Wrong password rejected (401)
    const wrongPass = await app.request('/api/v1/auth/2fa/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    expect(wrongPass.status).toBe(401);

    // Correct password allows re-enrollment (200)
    const validReenroll = await app.request('/api/v1/auth/2fa/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ password: 'OwnerPassword1!' }),
    });
    expect(validReenroll.status).toBe(200);
  });

  it('SEC-08, SEC-10 & SEC-11: enforces body size limits, RBAC read guards, and per-IP password-spraying brute-force cap', async () => {
    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      authStore: new MemoryAuthStore(),
      authBruteForceMaxAttempts: 3,
    });
    const { cookie: ownerCookie } = await setupWorkspace(app);

    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const guestRole = roles.find(r => r.key === 'guest')!;
    const guest = await inviteAndLogin(app, ownerCookie, guestRole.id, 'guest2@sectest.local', 'Guest Two');

    // SEC-10: Guest cannot read notification delivery logs or payment gateway configs
    const logsRes = await app.request('/api/v1/notifications/logs', { headers: { cookie: guest.cookie } });
    expect(logsRes.status).toBe(403);
    const gwRes = await app.request('/api/v1/payments/gateways', { headers: { cookie: guest.cookie } });
    expect(gwRes.status).toBe(403);

    // SEC-08: Oversized JSON payload (>2 MB) on standard API route rejected with 413
    const hugeRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ companyName: 'A'.repeat(2_200_000) }),
    });
    expect(hugeRes.status).toBe(413);

    // SEC-11: Password spraying across distinct emails from one IP hits secondary per-IP cap (429)
    let hit429 = false;
    for (let i = 0; i < 30; i++) {
      const r = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.99' },
        body: JSON.stringify({ email: `spray-${i}@sectest.local`, password: 'WrongPassword1!' }),
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // SEC-11: /api/v1/auth/google/token is covered by brute-force protection
    let googleHit429 = false;
    for (let i = 0; i < 5; i++) {
      const r = await app.request('/api/v1/auth/google/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.100' },
        body: JSON.stringify({ idToken: 'invalid-token-1234567890' }),
      });
      if (r.status === 429) {
        googleHit429 = true;
        break;
      }
    }
    expect(googleHit429).toBe(true);
  });

  it('SEC-06, SEC-04, SEC-12 & SEC-16 (infra): Nginx, Gotenberg, unprivileged Docker, Redis/DB auth, and CI security gates', async () => {
    const repoRoot = path.resolve(process.cwd(), '../..');
    const nginxConf = await fs.readFile(path.join(repoRoot, 'deploy/nginx.conf'), 'utf8');
    expect(nginxConf).toContain('listen 8080;');
    const indexBlockMatch = nginxConf.match(/location\s*=\s*\/index\.html\s*\{([\s\S]*?)\}/);
    expect(indexBlockMatch?.[1]).toContain('X-Frame-Options');
    expect(indexBlockMatch?.[1]).toContain('X-Content-Type-Options');
    expect(indexBlockMatch?.[1]).toContain('Content-Security-Policy');
    expect(indexBlockMatch?.[1]).toContain("frame-ancestors 'none'");

    const webDocker = await fs.readFile(path.join(repoRoot, 'deploy/Dockerfile.web'), 'utf8');
    expect(webDocker).toMatch(/^FROM (?:nginx|nginxinc)\/nginx-unprivileged:[^\s]+ AS runner$/m);
    expect(webDocker).toMatch(/^USER 101$/m);
    expect(webDocker).toContain('EXPOSE 8080');

    const compose = await fs.readFile(path.join(repoRoot, 'deploy/docker-compose.yml'), 'utf8');
    expect(compose).toContain('--chromium-deny-list=');
    expect(compose).toContain('--requirepass');
    expect(compose).toContain('POSTGRES_PASSWORD:?');
    expect(compose).toContain('no-new-privileges:true');
    expect(compose).toContain('cap_drop:');

    const ciYml = await fs.readFile(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
    expect(ciYml).toContain('pnpm audit --prod');
    expect(ciYml).toContain('gitleaks/gitleaks-action');
    expect(ciYml).toContain('aquasecurity/trivy-action');
  });

  it('SEC-09: authenticates workspace/portal custom-code scopes and gates Custom JS to Owner + server policy', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test', ALLOW_CUSTOM_JS: 'true' }), authStore: new MemoryAuthStore() });
    const { cookie: ownerCookie } = await setupWorkspace(app);

    // Unauthenticated workspace & portal scope reads are rejected (401)
    expect((await app.request('/api/v1/public/custom-code?scope=workspace')).status).toBe(401);
    expect((await app.request('/api/v1/public/custom-code?scope=portal')).status).toBe(401);
    expect((await app.request('/api/v1/public/custom-code?scope=public')).status).toBe(200);

    // Authenticated staff can read workspace scope
    expect((await app.request('/api/v1/public/custom-code?scope=workspace', { headers: { cookie: ownerCookie } })).status).toBe(200);

    // Non-owner with workspace:manage CANNOT enable Custom JS
    const adminRoleRes = await app.request('/api/v1/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ name: 'Settings Admin', permissions: ['workspace:manage'] }),
    });
    const { role: adminRole } = (await adminRoleRes.json()) as { role: { id: string } };
    const nonOwner = await inviteAndLogin(app, ownerCookie, adminRole.id, 'settings@sectest.local', 'Settings Admin');

    const nonOwnerJs = await app.request('/api/v1/settings/custom-code', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: nonOwner.cookie },
      body: JSON.stringify({ enabled: true, workspaceJsEnabled: true, workspaceJs: 'alert(1)' }),
    });
    expect(nonOwnerJs.status).toBe(403);
    expect(((await nonOwnerJs.json()) as { code: string }).code).toBe('OWNER_ONLY_CUSTOM_JS');

    // Production default (ALLOW_CUSTOM_JS unset -> false) blocks Custom JS even for Owner
    const prodApp = createApp({
      env: loadEnv({
        NODE_ENV: 'production',
        APP_URL: 'https://crm.sectest.local',
        SESSION_SECRET: 'a'.repeat(64),
        ENCRYPTION_KEY: 'b'.repeat(64),
      }),
      authStore: new MemoryAuthStore(),
    });
    const { cookie: prodOwner } = await setupWorkspace(prodApp);
    const prodJs = await prodApp.request('/api/v1/settings/custom-code', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: prodOwner, origin: 'https://crm.sectest.local' },
      body: JSON.stringify({ enabled: true, workspaceJsEnabled: true, workspaceJs: 'console.log(1)' }),
    });
    expect(prodJs.status).toBe(403);
    expect(((await prodJs.json()) as { code: string }).code).toBe('CUSTOM_JS_DISABLED');
  });

  it('SEC-12, SEC-15 & SEC-16: hardens /api/docs CSP/pinning/toggle, blocks OpenAPI host spoofing, tightens CSRF, and caps public proof uploads', async () => {
    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.trusted.local' }),
      authStore: new MemoryAuthStore(),
    });
    const { cookie } = await setupWorkspace(app);

    // /api/openapi.json ignores spoofed X-Forwarded-Host
    const specRes = await app.request('/api/openapi.json', {
      headers: { 'x-forwarded-host': 'evil.attacker.test', 'x-forwarded-proto': 'https' },
    });
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { servers: Array<{ url: string }> };
    expect(spec.servers[0]?.url).toBe('https://crm.trusted.local');

    // /api/docs returns dedicated CSP & pinned Scalar version
    const docsRes = await app.request('/api/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(await docsRes.text()).toContain('@scalar/api-reference@1.28.11');

    // ENABLE_API_DOCS=false disables /api/docs and /api/openapi.json
    const disabledDocsApp = createApp({
      env: loadEnv({ NODE_ENV: 'test', ENABLE_API_DOCS: 'false' }),
      authStore: new MemoryAuthStore(),
    });
    expect((await disabledDocsApp.request('/api/docs')).status).toBe(404);
    expect((await disabledDocsApp.request('/api/openapi.json')).status).toBe(404);

    // SEC-16: Production CSRF rejects Sec-Fetch-Site: same-site when Origin/Referer are absent
    const prodApp = createApp({
      env: loadEnv({
        NODE_ENV: 'production',
        APP_URL: 'https://crm.trusted.local',
        SESSION_SECRET: 'a'.repeat(64),
        ENCRYPTION_KEY: 'b'.repeat(64),
      }),
      authStore: new MemoryAuthStore(),
    });
    const { cookie: prodCookie } = await setupWorkspace(prodApp);
    const sameSiteCsrf = await prodApp.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: prodCookie, 'sec-fetch-site': 'same-site' },
      body: JSON.stringify({ companyName: 'Subdomain CSRF Test', currency: 'NGN' }),
    });
    expect(sameSiteCsrf.status).toBe(403);
    expect(((await sameSiteCsrf.json()) as { code: string }).code).toBe('CSRF_ORIGIN_MISMATCH');

    // SEC-15: Per-invoice public proof upload cap (max 5 files -> 6th returns 429)
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'ProofCap Corp', currency: 'NGN' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Retainer', quantity: 1, unitPriceMinor: 250_000 }],
      }),
    });
    const { invoice } = (await invRes.json()) as { invoice: { publicToken: string } };

    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    for (let i = 0; i < 5; i++) {
      const r = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/proof-upload`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `proof-${i}.png`, mimeType: 'image/png', dataBase64: tinyPng }),
      });
      expect(r.status).toBe(201);
    }
    const sixth = await app.request(`/api/v1/public/invoice/${invoice.publicToken}/proof-upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'proof-6.png', mimeType: 'image/png', dataBase64: tinyPng }),
    });
    expect(sixth.status).toBe(429);
    expect(((await sixth.json()) as { code: string }).code).toBe('PROOF_UPLOAD_LIMIT_REACHED');
  });
});
