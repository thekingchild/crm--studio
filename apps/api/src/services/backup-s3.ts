import { createHmac, randomUUID } from 'node:crypto';
import { backupS3CredentialsSchema, type BackupRotation, type BackupS3Draft, type BackupS3Location, type BackupS3Status } from '@crm-studio/shared';
import { encryptSecret, decryptSecret } from '../lib/crypto.js';
import { validateWebhookUrlSyntax } from '../lib/ssrf.js';
import type { AuthStore } from './auth-store.js';
import { backupTargetId, S3StorageService, type StorageService } from './storage-service.js';

export interface BackupStorage {
  local: StorageService;
  s3?: StorageService;
  prefix?: string;
  identity?: string;
  approvedEndpoint?: string;
}
type Settings = Record<string, unknown>;
type Target = BackupS3Status['targets'][number] & { credentialsEnc: string; previousEnc?: string; previousLocation?: BackupS3Location };
type State = {
  version: string | null;
  active: string | null;
  targets: Target[];
  verifiedAt?: string;
  pending?: { id: string; proof?: string; at?: string };
};
const disconnected = 'disconnected';
function read(settings: Settings): State {
  return (settings.backupS3 as State | undefined) ?? { version: null, active: null, targets: [] };
}
export class BackupS3Error extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 502 = 400,
  ) {
    super(message);
  }
}
function stale(): never {
  throw new BackupS3Error('S3 settings or the tested draft changed. Reload the settings and test again.', 409);
}

// Portable archives never supply a connection or an outstanding approval.
// An in-place restore keeps the installation's catalog and its original destinations.
export function stripBackupS3(settings: Settings) {
  if (read(settings).active) settings.backupS3Disconnected = true;
  delete settings.backupS3;
}
export function restoreBackupS3(settings: Settings, current?: Settings) {
  const previous = current ? read(current) : undefined;
  const result = { ...settings };
  delete result.backupS3;
  delete result.backupS3Disconnected;
  if (previous?.version) {
    result.backupS3 = { ...previous, version: randomUUID(), pending: undefined };
  } else if (settings.backupS3Disconnected) {
    result.backupS3 = { version: randomUUID(), active: disconnected, targets: [] };
  }
  return result;
}

async function probe(service: StorageService, prefix: string, workspaceId: string) {
  const key = `${prefix}/backups/${workspaceId}/.probes/${randomUUID()}`;
  const bytes = Buffer.from(randomUUID());
  let removed = false;
  try {
    await service.putObject(key, bytes, 'application/octet-stream');
    const found = await service.getObject(key);
    if (!found || !bytes.equals(found)) throw new Error('Verification failed');
  } finally {
    removed = await service.deleteObject(key).catch(() => false);
  }
  if (!removed) throw new Error('Probe cleanup failed');
}

export class BackupS3 {
  constructor(
    private store: AuthStore,
    private key: string,
    private deployment?: BackupStorage,
  ) {}

