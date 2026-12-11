import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { AuthService } from './services/auth-service.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { BackupService, type BackupArchivePayload } from './services/backup-service.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
import { LocalStorageService, type StorageService } from './services/storage-service.js';

const setup = {
  workspaceName: 'Delivery test workspace',
  defaultCurrency: 'NGN',
  timezone: 'UTC',
  adminName: 'Test Owner',
  adminEmail: 'owner@example.test',
  password: 'SyntheticFixture-26!',
};

describe('Supplementary delivery and recovery', () => {
  it('writes and verifies an off-site archive, restores via its catalog, and keeps failed prunes for retry', async () => {
    const authStore = new MemoryAuthStore();
    const auth = new AuthService(authStore, 'backup-fixture-encryption-key');
    const { session } = await auth.completeInitialSetup(setup);
    const workspaceId = session.workspace.id;
    const objects = new Map<string, Uint8Array>();
    let canDelete = true;
    let pauseNextUpload: undefined | (() => Promise<void>);
    const storage: StorageService = {
      driver: 's3',
      async putObject(key, bytes) {
        const pause = pauseNextUpload;
        pauseNextUpload = undefined;
        await pause?.();
        objects.set(key, bytes.slice());
        return { key, sizeBytes: bytes.length, driver: 's3', publicUrl: null };
      },
      async getObject(key) {
        return objects.get(key) ?? null;
      },
      async deleteObject(key) {
        if (!canDelete) return false;
        objects.delete(key);
        return true;
      },
      async checkHealth() {
        return { ok: true, driver: 's3' };
      },
    };
    const local = new LocalStorageService(join(tmpdir(), 'crm-backup-unused-fixture'));
    const backup = new BackupService(undefined, authStore, auth, local, 'backup-fixture-encryption-key', undefined, {
      local,
      s3: storage,
      prefix: 'private-fixture',
    });
    await backup.testS3(workspaceId);
    expect(objects.size).toBe(0);
    await backup.updateSettings(workspaceId, {
      enabled: false,
      frequency: 'daily',
      hourUtc: 2,
      dayOfWeek: 0,
      dayOfMonth: 1,
      includeFiles: true,
      includeSecrets: true,
      retentionCount: 1,
      retentionDays: 30,
      destination: 's3',
    });
    const first = await backup.createBackup(workspaceId, { trigger: 'manual', migrationPassphrase: 'portable test passphrase' });
    const archive = await backup.getRunArchive(workspaceId, first.id);
    expect(archive?.run.storageKey).toContain('targets/s3/');
    expect(backup.validateArchive(archive!.bytes, 'portable test passphrase').valid).toBe(true);
    const decoded = JSON.parse(gunzipSync(archive!.bytes).toString('utf8')) as BackupArchivePayload;
    expect(decoded.manifest.checksumVersion).toBe(2);
    const changedManifest = { ...decoded, manifest: { ...decoded.manifest, includeFiles: false } };
    expect(backup.validateArchive(Buffer.from(JSON.stringify(changedManifest)), 'portable test passphrase').valid).toBe(false);
    const legacy = structuredClone(decoded);
    delete legacy.manifest.checksumVersion;
    legacy.manifest.checksumSha256 = createHash('sha256')
      .update(JSON.stringify({ tables: legacy.tables, files: legacy.files }))
      .digest('hex');
    expect(backup.validateArchive(Buffer.from(JSON.stringify(legacy)), 'portable test passphrase').valid).toBe(true);
    expect(await backup.getRunArchive('other-workspace', first.id)).toBeNull();
    await backup.restoreArchive(archive!.bytes, { targetWorkspaceId: workspaceId, migrationPassphrase: 'portable test passphrase' });
    canDelete = false;
    await setTimeout(5);
    const second = await backup.createBackup(workspaceId, { trigger: 'manual' });
    expect(objects.size).toBe(2);
    expect((await backup.listRuns(workspaceId)).find(run => run.id === first.id)).toMatchObject({
      status: 'deleting',
      errorMessage: expect.stringContaining('could not be deleted'),
    });
    expect(await backup.getRunArchive(workspaceId, first.id)).toBeNull();
    canDelete = true;
    expect(await backup.enforceRetention(workspaceId)).toEqual({ deletedCount: 1 });
    expect(objects.size).toBe(1);
    expect(await backup.getRunArchive(workspaceId, second.id)).not.toBeNull();

    const uploadStarted = Promise.withResolvers<void>();
    const continueUpload = Promise.withResolvers<void>();
    pauseNextUpload = async () => {
      uploadStarted.resolve();
      await continueUpload.promise;
    };
    const stale = backup.createBackup(workspaceId, { trigger: 'manual' });
    const staleResult = expect(stale).rejects.toThrow('A backup is already running');
    await uploadStarted.promise;
    try {
      await auth.updateWorkspaceSettings(workspaceId, current => ({
        ...current,
        backup: { ...(current.backup as Record<string, unknown>), leaseUntil: new Date(0).toISOString() },
      }));
      const fresh = await backup.createBackup(workspaceId, { trigger: 'manual' });
      expect(await backup.getRunArchive(workspaceId, fresh.id)).not.toBeNull();
      expect((await backup.listRuns(workspaceId)).map(run => run.id)).toEqual([fresh.id]);
      const metadataOnly = await backup.createBackup(workspaceId, { trigger: 'manual', includeFiles: false });
      expect((await backup.listRuns(workspaceId)).map(run => run.id)).toEqual(expect.arrayContaining([fresh.id, metadataOnly.id]));
    } finally {
      continueUpload.resolve();
      await staleResult;
    }
    expect(await backup.listRuns(workspaceId)).toHaveLength(2);
    expect(objects.size).toBe(2);
  });

  it('uses the rendered invoice subject and sends a PDF only when enabled', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'crm-invoice-delivery-'));
    const gotenbergUrl = process.env.SUPPLEMENT_TEST_GOTENBERG_URL;
    const messages: EmailSendRequest[] = [];
    let rendererAvailable = false;
    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: directory, GOTENBERG_URL: gotenbergUrl, ENCRYPTION_KEY: 'invoice-delivery-fixture-key' }),
      pdfRenderer: gotenbergUrl
        ? undefined
        : async () => {
            if (!rendererAvailable) throw new Error('PDF renderer offline');
            return Buffer.from('%PDF-1.4\n%%EOF');
          },
      emailTransports: new EmailTransportRegistry({
        resend: {
          provider: 'resend',
          async send(_config, request) {
            messages.push(request);
            return { provider: 'resend', messageId: `delivery-${messages.length}` };
          },
        },
      }),
    });
    try {
      const setupResponse = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(setup),
      });
      expect(setupResponse.status).toBe(201);
      const headers = { 'content-type': 'application/json', cookie: setupResponse.headers.get('set-cookie')!.split(';')[0]! };
      const post = (path: string, data: unknown, method = 'POST') => app.request(path, { method, headers, body: JSON.stringify(data) });
      const emailConfig = await post(
        '/api/v1/notifications/email-config',
        { provider: 'resend', enabled: true, fromEmail: 'billing@example.test', apiKey: 'fake-resend-key' },
        'PUT',
      );
      expect(emailConfig.status).toBe(200);
      expect(
        (
          await post(
            '/api/v1/notifications/templates',
            {
              name: 'Fixture invoice email',
              eventType: 'invoice.sent',
              channel: 'email',
              subject: 'Your invoice {{document_number}}',
              bodyHtml: '<p>Customer invoice</p>',
              isActive: true,
              attachPdf: true,
            },
            'PUT',
          )
        ).status,
      ).toBe(200);
      const customerResponse = await post('/api/v1/customers', { companyName: 'Test Customer', email: 'customer@example.test' });
      const { customer } = (await customerResponse.json()) as { customer: { id: string } };
      async function invoice() {
        const response = await post('/api/v1/invoices', {
          customerId: customer.id,
          issueDate: '2026-12-01',
          dueDate: '2026-12-31',
          currency: 'NGN',
          items: [{ name: 'Work', quantity: 1, unitPriceMinor: 12000 }],
        });
        expect(response.status).toBe(201);
        return ((await response.json()) as { invoice: { id: string; invoiceNumber: string } }).invoice;
      }
      const first = await invoice();
      const preview = await app.request(`/api/v1/invoices/${first.id}/send-preview`, { headers });
      const subject = `Your invoice ${first.invoiceNumber}`;
      expect(await preview.json()).toEqual({ subject, attachPdf: true });
      const send = (id: string, attachPdf?: boolean) => post(`/api/v1/invoices/${id}/send`, { channels: ['email'], attachPdf });
      if (!gotenbergUrl) {
        const failed = await send(first.id, true);
        expect(await failed.json()).toMatchObject({ deliveries: [{ status: 'failed', errorMessage: expect.stringContaining('PDF') }] });
        expect(messages).toHaveLength(0);
      }
      rendererAvailable = true;
      const result = await send(first.id);
      expect(await result.json()).toMatchObject({ deliveries: [{ status: 'sent', subject }] });
      expect(messages[0]?.subject).toBe(subject);
      const attachment = messages[0]?.attachments?.[0];
      expect(attachment?.contentType).toBe('application/pdf');
      expect(Buffer.from(attachment!.content).subarray(0, 5).toString()).toBe('%PDF-');
      const without = await invoice();
      await send(without.id, false);
      expect(messages[1]?.attachments ?? []).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
