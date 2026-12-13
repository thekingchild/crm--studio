import { documentToken } from '../middleware/portal-documents.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hasPermission, MAX_PORTABLE_BACKUP_FILE_MIB, type AuthSessionPayload } from '@crm-studio/shared';
import { fileTypeFromBuffer } from 'file-type';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { createRequireAuth, requireAnyPermission, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { BillingStore } from '../services/billing-store.js';
import type { FileStore, UploadedFileDto } from '../services/file-store.js';
import type { StorageService } from '../services/storage-service.js';

const ALLOWED_MIME_PREFIXES = ['image/', 'application/pdf', 'text/plain', 'text/csv', 'application/zip', 'application/json'];
const ALLOWED_EXACT_MIMES = new Set([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/octet-stream',
]);

const DISALLOWED_EXTENSIONS = new Set(['.exe', '.bat', '.cmd', '.sh', '.msi', '.dll', '.js', '.mjs', '.html', '.htm', '.svg', '.php']);
const DISALLOWED_DETECTED_MIMES = new Set([
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-executable',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-sh',
  'application/x-msi',
  'text/html',
  'image/svg+xml',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
]);

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw || 'upload.bin').replace(/[^a-zA-Z0-9._ -]/g, '_');
  return base.slice(0, 160) || 'upload.bin';
}

export async function validateUpload(name: string, mimeType: string, bytes: Uint8Array, maxMb: number): Promise<string | null> {
  const sizeBytes = bytes.byteLength;
  const maxBytes = maxMb * 1024 * 1024;
  if (sizeBytes <= 0) return 'Uploaded file is empty.';
  if (sizeBytes > maxBytes) return `File exceeds maximum allowed size of ${maxMb} MB.`;
  const ext = path.extname(name).toLowerCase();
  if (DISALLOWED_EXTENSIONS.has(ext)) {
    return `File extension "${ext}" is not permitted for security reasons.`;
  }
  const normalizedMime = (mimeType || 'application/octet-stream').toLowerCase().split(';')[0]!.trim();
  if (normalizedMime === 'image/svg+xml' || normalizedMime.includes('svg')) {
    return `File type "${normalizedMime}" is not permitted for security reasons.`;
  }
  const mimeAllowed = ALLOWED_EXACT_MIMES.has(normalizedMime) || ALLOWED_MIME_PREFIXES.some(p => normalizedMime.startsWith(p));
  if (!mimeAllowed) {
    return `File type "${normalizedMime}" is not allowed.`;
  }

  // Magic-byte inspection via `file-type` to block executables/scripts/HTML/SVG disguised with safe extensions
  const detected = await fileTypeFromBuffer(bytes);
  if (detected && DISALLOWED_DETECTED_MIMES.has(detected.mime)) {
    return `Detected file signature "${detected.mime}" is not permitted for security reasons.`;
  }

  // Reject disguised SVG / HTML / script payloads masquerading as raster images
  if (normalizedMime.startsWith('image/')) {
    const head = Buffer.from(bytes.subarray(0, 512)).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<svg') || head.startsWith('<?xml') || head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<script')) {
      return 'Image payload contains disallowed active markup (SVG/HTML).';
    }
  }

  return null;
}

const jsonUploadSchema = z.object({
  name: z.string().trim().min(1).max(160),
  mimeType: z.string().trim().default('application/octet-stream'),
  dataBase64: z.string().min(1),
  projectId: z.string().uuid().nullable().optional(),
  taskId: z.string().uuid().nullable().optional(),
});