  private async settings(workspaceId: string) {
    const ws = await this.store.getWorkspaceById(workspaceId);
    if (!ws) throw new Error('Workspace unavailable');
    return ws.settingsJson;
  }
  private endpoint(location: BackupS3Location) {
    if (!location.endpoint) return undefined;
    const invalid = new BackupS3Error('Use a public HTTPS endpoint without a path, credentials or query parameters.');
    let url: URL;
    try {
      url = new URL(location.endpoint);
    } catch {
      throw invalid;
    }
    if (url.origin === 'null' || (location.endpoint !== url.origin && location.endpoint !== url.origin + '/')) throw invalid;
    if (url.origin === this.deployment?.approvedEndpoint && location.forcePathStyle) return url.origin;
    if (url.port || validateWebhookUrlSyntax(url.origin, { requireHttps: true })) throw invalid;
    return url.origin;
  }
  private assertIdle(settings: Settings) {
    const lease = (settings.backup as { leaseUntil?: string } | undefined)?.leaseUntil;
    if (lease && Date.parse(lease) > Date.now()) throw new BackupS3Error('Wait for the running backup to finish and try again.', 409);
  }
  private open(target: Target) {
    const endpoint = this.endpoint(target.location);
    const credentials = backupS3CredentialsSchema.parse(JSON.parse(decryptSecret(target.credentialsEnc, this.key)));
    return {
      service: new S3StorageService({
        ...target.location,
        endpoint,
        ...credentials,
        maxReadBytes: 100 * 1024 * 1024,
        operationTimeoutMs: 90000,
        publicOnly: !(endpoint && endpoint === this.deployment?.approvedEndpoint && target.location.forcePathStyle),
      }),
      prefix: target.location.prefix,
    };
  }
  private deployed() {
    if (!this.deployment?.s3) throw new BackupS3Error('The deployment has no S3 backup destination.');
    return { service: this.deployment.s3, prefix: this.deployment.prefix ?? 'crm-studio' };
  }
  available(settings: Settings) {
    const state = read(settings);
    if (!state.active) return Boolean(this.deployment?.s3);
    const target = state.targets.find(t => t.id === state.active);
    if (!target) return false;
    try {
      this.endpoint(target.location);
      backupS3CredentialsSchema.parse(JSON.parse(decryptSecret(target.credentialsEnc, this.key)));
      return true;
    } catch {
      return false;
    }
  }
  async status(workspaceId: string): Promise<BackupS3Status> {
    const settings = await this.settings(workspaceId);
    const state = read(settings);
    return {
      mode: state.active === disconnected ? 'disconnected' : state.active ? 'workspace' : 'deployment',
      version: state.version,
      activeId: state.active === disconnected ? null : state.active,
      deploymentAvailable: Boolean(this.deployment?.s3),
      verifiedAt: state.verifiedAt ?? null,
      targets: state.targets.map(({ id, location, verifiedAt, rotation }) => ({ id, location, verifiedAt, rotation })),
    };
  }
  identity(settings: Settings) {
    const active = read(settings).active;
    return active ? 'ws-' + active : (this.deployment?.identity ?? 'configured');
  }
  resolve(settings: Settings, id: string) {
    // A matching workspace connection can reconnect legacy deployment objects
    // after migrating credentials. Explicit deployment selection takes precedence.
    const state = read(settings);
    const target = state.targets.find(t => t.id === id.replace(/^ws-/, ''));
    if (!id.startsWith('ws-') && id === (this.deployment?.identity ?? 'configured') && this.deployment?.s3 && state.active !== id) return this.deployed();
    if (!target) throw new Error('Connect the original S3 backup destination to access this archive');
    return this.open(target);
  }
  async testActive(workspaceId: string) {
    const settings = await this.settings(workspaceId);
    const { service, prefix } = this.resolve(settings, this.identity(settings));
    await probe(service, prefix, workspaceId);
  }
  private prepare(state: State, draft: BackupS3Draft): Target | null {
    if (draft.version !== state.version) stale();
    if (draft.mode === 'deployment') {
      this.deployed();
      return null;
    }
    const endpoint = this.endpoint(draft.location);
    const location = { ...draft.location, endpoint: endpoint ?? '' };
    const id = backupTargetId(endpoint, location.bucket, location.prefix);
    const previous = state.targets.find(t => t.id === draft.reuseId);
    // Never forward a stored pair to a different provider.
    if (!draft.credentials && (!previous || previous.location.endpoint !== location.endpoint))
      throw new BackupS3Error('Enter both access keys for a new provider.');
    const credentialsEnc = draft.credentials ? encryptSecret(JSON.stringify(draft.credentials), this.key) : previous!.credentialsEnc;
    const existing = state.targets.find(t => t.id === id);
    if (!existing) return { id, location, credentialsEnc, verifiedAt: '' };
    if (existing.credentialsEnc === credentialsEnc || decryptSecret(existing.credentialsEnc, this.key) === decryptSecret(credentialsEnc, this.key)) {
      return { ...existing, location };
    }
    if (existing.previousEnc) throw new BackupS3Error('Finish the previous rotation for this destination before replacing its keys again.', 409);
    return { id, location, credentialsEnc, verifiedAt: '', previousEnc: existing.credentialsEnc, previousLocation: existing.location, rotation: 'cutover' };
  }
  private proof(workspaceId: string, userId: string, id: string, draft: BackupS3Draft) {
    return createHmac('sha256', this.key)
      .update(JSON.stringify(['backup-s3-v1', workspaceId, userId, id, draft, draft.mode === 'deployment' ? this.deployment?.identity : null]))
      .digest('hex');
  }
  async test(workspaceId: string, userId: string, draft: BackupS3Draft) {
    const id = randomUUID();
    // Invalidate older tests before doing network I/O, including on a failed retry.
    const ws = await this.store.updateWorkspaceSettings(workspaceId, current => {
      const state = read(current);
      if (state.version !== draft.version) stale();
      return { ...current, backupS3: { ...state, pending: { id } } };
    });
    if (!ws) stale();
    const target = this.prepare(read(ws.settingsJson), draft);
    try {
      const { service, prefix } = target ? this.open(target) : this.deployed();
      await probe(service, prefix, workspaceId);
    } catch {
      throw new BackupS3Error('S3 test failed. Check the endpoint, region, keys and permission to write, read and delete within the prefix.', 502);
    }
    const at = new Date().toISOString();
    const proof = this.proof(workspaceId, userId, id, draft);
    await this.store.updateWorkspaceSettings(workspaceId, current => {
      const state = read(current);
      if (state.pending?.id !== id || state.version !== draft.version) stale();
      return { ...current, backupS3: { ...state, pending: { id, proof, at } } };
    });
    return { testId: id, verifiedAt: at };
  }
  async activate(workspaceId: string, userId: string, draft: BackupS3Draft, testId: string) {
    const ws = await this.store.updateWorkspaceSettings(workspaceId, current => {
      const state = read(current);
      this.assertIdle(current);
      const pending = state.pending;
      if (
        !pending?.at ||
        pending.id !== testId ||
        Date.now() - Date.parse(pending.at) > 600000 ||
        pending.proof !== this.proof(workspaceId, userId, testId, draft)
      )
        stale();
      const target = this.prepare(state, draft);
      const targets = state.targets.filter(t => t.id !== target?.id);
      if (target) targets.unshift({ ...target, verifiedAt: pending.at });
      const backupS3: State = { version: randomUUID(), active: target?.id ?? null, targets, verifiedAt: pending.at };
      return { ...current, backupS3, backup: { ...(current.backup as Settings), destination: 's3' } };
    });
    if (!ws) stale();
    return this.status(workspaceId);
  }

