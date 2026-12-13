import type { DbClient } from '@crm-studio/db';
import { PERMISSION_CATALOG, normalizeUserPreferences, type AuditChange } from '@crm-studio/shared';
import { z } from 'zod';
import { sha256Hex } from '../lib/crypto.js';
import { writeStructuredLog } from '../lib/logger.js';
import { DrizzleAuthStore, type AuthStore } from './auth-store.js';
import { DrizzlePmStore, type PmStore } from './pm-store.js';

// Use fixed messages only. Never copy a request, provider response, address or account name into the inbox.
const messages = {
  rotation: ['Credential check failed', 'Review the rejected connection in the security audit. Verify provider access before retrying.'],
  policy: ['Security policy changed', 'Review recent policy changes in the security audit.'],
  grant: ['Privileged access granted', 'Review recent role, membership and API key grants in the security audit.'],
  sign_in: ['Repeated staff sign-in failures', 'Five failed sign-in attempts occurred within ten minutes. Review staff access and sign-in policies.'],
};
type Kind = keyof typeof messages;
const windowMs = 10 * 60_000;
const history = z.object({
  failures: z.array(z.number()).max(5),
  sent: z.array(z.object({ at: z.number(), key: z.string().length(64) })).max(256),
});
const elevated: ReadonlySet<string> = new Set(PERMISSION_CATALOG.filter(p => p.risk === 'elevated').map(p => p.key));

export class OwnerAlerts {
  constructor(
    private auth: AuthStore,
    private pm: PmStore,
    private db?: DbClient,
  ) {}

  async failedSignIn(email: string) {
    try {
      const user = await this.auth.getUserByEmail(email);
      if (user) await this.record(user.workspaceId, 'sign_in', 'staff');
    } catch {
      this.failed();
    }
  }

  async afterChange(ws: string, change: AuditChange) {
    try {
      const { resource, before, after } = change;
      if ((resource === 's3' || resource === 'credential_rotation') && after?.status === 'rejected')
        return await this.record(ws, 'rotation', [resource, after.credentialKind, change.resourceId]);
      if (
        resource === 'sign_in_policy' ||
        resource === 'security' ||
        resource === 'factor_recovery' ||
        (resource === 'record_access' && change.resourceId === ws)
      ) {
        return await this.record(ws, 'policy', [resource, change.resourceId, after]);
      }
      if (change.action !== 'privilege' || !['role', 'api_key', 'member'].includes(resource)) return;
      const permissions = async (id?: string) => {
        const role = id ? await this.auth.getRoleById(id) : undefined;
        return role?.workspaceId === ws ? role.permissions : [];
      };
      const old = before?.permissions ?? (await permissions(before?.roleId));
      const next = after?.permissions ?? (await permissions(after?.roleId));
      const added = next.filter(p => elevated.has(p) && !old.includes(p)).sort();
      if (added.length) await this.record(ws, 'grant', [resource, change.resourceId, added]);
    } catch {
      this.failed();
    }
  }

  private failed() {
    writeStructuredLog('error', 'security_alert_unavailable', {});
  }

  private async record(ws: string, kind: Kind, scope: unknown) {
    const key = sha256Hex(JSON.stringify([kind, scope]));
    const persist = async (auth: AuthStore, pm: PmStore) => {
      let notify = false;
      await auth.updateWorkspaceSettings(ws, settings => {
        const now = Date.now();
        const stored = history.safeParse(settings.ownerAlertWindow);
        const recent = stored.success ? stored.data : { failures: [], sent: [] };
        let failures = recent.failures.filter(at => at <= now && now - at < windowMs);
        const sent = recent.sent.filter(entry => entry.at <= now && now - entry.at < windowMs);
        if (sent.some(entry => entry.key === key)) return settings;
        if (kind === 'sign_in') failures.push(now);
        if (kind !== 'sign_in' || failures.length >= 5) {
          notify = true;
          if (kind === 'sign_in') failures = [];
          sent.push({ at: now, key });
        }
        return { ...settings, ownerAlertWindow: { failures, sent: sent.slice(-256) } };
      });
      if (!notify) return;
      const owners = new Set((await auth.listRoles(ws)).filter(r => r.key === 'owner').map(r => r.id));
      for (const user of await auth.listUsers(ws)) {
        if (user.status !== 'active' || !owners.has(user.roleId) || !normalizeUserPreferences(user.prefsJson).notifications.securityAlerts) continue;
        await pm.createNotification({ workspaceId: ws, recipientId: user.id, kind: 'security.' + kind, title: messages[kind][0]!, body: messages[kind][1]! });
      }
    };
    // The workspace lock serializes competing API instances. The reservation and inbox writes commit together.
    if (this.db) await this.db.transaction(tx => persist(new DrizzleAuthStore(tx), new DrizzlePmStore(tx)));
    else await persist(this.auth, this.pm);
  }
}
