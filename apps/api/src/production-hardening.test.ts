import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { assertProductionSecrets, loadEnv } from './config/env.js';
import { sanitizeHtml, sanitizeProposalBlocks } from './lib/sanitize.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { EmailTransportRegistry, type DecryptedEmailConfig, type EmailSendRequest, type EmailTransportAdapter } from './services/email-providers.js';
import { LocalStorageService, S3StorageService } from './services/storage-service.js';

function extractCookie(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function setupWorkspace(app: ReturnType<typeof createApp>) {
  const res = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'ProdCo Studio',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Tunde Owner',
      adminEmail: 'owner@prodco.test',
      password: 'StrongPassword1!',
    }),
  });
  expect(res.status).toBe(201);
  return {
    cookie: extractCookie(res),
    session: (await res.json()) as { user: { id: string }; workspace: { id: string } },
  };
}

describe('Production Readiness Hardening', () => {
  it('enforces strong production secrets via assertProductionSecrets', () => {
    const devEnv = loadEnv({ NODE_ENV: 'development' });
    expect(() => assertProductionSecrets(devEnv)).not.toThrow();

    const weakProd = loadEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'dev-session-secret-change-in-production',
      ENCRYPTION_KEY: 'dev-encryption-key-change-in-production',
    });
    expect(() => assertProductionSecrets(weakProd)).toThrow(/SESSION_SECRET/);

    const strongProd = loadEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'a'.repeat(48),
      ENCRYPTION_KEY: 'b'.repeat(48),
    });
    expect(() => assertProductionSecrets(strongProd)).not.toThrow();
  });

  it('stores, retrieves, deletes, and health-checks objects in LocalStorageService and S3StorageService (SigV4)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-studio-storage-'));
    try {
      const local = new LocalStorageService(tmpDir);
      const putRes = await local.putObject('workspaces/w1/test.txt', new TextEncoder().encode('hello storage'), 'text/plain');
      expect(putRes.driver).toBe('local');
      expect(putRes.sizeBytes).toBe(13);

      const got = await local.getObject('workspaces/w1/test.txt');
      expect(new TextDecoder().decode(got!)).toBe('hello storage');

      const health = await local.checkHealth();
      expect(health.ok).toBe(true);

      await local.deleteObject('workspaces/w1/test.txt');
      expect(await local.getObject('workspaces/w1/test.txt')).toBeNull();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    // S3StorageService with mock fetch verifies AWS4-HMAC-SHA256 signing headers
    const capturedCalls: Array<{ url: string; method: string; auth: string; amzDate: string; payloadHash: string }> = [];
    const bucketStore = new Map<string, Uint8Array>();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      capturedCalls.push({
        url,
        method,
        auth: headers.get('authorization') ?? '',
        amzDate: headers.get('x-amz-date') ?? '',
        payloadHash: headers.get('x-amz-content-sha256') ?? '',
      });
      if (method === 'PUT') {
        bucketStore.set(url, new Uint8Array(init?.body as Buffer));
        return new Response('', { status: 200 });
      }
      if (method === 'GET') {
        const data = bucketStore.get(url);
        return data ? new Response(Buffer.from(data), { status: 200 }) : new Response('Not Found', { status: 404 });
      }
      if (method === 'DELETE') {
        bucketStore.delete(url);
        return new Response(null, { status: 204 });
      }
      if (method === 'HEAD') {
        return new Response('', { status: 200 });
      }
      return new Response('', { status: 405 });
    };

    const s3 = new S3StorageService(
      {
        endpoint: 'https://r2.example.com',
        bucket: 'crm-uploads',
        region: 'auto',
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'SECRET_TEST_KEY',
        publicBaseUrl: 'https://cdn.example.com',
      },
      mockFetch,
    );

    const s3Put = await s3.putObject('docs/invoice.pdf', new Uint8Array([1, 2, 3, 4]), 'application/pdf');
    expect(s3Put.driver).toBe('s3');
    expect(s3Put.publicUrl).toBe('https://cdn.example.com/docs/invoice.pdf');
    expect(capturedCalls[0]?.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/\d{8}\/auto\/s3\/aws4_request/);
    expect(capturedCalls[0]?.amzDate).toMatch(/^\d{8}T\d{6}Z$/);

    const s3Got = await s3.getObject('docs/invoice.pdf');
    expect(Array.from(s3Got!)).toEqual([1, 2, 3, 4]);
    expect((await s3.checkHealth()).ok).toBe(true);

    await s3.deleteObject('docs/invoice.pdf');
    expect(await s3.getObject('docs/invoice.pdf')).toBeNull();
  });

  it('uploads, lists, downloads, deletes files, blocks dangerous extensions, and allows public payment proof uploads', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-studio-files-'));
    try {
      const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: tmpDir, MAX_UPLOAD_MB: '5' });
      const app = createApp({ env, authStore: new MemoryAuthStore() });
      const { cookie } = await setupWorkspace(app);

      // 1. Valid JSON base64 upload
      const upRes = await app.request('/api/v1/files', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'brief.pdf',
          mimeType: 'application/pdf',
          dataBase64: Buffer.from('%PDF-1.4 fake pdf bytes').toString('base64'),
        }),
      });
      expect(upRes.status).toBe(201);
      const { file } = (await upRes.json()) as { file: { id: string; name: string; sizeBytes: number } };
      expect(file.name).toBe('brief.pdf');
      expect(file.sizeBytes).toBeGreaterThan(10);

      // 2. Reject dangerous file extensions (.exe, .html, .svg)
      for (const bad of [
        { name: 'payload.exe', mimeType: 'application/octet-stream' },
        { name: 'xss.html', mimeType: 'text/plain' },
        { name: 'evil.svg', mimeType: 'image/svg+xml' },
      ]) {
        const badRes = await app.request('/api/v1/files', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ ...bad, dataBase64: Buffer.from('bad').toString('base64') }),
        });
        expect(badRes.status).toBe(400);
      }

      // 3. List & download
      const listRes = await app.request('/api/v1/files', { headers: { cookie } });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { files: Array<{ id: string }> };
      expect(listed.files.some(f => f.id === file.id)).toBe(true);

      const dlRes = await app.request(`/api/v1/files/${file.id}/download`, { headers: { cookie } });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-type')).toContain('application/pdf');
      expect(await dlRes.text()).toContain('%PDF-1.4');

      // 4. Delete
      const delRes = await app.request(`/api/v1/files/${file.id}`, { method: 'DELETE', headers: { cookie } });
      expect(delRes.status).toBe(200);
      const missingRes = await app.request(`/api/v1/files/${file.id}/download`, { headers: { cookie } });
      expect(missingRes.status).toBe(404);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('strips Stored XSS payloads in sanitizeHtml, KB articles, and proposals', async () => {
    const dirty =
      '<p>Hello <strong>World</strong></p><script>alert(1)</script><scr<script>ipt>evil()</script><img src="x" onerror="alert(2)" /><a href="javascript:alert(3)">click</a><iframe src="https://evil.com"></iframe><img src="data:image/png;base64,iVBORw0KGgo=" />';
    const clean = sanitizeHtml(dirty);
    expect(clean).toContain('<p>Hello <strong>World</strong></p>');
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onerror/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).toContain('data:image/png;base64,iVBORw0KGgo=');

    const blocks = sanitizeProposalBlocks([
      { id: 'b1', type: 'rich_text', heading: 'Intro', html: '<p>Scope</p><script>steal()</script>' },
      { id: 'b2', type: 'terms', heading: 'Terms' },
    ]);
    expect((blocks[0] as { html: string }).html).toBe('<p>Scope</p>');

    // Verify end-to-end on KB article API
    const env = loadEnv({ NODE_ENV: 'test' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });
    const { cookie } = await setupWorkspace(app);

    const kbRes = await app.request('/api/v1/kb/articles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Security FAQ',
        bodyHtml: '<h2>FAQ</h2><script>document.cookie</script><a href="javascript:void(0)">Link</a>',
      }),
    });
    expect(kbRes.status).toBe(201);
    const { article } = (await kbRes.json()) as { article: { bodyHtml: string } };
    expect(article.bodyHtml).toContain('<h2>FAQ</h2>');
    expect(article.bodyHtml).not.toContain('<script');
    expect(article.bodyHtml).not.toContain('javascript:');
  });

  it('sets security headers, enforces CSRF origin checks, rate-limits auth brute force, and manages active sessions', async () => {
    const env = loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.example.com' });
    const app = createApp({ env, authStore: new MemoryAuthStore(), authBruteForceMaxAttempts: 3 });
    const { cookie: session1Cookie } = await setupWorkspace(app);

    // 1. Security headers present
    const metaRes = await app.request('/api/v1/meta');
    expect(metaRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(metaRes.headers.get('x-frame-options')).toBe('DENY');
    expect(metaRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(metaRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    // 2. CSRF protection blocks cross-origin cookie mutation
    const csrfBlocked = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: {
        cookie: session1Cookie,
        origin: 'https://evil-attacker.example',
      },
    });
    expect(csrfBlocked.status).toBe(403);
    const csrfBody = (await csrfBlocked.json()) as { code: string };
    expect(csrfBody.code).toBe('CSRF_ORIGIN_MISMATCH');

    // 3. Second login creates second active session; list & revoke-others works
    const login2 = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'DeviceTwo/1.0', 'x-forwarded-for': '203.0.113.20' },
      body: JSON.stringify({ email: 'owner@prodco.test', password: 'StrongPassword1!' }),
    });
    expect(login2.status).toBe(200);
    const session2Cookie = extractCookie(login2);

    const sessionsRes = await app.request('/api/v1/auth/sessions', { headers: { cookie: session2Cookie } });
    expect(sessionsRes.status).toBe(200);
    const { sessions } = (await sessionsRes.json()) as { sessions: Array<{ id: string; isCurrent: boolean; userAgent: string | null }> };
    expect(sessions.length).toBe(2);
    expect(sessions.some(s => s.isCurrent && s.userAgent === 'DeviceTwo/1.0')).toBe(true);

    // Revoke other sessions from session2
    const revokeOthers = await app.request('/api/v1/auth/sessions/revoke-others', {
      method: 'POST',
      headers: { cookie: session2Cookie, origin: 'https://crm.example.com' },
    });
    expect(revokeOthers.status).toBe(200);
    expect(((await revokeOthers.json()) as { revokedCount: number }).revokedCount).toBe(1);

    // Session 1 should now be invalid, session 2 remains valid
    expect((await app.request('/api/v1/auth/me', { headers: { cookie: session1Cookie } })).status).toBe(401);
    expect((await app.request('/api/v1/auth/me', { headers: { cookie: session2Cookie } })).status).toBe(200);

    // 4. Auth brute-force lockout after 3 attempts
    for (let i = 0; i < 3; i++) {
      const badLogin = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
        body: JSON.stringify({ email: 'victim@prodco.test', password: 'WrongPassword1!' }),
      });
      expect(badLogin.status).toBe(401);
    }
    const locked = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
      body: JSON.stringify({ email: 'victim@prodco.test', password: 'WrongPassword1!' }),
    });
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).toBeTruthy();
  });

  it('dispatches real transactional emails for password reset and staff invites and hides devResetToken in production', async () => {
    const sentEmails: EmailSendRequest[] = [];
    const mockAdapter: EmailTransportAdapter = {
      provider: 'resend',
      async send(_cfg: DecryptedEmailConfig, input: EmailSendRequest) {
        sentEmails.push(input);
        return { messageId: `mock_msg_${sentEmails.length}`, provider: 'resend' };
      },
    };
    const transports = new EmailTransportRegistry({ resend: mockAdapter });
    const env = loadEnv({
      NODE_ENV: 'production',
      APP_URL: 'https://crm.prodco.test',
      SESSION_SECRET: 's'.repeat(48),
      ENCRYPTION_KEY: 'e'.repeat(48),
    });
    const app = createApp({ env, authStore: new MemoryAuthStore(), emailTransports: transports });
    const { cookie } = await setupWorkspace(app);

    // Enable Resend email provider in Settings
    const saveEmailRes = await app.request('/api/v1/notifications/email-config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie, origin: 'https://crm.prodco.test' },
      body: JSON.stringify({
        provider: 'resend',
        enabled: true,
        fromName: 'ProdCo Studio',
        fromEmail: 'noreply@prodco.test',
        apiKey: 're_test_key_123456',
      }),
    });
    expect(saveEmailRes.status).toBe(200);

    // 1. Trigger forgot-password -> sends email, omits devResetToken in production
    const forgotRes = await app.request('/api/v1/auth/forgot-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@prodco.test' }),
    });
    expect(forgotRes.status).toBe(200);
    const forgotBody = (await forgotRes.json()) as { ok: boolean; emailDispatched: boolean; devResetToken?: string };
    expect(forgotBody.emailDispatched).toBe(true);
    expect(forgotBody.devResetToken).toBeUndefined();
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0]?.to).toBe('owner@prodco.test');
    expect(sentEmails[0]?.html).toContain('https://crm.prodco.test/reset-password?token=');

    // 2. Invite staff member -> sends welcome invite email with temporary password
    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const memberRole = roles.find(r => r.key === 'member')!;

    const inviteRes = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: 'https://crm.prodco.test' },
      body: JSON.stringify({
        email: 'designer@prodco.test',
        name: 'Kemi Designer',
        title: 'Product Designer',
        roleId: memberRole.id,
      }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as { inviteEmailSent: boolean; temporaryPassword: string };
    expect(inviteBody.inviteEmailSent).toBe(true);
    expect(sentEmails.length).toBe(2);
    expect(sentEmails[1]?.to).toBe('designer@prodco.test');
    expect(sentEmails[1]?.text).toContain(inviteBody.temporaryPassword);
  });
});
