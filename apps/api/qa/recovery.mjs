// Standalone disposable drill. Never use runtime DATABASE_URL, secrets, queues or email transports.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { accountingJournals, createDb, customers, files, invoices, runMigrations } from '@crm-studio/db';
import { loadEnv } from '../dist/config/env.js';
import { decryptSecret } from '../dist/lib/crypto.js';
import { AccountingService } from '../dist/services/accounting-service.js';
import { DrizzleAccountingStore } from '../dist/services/accounting-store.js';
import { DrizzlePmStore } from '../dist/services/pm-store.js';
import { DrizzleCrmStore } from '../dist/services/crm-store.js';
import { DrizzleSalesStore, activityChanges } from '../dist/services/sales-store.js';
import { AuthService } from '../dist/services/auth-service.js';
import { DrizzleAuthStore } from '../dist/services/auth-store.js';
import { BackupService } from '../dist/services/backup-service.js';
import { LocalStorageService, createBackupStorage } from '../dist/services/storage-service.js';

const start = Date.now();
const temp = await mkdtemp(join(tmpdir(), 'crm-recovery-'));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const dbPassword = randomUUID();
const key = randomUUID();
const migrationPassphrase = randomUUID();
const owner = {
  adminEmail: 'owner@example.test',
  password: randomUUID() + 'Ab1!',
  adminName: 'Recovery Owner',
  workspaceName: 'Recovery Test',
  defaultCurrency: 'NGN',
  timezone: 'UTC',
};
const attachment = Buffer.from('Recovery test upload');
const clients = [];
let container;
const objects = new Map();
// Loopback S3 protocol fixture. Require signed SDK requests and confine writes to the synthetic bucket.
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') || !url.pathname.startsWith('/drill/crm-studio/backups/')) return res.writeHead(403).end();
  if (req.method === 'PUT') {
    const chunks = [];
    for await (const block of req) chunks.push(block);
    objects.set(url.pathname, Buffer.concat(chunks));
    return res.writeHead(200).end();
  }
  if (req.method === 'DELETE') {
    objects.delete(url.pathname);
    return res.writeHead(204).end();
  }
  const bytes = objects.get(url.pathname);
  if (!bytes) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = loadEnv({
    NODE_ENV: 'test',
    BACKUP_S3_BUCKET: 'drill',
    BACKUP_S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port,
    BACKUP_S3_ALLOW_HTTP: 'true',
    BACKUP_S3_ACCESS_KEY_ID: randomUUID(),
    BACKUP_S3_SECRET_ACCESS_KEY: randomUUID(),
  });
  container = docker('run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=' + dbPassword, '-p', '127.0.0.1::5432', 'postgres:16-alpine');
  const pg = (...args) => docker('exec', container, ...args);
  const port = docker('port', container, '5432/tcp').split(':').pop();
  for (let i = 0; i < 60; i++) {
    try {
      pg('pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch (error) {
      if (i === 59) throw error;
      await sleep(500);
    }
  }
  const url = name => 'postgres://postgres:' + dbPassword + '@127.0.0.1:' + port + '/' + name;
  for (const name of ['source', 'portable', 'dump']) pg('createdb', '-U', 'postgres', name);
  const legacy = join(temp, 'legacy.tar');
  execFileSync('git', ['archive', '--output=' + legacy, 'v1.5.0', 'packages/db/drizzle']);
  execFileSync('tar', ['-xf', legacy, '-C', temp]);
  await runMigrations(url('source'), join(temp, 'packages/db/drizzle'));
  function services(name, secret) {
    const { db, queryClient } = createDb(url(name));
    clients.push(queryClient);
    const store = new DrizzleAuthStore(db);
    const auth = new AuthService(store, secret);
    const storage = new LocalStorageService(join(temp, name));
    const backup = new BackupService(db, store, auth, storage, secret, undefined, createBackupStorage(env, storage));
    return { db, auth, store, storage, secret, backup };
  }
  const source = services('source', key);
  const { session } = await source.auth.completeInitialSetup(owner);
  const workspaceId = session.workspace.id;
  await runMigrations(url('source'));
  await runMigrations(url('source'));
  await runMigrations(url('portable'));
  const migrationCount = name => pg('psql', '-U', 'postgres', '-d', name, '-Atc', 'SELECT count(*) FROM drizzle.__drizzle_migrations');
  assert.equal(migrationCount('source'), migrationCount('portable'));

  assert.equal((await source.store.getWorkspaceById(workspaceId)).name, owner.workspaceName);
  const { db, backup, storage } = source;
  const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'Sample Customer' }).returning();
  const crm = new DrizzleCrmStore(db, new DrizzlePmStore(db), key);
  const sales = new DrizzleSalesStore(db);
  const boot = await crm.getPipelineBootstrap(workspaceId);
  const pipelineId = await crm.salesTransaction(workspaceId, tx => tx.createPipeline(workspaceId, 'Renewals'));
  const lead = await crm.createLead(workspaceId, session.user.id, {
    name: 'Prospect',
    stageId: boot.stages[0].id,
    company: 'Drill',
    email: '',
    phone: '',
    whatsappPhone: '',
    notes: '',
    currency: 'NGN',
    valueMinor: 0,
    customFields: {},
  });
  const activityId = await sales.create(
    workspaceId,
    session.user.id,
    { leadId: lead.id, customerId: null },
    activityChanges(
      {
        kind: 'call',
        title: 'Sales call',
        status: 'open',
        ownerId: session.user.id,
        dueAt: new Date().toISOString(),
        timezone: 'Africa/Lagos',
        outcome: '',
        reminderMinutes: 0,
      },
      session.user.id,
    ),
  );
  const [first, second] = await Promise.all([1, 2].map(() => crm.convertLead(workspaceId, lead.id, session.user.id, { createProject: false })));
  assert.equal(first.customer.id, second.customer.id);
  await crm.saveSalesEntry(workspaceId, 'target:drill', {
    kind: 'target',
    target: { ownerId: session.user.id, period: 'month', start: '2026-01-01', amountMinor: 50000, currency: 'NGN' },
  });
  const reviewId = await sales.create(
    workspaceId,
    session.user.id,
    { leadId: null, customerId: customer.id },
    activityChanges(
      {
        kind: 'note',
        title: 'Merge review',
        status: 'completed',
        ownerId: session.user.id,
        dueAt: new Date().toISOString(),
        timezone: 'UTC',
        outcome: 'Reviewed',
        reminderMinutes: null,
      },
      session.user.id,
    ),
  );
  await assert.rejects(
    crm.salesTransaction(workspaceId, async tx => {
      await tx.lockCustomers(workspaceId, [first.customer.id, customer.id]);
      await tx.updateCustomer(workspaceId, first.customer.id, { companyName: 'Interrupted change' });
      await tx.moveCustomerActivities(workspaceId, customer.id, first.customer.id);
      await tx.saveSalesEntry(workspaceId, 'merge:' + customer.id, {
        kind: 'merge',
        duplicateId: customer.id,
        survivorId: first.customer.id,
        fields: [],
        counts: { activities: 1 },
        actorId: session.user.id,
        at: new Date().toISOString(),
        aliases: [customer.companyName],
      });

      await tx.updateCustomer(workspaceId, customer.id, { status: 'inactive' });
      throw Error('Interrupted merge');
    }),
    /Interrupted merge/,
  );
  assert.equal((await crm.getCustomerById(workspaceId, customer.id)).status, 'active');
  assert.equal((await crm.getCustomerById(workspaceId, first.customer.id)).companyName, first.customer.companyName);
  assert.equal((await sales.list(workspaceId, { id: reviewId }))[0].customerId, customer.id);
  assert.equal(await crm.salesEntry(workspaceId, 'merge:' + customer.id), undefined);
  await db.insert(invoices).values({
    workspaceId,
    customerId: customer.id,
    invoiceNumber: 'QA-1',
    publicToken: randomUUID(),
    status: 'sent',
    currency: 'NGN',
    issueDate: '2026-01-01',
    dueDate: '2026-02-01',
    totalMinor: 25000,
    balanceDueMinor: 25000,
  });
  const accounting = new AccountingService(new DrizzleAccountingStore(db));
  assert.equal((await accounting.processEvents({ id: workspaceId, defaultCurrency: 'NGN' })).posted, 1);
  const settings = {
    enabled: false,
    destination: 'local',
    frequency: 'daily',
    hourUtc: 2,
    dayOfWeek: 0,
    dayOfMonth: 1,
    includeFiles: true,
    includeSecrets: true,
    retentionCount: 5,
    retentionDays: 30,
    migrationPassphrase,
  };
  await backup.updateSettings(workspaceId, settings);
  const storageKey = 'workspaces/' + workspaceId + '/files/example';
  await db.insert(files).values({ workspaceId, name: 'example.txt', storageKey });
  await assert.rejects(backup.createBackup(workspaceId, { trigger: 'manual' }), /Attachment missing/);
  const { lastRunAt } = await backup.getSettings(workspaceId);
  await storage.putObject(storageKey, attachment);
  const local = await backup.createBackup(workspaceId, { trigger: 'manual', retryLastRunAt: lastRunAt });
  const legacyArchive = JSON.parse(gunzipSync((await backup.getRunArchive(workspaceId, local.id)).bytes));
  delete legacyArchive.manifest.checksumVersion;
  legacyArchive.manifest.checksumSha256 = digest(JSON.stringify({ tables: legacyArchive.tables, files: legacyArchive.files }));
  assert.ok(backup.validateArchive(Buffer.from(JSON.stringify(legacyArchive)), migrationPassphrase).valid);
  await backup.testS3(workspaceId);
  await backup.updateSettings(workspaceId, { ...settings, destination: 's3' });
  const remote = await backup.createBackup(workspaceId, { trigger: 'manual' });
  const { bytes } = await backup.getRunArchive(workspaceId, remote.id);
  assert.equal(objects.size, 1);
  const portable = services('portable', randomUUID());
  await portable.backup.restoreArchive(bytes, { migrationPassphrase });
  const corrupt = JSON.parse(gunzipSync(bytes));
  corrupt.tables.workspaces[0].name = 'Invalid replacement';
  await assert.rejects(
    portable.backup.restoreArchive(Buffer.from(JSON.stringify(corrupt)), { targetWorkspaceId: workspaceId, migrationPassphrase }),
    /checksum/,
  );

  async function verify({ db, store, auth, secret, storage }) {
    const restored = await store.getWorkspaceById(workspaceId);
    assert.equal(restored.name, owner.workspaceName);
    assert.equal(decryptSecret(restored.settingsJson.backup.migrationPassphraseEnc, secret), migrationPassphrase);
    const login = await auth.login({ email: owner.adminEmail, password: owner.password });
    assert.equal(login.session.user.id, session.user.id);
    assert.equal(login.session.user.role.key, 'owner');
    const [file] = await db.select().from(files);
    assert.equal(digest(await storage.getObject(file.storageKey)), digest(attachment));
    const restoredCrm = new DrizzleCrmStore(db, new DrizzlePmStore(db), secret);
    const restoredSales = new DrizzleSalesStore(db);
    assert.equal((await restoredSales.list(workspaceId, { customerId: first.customer.id }))[0].id, activityId);
    assert.equal((await restoredCrm.salesEntry(workspaceId, 'target:drill')).target.amountMinor, 50000);
    assert.ok((await restoredCrm.getPipelineBootstrap(workspaceId)).pipelines.some(p => p.id === pipelineId));
    const journals = await db.select().from(accountingJournals);
    assert.equal(journals.length, 1);
    for (const field of ['debitMinor', 'creditMinor'])
      assert.equal(
        journals[0].lines.reduce((sum, line) => sum + line[field], 0),
        25000,
      );
  }
  await verify(portable);
  await portable.backup.restoreArchive(Buffer.from(JSON.stringify(legacyArchive)), { targetWorkspaceId: workspaceId, migrationPassphrase });
  await verify(portable);
  pg('pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/drill.dump', 'source');
  pg('pg_restore', '-l', '/tmp/drill.dump');
  pg('pg_restore', '-U', 'postgres', '--single-transaction', '-d', 'dump', '/tmp/drill.dump');
  await cp(join(temp, 'source'), join(temp, 'dump'), { recursive: true });
  const dump = services('dump', key);
  await verify(dump);
  assert.ok(await dump.backup.getRunArchive(workspaceId, local.id));
  console.log(
    'Recovery verified',
    JSON.stringify({ recoveredThrough: remote.completedAt, elapsedMs: Date.now() - start, migrations: migrationCount('source') }),
  );
} finally {
  server.closeAllConnections();
  server.close();
  await Promise.allSettled(clients.map(client => client.end({ timeout: 2 })));
  await rm(temp, { recursive: true, force: true });
  if (container) docker('rm', '-f', container);
  console.log('Disposable recovery fixtures removed');
}
