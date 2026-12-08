import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { decryptSecret, encryptSecret, generateTotpCode } from './lib/crypto.js';
import { MemoryAuthStore } from './services/auth-store.js';

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

describe('CRM Studio Auth, Setup Wizard, 2FA & RBAC', () => {
  it('encrypts and decrypts tenant secrets with AES-256-GCM', () => {
    const key = 'test-master-encryption-key-32bytes';
    const secret = 'sk_live_paystack_secret_12345';
    const enc = encryptSecret(secret, key);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc, key)).toBe(secret);
  });

  it('completes first-run setup, enforces RBAC for members, supports 2FA TOTP, and handles password reset', async () => {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-encryption-key' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });

    // 1. Initially needs setup
    const statusRes = await app.request('/api/v1/auth/status');
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ needsSetup: true, workspace: null });

    // 2. Unauthenticated /me fails with 401
    const unauthMe = await app.request('/api/v1/auth/me');
    expect(unauthMe.status).toBe(401);

    // 3. First-run setup creates workspace + owner + session cookie
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Acme Agency',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Ada Lovelace',
        adminEmail: 'ada@acme.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const ownerCookie = extractCookieHeader(setupRes);
    expect(ownerCookie).toContain('crm_studio_session=');
    const setupBody = (await setupRes.json()) as { user: { role: { key: string } }; workspace: { name: string } };
    expect(setupBody.user.role.key).toBe('owner');
    expect(setupBody.workspace.name).toBe('Acme Agency');

    // Second setup attempt must be rejected (409)
    const repeatSetup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Second',
        adminName: 'Bob',
        adminEmail: 'bob@acme.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(repeatSetup.status).toBe(409);

    // 4. Owner lists roles and invites a regular member
    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    expect(rolesRes.status).toBe(200);
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const memberRole = roles.find(r => r.key === 'member');
    expect(memberRole).toBeDefined();

    const inviteRes = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        email: 'dev@acme.test',
        name: 'John Dev',
        title: 'Engineer',
        roleId: memberRole!.id,
      }),
    });
    expect(inviteRes.status).toBe(201);
    const { temporaryPassword } = (await inviteRes.json()) as { temporaryPassword: string };

    // 5. Invited member signs in and RBAC blocks members:manage actions
    const memberLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.test', password: temporaryPassword }),
    });
    expect(memberLogin.status).toBe(200);
    const memberCookie = extractCookieHeader(memberLogin);

    const memberForbidden = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: memberCookie },
      body: JSON.stringify({
        email: 'unauth@acme.test',
        name: 'Blocked User',
        roleId: memberRole!.id,
      }),
    });
    expect(memberForbidden.status).toBe(403);

    // 6. Owner enrolls in TOTP 2FA and verifies login requires code
    const totpSetupRes = await app.request('/api/v1/auth/2fa/setup', {
      method: 'POST',
      headers: { cookie: ownerCookie },
    });
    expect(totpSetupRes.status).toBe(200);
    const { secret } = (await totpSetupRes.json()) as { secret: string };
    const validCode = generateTotpCode(secret);

    const totpConfirmRes = await app.request('/api/v1/auth/2fa/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ code: validCode }),
    });
    expect(totpConfirmRes.status).toBe(200);

    const loginMissingTotp = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@acme.test', password: 'StrongPassword1!' }),
    });
    expect(loginMissingTotp.status).toBe(401);
    expect(((await loginMissingTotp.json()) as { code: string }).code).toBe('TOTP_REQUIRED');

    const loginWithTotp = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@acme.test', password: 'StrongPassword1!', totpCode: generateTotpCode(secret) }),
    });
    expect(loginWithTotp.status).toBe(200);

    // 7. Password reset invalidates old sessions and allows login with new password
    const forgotRes = await app.request('/api/v1/auth/forgot-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.test' }),
    });
    expect(forgotRes.status).toBe(200);
    const { devResetToken } = (await forgotRes.json()) as { devResetToken: string };
    expect(devResetToken).toBeTruthy();

    const resetRes = await app.request('/api/v1/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: devResetToken, password: 'BrandNewPassword9!' }),
    });
    expect(resetRes.status).toBe(200);

    // Old member session cookie must now be rejected
    const oldMe = await app.request('/api/v1/auth/me', { headers: { cookie: memberCookie } });
    expect(oldMe.status).toBe(401);

    // New password succeeds
    const newLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.test', password: 'BrandNewPassword9!' }),
    });
    expect(newLogin.status).toBe(200);
  });
});