async function extractUploadFromRequest(
  c: Context,
  maxMb: number,
): Promise<{
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  projectId: string | null;
  taskId: string | null;
}> {
  const maxBytes = maxMb * 1024 * 1024;
  const ct = c.req.header('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const entry = form.get('file');
    if (!(entry instanceof File)) {
      throw new Error('Missing multipart "file" field.');
    }
    if (entry.size > maxBytes) {
      throw new Error(`File exceeds maximum allowed size of ${maxMb} MB.`);
    }
    const bytes = new Uint8Array(await entry.arrayBuffer());
    const projectId = typeof form.get('projectId') === 'string' && form.get('projectId') ? String(form.get('projectId')) : null;
    const taskId = typeof form.get('taskId') === 'string' && form.get('taskId') ? String(form.get('taskId')) : null;
    return {
      name: sanitizeFileName(entry.name),
      mimeType: entry.type || 'application/octet-stream',
      bytes,
      projectId,
      taskId,
    };
  }

  const parsed = jsonUploadSchema.parse(await c.req.json().catch(() => ({})));
  const cleanB64 = parsed.dataBase64.replace(/^data:[^;]+;base64,/, '');
  const bytes = new Uint8Array(Buffer.from(cleanB64, 'base64'));
  return {
    name: sanitizeFileName(parsed.name),
    mimeType: parsed.mimeType,
    bytes,
    projectId: parsed.projectId ?? null,
    taskId: parsed.taskId ?? null,
  };
}

function canAccessFile(auth: AuthSessionPayload, file: UploadedFileDto, action: 'read' | 'write') {
  const proof = file.storageKey.startsWith(`workspaces/${auth.workspace.id}/payment-proofs/`);
  return auth.user.role.key === 'owner' || hasPermission(auth.user.role.permissions, proof ? `invoices:${action}` : `projects:${action}`);
}

export function createFileRoutes(authService: AuthService, fileStore: FileStore, storage: StorageService, env: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  router.use('/files', requireAuth);
  router.use('/files/*', requireAuth);

  router.get('/files', requireAnyPermission('projects:read', 'invoices:read'), async c => {
    const auth = c.get('auth');
    const items = await fileStore.listFiles(auth.workspace.id, {
      projectId: c.req.query('projectId') || undefined,
      taskId: c.req.query('taskId') || undefined,
    });
    return c.json({ files: items.filter(file => canAccessFile(auth, file, 'read')) });
  });

  router.post('/files', requirePermission('projects:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const maxUploadMb = Math.min(env.MAX_UPLOAD_MB, MAX_PORTABLE_BACKUP_FILE_MIB);
      const upload = await extractUploadFromRequest(c, maxUploadMb);
      const errMsg = await validateUpload(upload.name, upload.mimeType, upload.bytes, maxUploadMb);
      if (errMsg) return c.json({ error: errMsg, code: 'INVALID_UPLOAD' }, 400);

      const storageKey = `workspaces/${workspace.id}/files/${randomUUID()}_${upload.name}`;
      const stored = await storage.putObject(storageKey, upload.bytes, upload.mimeType);
      const record = await fileStore.createFile({
        workspaceId: workspace.id,
        projectId: upload.projectId,
        taskId: upload.taskId,
        uploadedById: user.id,
        name: upload.name,
        mimeType: upload.mimeType,
        sizeBytes: stored.sizeBytes,
        storageDriver: stored.driver,
        storageKey: stored.key,
      });
      return c.json({ file: record }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'File upload failed', code: 'UPLOAD_ERROR' }, 400);
    }
  });

  router.post('/files/logo', requirePermission('workspace:manage'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const upload = await extractUploadFromRequest(c, 5);
      if (!upload.mimeType.startsWith('image/') || upload.mimeType.includes('svg')) {
        return c.json({ error: 'Workspace logo must be a PNG, JPEG, or WebP image.', code: 'INVALID_LOGO' }, 400);
      }
      const errMsg = await validateUpload(upload.name, upload.mimeType, upload.bytes, 5);
      if (errMsg) return c.json({ error: errMsg, code: 'INVALID_UPLOAD' }, 400);

      const storageKey = `workspaces/${workspace.id}/branding/logo_${randomUUID()}_${upload.name}`;
      const stored = await storage.putObject(storageKey, upload.bytes, upload.mimeType);
      const record = await fileStore.createFile({
        workspaceId: workspace.id,
        uploadedById: user.id,
        name: upload.name,
        mimeType: upload.mimeType,
        sizeBytes: stored.sizeBytes,
        storageDriver: stored.driver,
        storageKey: stored.key,
      });
      return c.json({ file: record, logoUrl: stored.publicUrl ?? record.downloadUrl }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Logo upload failed', code: 'UPLOAD_ERROR' }, 400);
    }
  });

  router.get('/files/:id/download', requireAnyPermission('projects:read', 'invoices:read'), async c => {
    const auth = c.get('auth');
    const record = await fileStore.getFile(auth.workspace.id, c.req.param('id'));
    if (!record || !canAccessFile(auth, record, 'read')) return c.json({ error: 'File not found', code: 'NOT_FOUND' }, 404);
    const bytes = await storage.getObject(record.storageKey);
    if (!bytes) return c.json({ error: 'Stored file object missing', code: 'STORAGE_MISSING' }, 404);

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': record.mimeType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${record.name.replace(/"/g, '')}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=300',
      },
    });
  });

  router.delete('/files/:id', requireAnyPermission('projects:write', 'invoices:write'), async c => {
    const auth = c.get('auth');
    const record = await fileStore.getFile(auth.workspace.id, c.req.param('id'));
    if (!record || !canAccessFile(auth, record, 'write')) return c.json({ error: 'File not found', code: 'NOT_FOUND' }, 404);
    const deleted = await fileStore.deleteFile(auth.workspace.id, record.id);
    if (!deleted) return c.json({ error: 'File not found', code: 'NOT_FOUND' }, 404);
    await storage.deleteObject(deleted.storageKey);
    return c.json({ ok: true });
  });

  return router;
}

