import {
  and,
  eq,
  apiKeys,
  campaignSenderProfiles,
  emailPipingConfigs,
  emailProviderConfigs,
  paymentGatewayConfigs,
  ticketDepartments,
  webhookEndpoints,
  whatsappConfigs,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import { rotationKinds, type RotationKind } from '@crm-studio/shared';
import type { AuthStore } from './auth-store.js';
import type { NotificationStore } from './notification-store.js';
import type { CampaignStore } from './campaign-store.js';
import type { PaymentRepository } from './payment-repo.js';
import { MemoryPlatformStore, type PlatformStore } from './platform-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';

const tables = {
  email: emailProviderConfigs,
  sender: campaignSenderProfiles,
  gateway: paymentGatewayConfigs,
  whatsapp: whatsappConfigs,
  department: ticketDepartments,
  piping: emailPipingConfigs,
  webhook: webhookEndpoints,
  api_key: apiKeys,
};
type Settings = Record<string, unknown>;
export type Connection = { kind: RotationKind; id: string; row: Record<string, unknown> };
export type RotationRecord = {
  revision: string;
  fingerprint: string;
  state: 'tested' | 'cutover' | 'rolled_back' | 'retired';
  test?: { at: number; proof: string };
  fallbackEnc?: string;
};
type Snapshot = { connection: Connection; record?: RotationRecord };
type Update = (snapshot: Snapshot) => { patch?: Record<string, string>; record?: RotationRecord };
type Stores = {
  notificationStore: NotificationStore;
  campaignStore: CampaignStore;
  paymentRepo: PaymentRepository;
  platformStore: PlatformStore;
  helpdeskStore: HelpdeskStore;
};

function securityRows(ws: string, settings: Settings): Connection[] {
  const security = settings.security as Settings | undefined;
  return (['googleAuth', 'turnstile'] as const).flatMap(kind => (security?.[kind] ? [{ kind, id: ws, row: security[kind] as Settings }] : []));
}
function snapshot(settings: Settings, connection: Connection): Snapshot {
  const records = settings.credentialRotations as Record<string, RotationRecord> | undefined;
  return { connection, record: records?.[connection.kind + ':' + connection.id] };
}
function save(settings: Settings, c: Connection, { record, patch }: ReturnType<Update>) {
  const records = { ...(settings.credentialRotations as Record<string, RotationRecord> | undefined) };
  const target = c.kind + ':' + c.id;
  if (record) records[target] = record;
  else delete records[target];
  const result: Settings = { ...settings, credentialRotations: records };
  if (patch && (c.kind === 'googleAuth' || c.kind === 'turnstile')) {
    result.security = { ...(settings.security as Settings), [c.kind]: { ...c.row, ...patch } };
  }
  return result;
}

// Read the real provider rows. Only the encrypted fallback and the test proof belong to workspace settings.
export class CredentialStore {
  constructor(
    private auth: AuthStore,
    private stores: Stores,
    private db?: DbClient,
  ) {}
  private memoryRows(ws: string, settings: Settings) {
    const rows = securityRows(ws, settings);
    for (const store of Object.values(this.stores)) {
      if (!('rotationRows' in store) || typeof store.rotationRows !== 'function') continue;
      const groups: Partial<Record<RotationKind, { id: string }[]>> = store.rotationRows(ws);
      for (const kind of rotationKinds) {
        for (const row of groups[kind] ?? []) rows.push({ kind, id: row.id, row });
      }
    }
    return rows;
  }
  async keyInUse(hash: string) {
    if (!this.db) return this.stores.platformStore instanceof MemoryPlatformStore && this.stores.platformStore.hasKeyHash(hash);
    return (await this.db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.keyHash, hash)).limit(1)).length > 0;
  }
  async list(ws: string) {
    const settings = (await this.auth.getWorkspaceById(ws))?.settingsJson ?? {};
    if (!this.db) return this.memoryRows(ws, settings).map(c => snapshot(settings, c));
    const rows = securityRows(ws, settings);
    for (const kind of Object.keys(tables) as (keyof typeof tables)[]) {
      const table = tables[kind];
      const group = await this.db.select().from(table).where(eq(table.workspaceId, ws));
      for (const row of group) rows.push({ kind, id: row.id, row });
    }
    return rows.map(c => snapshot(settings, c));
  }
  // Network probes have already finished. Re-read under the workspace and provider locks
  // before consuming an approval or changing a credential.
  async update(ws: string, target: string, apply: Update) {
    if (!this.db) {
      let found = false;
      await this.auth.updateWorkspaceSettings(ws, settings => {
        const c = this.memoryRows(ws, settings).find(r => r.kind + ':' + r.id === target);
        if (!c) return settings;
        found = true;
        const delta = apply(snapshot(settings, c));
        if (delta.patch?.keyHash && this.stores.platformStore instanceof MemoryPlatformStore && this.stores.platformStore.hasKeyHash(delta.patch.keyHash))
          throw new Error('Key unavailable');
        const next = save(settings, c, delta);
        if (delta.patch && c.kind in tables) Object.assign(c.row, delta.patch, { updatedAt: new Date().toISOString() });
        return next;
      });
      return found;
    }
    return this.db.transaction(async tx => {
      const [workspace] = await tx.select({ settings: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, ws)).for('update');
      if (!workspace) return false;
      const settings = workspace.settings ?? {};
      const kind = rotationKinds.find(k => target.startsWith(k + ':'));
      if (!kind) return false;
      let next: Settings;
      if (kind === 'googleAuth' || kind === 'turnstile') {
        const c = securityRows(ws, settings).find(r => r.kind + ':' + r.id === target);
        if (!c) return false;
        next = save(settings, c, apply(snapshot(settings, c)));
      } else {
        const table = tables[kind];
        const where = and(eq(table.id, target.slice(kind.length + 1)), eq(table.workspaceId, ws));
        const [row] = await tx.select().from(table).where(where).for('update');
        if (!row) return false;
        const c = { kind, id: row.id, row };
        const delta = apply(snapshot(settings, c));
        if (delta.patch)
          await tx
            .update(table)
            .set({ ...delta.patch, updatedAt: new Date() })
            .where(where);
        next = save(settings, c, delta);
      }
      await tx.update(workspaces).set({ settingsJson: next, updatedAt: new Date() }).where(eq(workspaces.id, ws));
      return true;
    });
  }
}