  async rotate(workspaceId: string, input: BackupRotation) {
    const select = (settings: Settings) => {
      const state = read(settings);
      this.assertIdle(settings);
      const target = state.targets.find(t => t.id === input.targetId);
      if (!target?.previousEnc || !target.previousLocation || input.version !== state.version) stale();
      return { state, target, previousEnc: target.previousEnc, previousLocation: target.previousLocation };
    };
    const before = select(await this.settings(workspaceId));
    // Test the pair that would remain in service, even when removing a fallback.
    const candidate = input.action === 'rollback' ? { ...before.target, credentialsEnc: before.previousEnc, location: before.previousLocation } : before.target;
    try {
      const { service, prefix } = this.open(candidate);
      await probe(service, prefix, workspaceId);
    } catch {
      throw new BackupS3Error('The connection test failed. The current keys and rollback option are unchanged.', 502);
    }
    const verifiedAt = new Date().toISOString();
    const ws = await this.store.updateWorkspaceSettings(workspaceId, current => {
      const { state, target, previousEnc, previousLocation } = select(current);
      const updated: Target =
        input.action === 'rollback'
          ? {
              ...target,
              credentialsEnc: previousEnc,
              location: previousLocation,
              previousEnc: target.credentialsEnc,
              previousLocation: target.location,
              rotation: target.rotation === 'rolled_back' ? 'cutover' : 'rolled_back',
              verifiedAt,
            }
          : { id: target.id, credentialsEnc: target.credentialsEnc, location: target.location, rotation: 'retired', verifiedAt };
      const backupS3: State = {
        ...state,
        version: randomUUID(),
        pending: undefined,
        targets: state.targets.map(t => (t.id === target.id ? updated : t)),
        verifiedAt: state.active === target.id ? verifiedAt : state.verifiedAt,
      };
      return { ...current, backupS3 };
    });
    if (!ws) stale();
    return this.status(workspaceId);
  }
}