export function createPublicFileRoutes(billingStore: BillingStore, fileStore: FileStore, storage: StorageService, env: Env) {
  const router = new Hono();

  // Allows clients on /p/invoice/:token to upload proof-of-payment receipts safely
  router.post('/invoice/:token/proof-upload', async c => {
    try {
      const ref = await billingStore.getInvoiceByPublicToken(documentToken(c));
      if (!ref) return c.json({ error: 'Invoice not found', code: 'NOT_FOUND' }, 404);
      const proofPrefix = `workspaces/${ref.workspaceId}/payment-proofs/${ref.invoice.id}/`;
      const existingProofs = (await fileStore.listFiles(ref.workspaceId)).filter(f => f.storageKey.startsWith(proofPrefix));
      if (existingProofs.length >= 5) {
        return c.json({ error: 'Maximum number of proof-of-payment files (5) reached for this invoice.', code: 'PROOF_UPLOAD_LIMIT_REACHED' }, 429);
      }
      const maxProofMb = Math.min(10, env.MAX_UPLOAD_MB);
      const upload = await extractUploadFromRequest(c, maxProofMb);
      const errMsg = await validateUpload(upload.name, upload.mimeType, upload.bytes, maxProofMb);
      if (errMsg) return c.json({ error: errMsg, code: 'INVALID_UPLOAD' }, 400);

      const storageKey = `workspaces/${ref.workspaceId}/payment-proofs/${ref.invoice.id}/${randomUUID()}_${upload.name}`;
      const stored = await storage.putObject(storageKey, upload.bytes, upload.mimeType);
      const record = await fileStore.createFile({
        workspaceId: ref.workspaceId,
        projectId: ref.invoice.projectId,
        name: upload.name,
        mimeType: upload.mimeType,
        sizeBytes: stored.sizeBytes,
        storageDriver: stored.driver,
        storageKey: stored.key,
      });
      const { storageKey: _storageKey, ...file } = record;
      return c.json({ file, proofFileUrl: record.downloadUrl }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Proof upload failed', code: 'UPLOAD_ERROR' }, 400);
    }
  });

  return router;
}
