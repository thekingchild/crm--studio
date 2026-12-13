import { createECDH, createPrivateKey, sign } from 'node:crypto';
import { hasPermission, readRecordPolicy } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret } from '../lib/crypto.js';
import { requestPublicUrl } from '../lib/ssrf.js';
import type { AuthStore } from './auth-store.js';
import type { PmStore } from './pm-store.js';
import { enrollment, readSignIn } from './sign-in.js';

export const noPush = { pushEndpointEnc: null, pushEndpointHash: null };

// Restrict capability URLs to browser push providers, even before DNS pinning.
export function supportedEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.search || url.href !== endpoint) return false;
  if (url.hostname === 'fcm.googleapis.com') return /^\/((fcm|wp)\/send)\/[\w:-]+$/.test(url.pathname);
  if (url.hostname === 'updates.push.services.mozilla.com') return /^\/wpush\/v[12]\/[\w-]+$/.test(url.pathname);
  return url.hostname === 'web.push.apple.com' && /^\/[\w-]+$/.test(url.pathname);
}

// RFC 8292. Send an empty signal. No message, record identifier or link leaves the workspace.
function sender(env: Env, request: typeof requestPublicUrl) {
  if (!env.VAPID_PRIVATE_KEY) return null;
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(env.VAPID_PRIVATE_KEY, 'base64url'));
  const bytes = ecdh.getPublicKey();
  const publicKey = bytes.toString('base64url');
  const key = createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', d: env.VAPID_PRIVATE_KEY, x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') },
  });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    publicKey,
    async send(endpoint: string) {
      if (!supportedEndpoint(endpoint)) return;
      const claims = { aud: new URL(endpoint).origin, sub: new URL(env.APP_URL).origin, exp: Math.floor(Date.now() / 1000) + 3600 };
      const token = encode({ typ: 'JWT', alg: 'ES256' }) + '.' + encode(claims);
      const signature = sign('sha256', Buffer.from(token), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      const response = await request(endpoint, {
        method: 'POST',
        requireHttps: true,
        maxBytes: 1024,
        truncate: true,
        headers: { Authorization: 'vapid t=' + token + '.' + signature + ', k=' + publicKey, TTL: '60', 'Content-Length': '0' },
      });
      return response.status;
    },
  };
}

export function taskPush(env: Env, store: AuthStore, pm: PmStore, request = requestPublicUrl) {
  const provider = sender(env, request);
  return {
    publicKey: provider?.publicKey ?? null,
    async assigned(workspaceId: string, projectId: string, userId: string) {
      if (!provider) return;
      const user = await store.getUserById(userId);
      if (!user || user.workspaceId !== workspaceId || user.status !== 'active') return;
      const devices = (await store.listUserSessions(userId)).filter(s => s.pushEndpointEnc && s.expiresAt > new Date());
      if (!devices.length) return;
      const [role, ws] = await Promise.all([store.getRoleById(user.roleId), store.getWorkspaceById(workspaceId)]);
      if (!role || role.workspaceId !== workspaceId || !ws || enrollment(readSignIn(ws.settingsJson), role.id, user.totpEnabled)?.enrollmentRequired) return;
      if (role.key !== 'owner' && (!hasPermission(role.permissions, 'tasks:read') || readRecordPolicy(ws.settingsJson).rules[role.id])) return;
      if (!(await pm.canSeeProject(workspaceId, projectId, userId))) return;
      await Promise.allSettled(
        devices.map(async device => {
          const endpoint = decryptSecret(device.pushEndpointEnc!, env.ENCRYPTION_KEY);
          const status = await provider.send(endpoint);
          // A late provider response must never disable a newer subscription.
          if (status === 404 || status === 410) await store.setSessionPush(device, noPush);
        }),
      );
    },
  };
}
export type TaskPush = ReturnType<typeof taskPush>;
