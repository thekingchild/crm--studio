import { createHash } from 'node:crypto';
import { Agent } from 'node:https';
import { isIP } from 'node:net';
import { assertSafeHost } from '../lib/ssrf.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../config/env.js';

export interface StoredObjectMeta {
  key: string;
  sizeBytes: number;
  driver: 'local' | 's3';
  publicUrl: string | null;
}

interface ObjectRange {
  offset: number;
  length: number;
}

export interface StorageService {
  readonly driver: 'local' | 's3';
  putObject(key: string, bytes: Uint8Array, contentType?: string): Promise<StoredObjectMeta>;
  getObject(key: string, range?: ObjectRange): Promise<Uint8Array | null>;
  deleteObject(key: string): Promise<boolean>;
  getPresignedDownloadUrl?(key: string, expiresInSec?: number): Promise<string | null>;
  getPresignedUploadUrl?(key: string, contentType?: string, expiresInSec?: number): Promise<string | null>;
  checkHealth(): Promise<{ ok: boolean; driver: 'local' | 's3'; error?: string }>;
}

function sanitizeStorageKey(key: string): string {
  const cleaned = key
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(seg => seg && seg !== '.' && seg !== '..')
    .join('/');
  if (!cleaned) {
    throw new Error('Invalid storage object key');
  }
  return cleaned;
}

export class LocalStorageService implements StorageService {
  readonly driver = 'local' as const;
  private readonly rootDir: string;

  constructor(localDir: string) {
    this.rootDir = path.resolve(localDir);
  }

  private resolveSafePath(key: string): string {
    const clean = sanitizeStorageKey(key);
    const full = path.resolve(this.rootDir, clean);
    if (!full.startsWith(this.rootDir + path.sep) && full !== this.rootDir) {
      throw new Error('Path traversal rejected in storage key');
    }
    return full;
  }

  async putObject(key: string, bytes: Uint8Array): Promise<StoredObjectMeta> {
    const cleanKey = sanitizeStorageKey(key);
    const target = this.resolveSafePath(cleanKey);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
    return {
      key: cleanKey,
      sizeBytes: bytes.byteLength,
      driver: 'local',
      publicUrl: null,
    };
  }

  async getObject(key: string, range?: ObjectRange): Promise<Uint8Array | null> {
    try {
      const target = this.resolveSafePath(key);
      if (range) {
        const handle = await fs.open(target, 'r');
        try {
          const buf = Buffer.alloc(range.length);
          const { bytesRead } = await handle.read(buf, 0, range.length, range.offset);
          return buf.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      }
      const buf = await fs.readFile(target);
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  async deleteObject(key: string): Promise<boolean> {
    try {
      const target = this.resolveSafePath(key);
      await fs.unlink(target);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
    }
  }

  async getPresignedDownloadUrl(): Promise<string | null> {
    return null;
  }

  async getPresignedUploadUrl(): Promise<string | null> {
    return null;
  }

  async checkHealth(): Promise<{ ok: boolean; driver: 'local'; error?: string }> {
    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      await fs.access(this.rootDir, fs.constants.W_OK);
      return { ok: true, driver: 'local' };
    } catch (err) {
      return {
        ok: false,
        driver: 'local',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

// Validate the actual connection address, including bucket-prefixed hostnames.
// Never perform a second, unchecked DNS lookup after validation.
const publicBackupAgent = new Agent({
  keepAlive: true,
  lookup(host, options, callback) {
    void assertSafeHost(host).then(
      address => {
        const family = isIP(address);
        callback(null, options.all ? [{ address, family }] : address, family);
      },
      () => callback(new Error('Backup host unavailable'), '', 0),
    );
  },
});

export interface S3StorageConfig {
  publicOnly?: boolean;
  endpoint?: string;
  bucket: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
  forcePathStyle?: boolean;
  maxReadBytes?: number;
  operationTimeoutMs?: number;
}

/**
 * Standard S3-compatible object storage driver powered by `@aws-sdk/client-s3`
 * and `@aws-sdk/s3-request-presigner`. Supports AWS S3, Cloudflare R2, MinIO,
 * DigitalOcean Spaces, and Backblaze B2 with automatic retries, IAM roles, and presigned URLs.
 */
export class S3StorageService implements StorageService {
  readonly driver = 's3' as const;
  private readonly client: S3Client;

  constructor(
    private readonly cfg: S3StorageConfig,
    customClient?: S3Client,
  ) {
    this.client =
      customClient ??
      new S3Client({
        region: cfg.region || 'auto',
        ...(cfg.endpoint ? { endpoint: cfg.endpoint.replace(/\/+$/, '') } : {}),
        forcePathStyle: cfg.forcePathStyle ?? Boolean(cfg.endpoint),
        ...(cfg.accessKeyId && cfg.secretAccessKey
          ? {
              credentials: {
                accessKeyId: cfg.accessKeyId,
                secretAccessKey: cfg.secretAccessKey,
              },
            }
          : {}),
        ...(cfg.publicOnly ? { ignoreConfiguredEndpointUrls: true, requestHandler: { httpsAgent: publicBackupAgent } } : {}),
        maxAttempts: 3,
      });
  }

  private options() {
    return this.cfg.operationTimeoutMs ? { abortSignal: AbortSignal.timeout(this.cfg.operationTimeoutMs) } : undefined;
  }

  async putObject(key: string, bytes: Uint8Array, contentType = 'application/octet-stream'): Promise<StoredObjectMeta> {
    const cleanKey = sanitizeStorageKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: cleanKey,
        Body: bytes,
        ContentType: contentType,
      }),
      this.options(),
    );
    const publicUrl = this.cfg.publicBaseUrl ? `${this.cfg.publicBaseUrl.replace(/\/+$/, '')}/${cleanKey}` : null;
    return {
      key: cleanKey,
      sizeBytes: bytes.byteLength,
      driver: 's3',
      publicUrl,
    };
  }

  async getObject(key: string, range?: ObjectRange): Promise<Uint8Array | null> {
    const cleanKey = sanitizeStorageKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          ...(range ? { Range: 'bytes=' + range.offset + '-' + (range.offset + range.length - 1) } : {}),
          Bucket: this.cfg.bucket,
          Key: cleanKey,
        }),
        this.options(),
      );
      if (!res.Body) return null;
      if (this.cfg.maxReadBytes) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
          size += chunk.byteLength;
          if (size > this.cfg.maxReadBytes) throw new Error('Backup archive exceeds the download limit');
          chunks.push(chunk);
        }
        return new Uint8Array(Buffer.concat(chunks, size));
      }
      if (typeof res.Body.transformToByteArray === 'function') {
        return await res.Body.transformToByteArray();
      }
      const chunks: Uint8Array[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array | Buffer>) {
        chunks.push(new Uint8Array(chunk));
      }
      return new Uint8Array(Buffer.concat(chunks));
    } catch (err) {
      const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (code === 'NoSuchKey' || code === 'NotFound' || status === 404) return null;
      throw err;
    }
  }

  async deleteObject(key: string): Promise<boolean> {
    const cleanKey = sanitizeStorageKey(key);
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.cfg.bucket,
          Key: cleanKey,
        }),
        this.options(),
      );
      return true;
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (status === 404) return true;
      return false;
    }
  }

  async getPresignedDownloadUrl(key: string, expiresInSec = 300): Promise<string | null> {
    const cleanKey = sanitizeStorageKey(key);
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.cfg.bucket,
        Key: cleanKey,
      }),
      { expiresIn: expiresInSec },
    );
  }

  async getPresignedUploadUrl(key: string, contentType = 'application/octet-stream', expiresInSec = 300): Promise<string | null> {
    const cleanKey = sanitizeStorageKey(key);
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: cleanKey,
        ContentType: contentType,
      }),
      { expiresIn: expiresInSec },
    );
  }

  async checkHealth(): Promise<{ ok: boolean; driver: 's3'; error?: string }> {
    if (!this.cfg.bucket) {
      return { ok: false, driver: 's3', error: 'Missing S3_BUCKET configuration' };
    }
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.cfg.bucket }), { abortSignal: AbortSignal.timeout(5000) });
      return { ok: true, driver: 's3' };
    } catch (err) {
      return {
        ok: false,
        driver: 's3',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createStorageService(env: Env): StorageService {
  if (env.STORAGE_DRIVER === 's3') {
    return new S3StorageService({
      endpoint: env.S3_ENDPOINT || undefined,
      bucket: env.S3_BUCKET ?? '',
      region: env.S3_REGION || 'auto',
      accessKeyId: env.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
      publicBaseUrl: env.S3_PUBLIC_BASE_URL || undefined,
    });
  }
  return new LocalStorageService(env.STORAGE_LOCAL_DIR);
}

export function backupTargetId(endpoint: string | undefined, bucket: string, prefix: string) {
  return createHash('sha256')
    .update(JSON.stringify([endpoint || 'aws', bucket, prefix]))
    .digest('hex')
    .slice(0, 24);
}

export function createBackupStorage(env: Env, defaultStorage: StorageService) {
  const local = defaultStorage.driver === 'local' ? defaultStorage : new LocalStorageService(env.STORAGE_LOCAL_DIR);

  const endpoint = env.BACKUP_S3_ENDPOINT ? new URL(env.BACKUP_S3_ENDPOINT) : undefined;
  if (
    endpoint &&
    ((endpoint.protocol !== 'https:' && !(env.BACKUP_S3_ALLOW_HTTP && endpoint.protocol === 'http:')) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== '/')
  ) {
    throw new Error('Invalid deployment backup S3 endpoint');
  }
  const approvedEndpoint = endpoint?.origin;
  if (!env.BACKUP_S3_BUCKET) return { local, approvedEndpoint };
  if (Boolean(env.BACKUP_S3_ACCESS_KEY_ID) !== Boolean(env.BACKUP_S3_SECRET_ACCESS_KEY)) {
    throw new Error('Backup S3 access key and secret must be configured together');
  }
  return {
    local,
    approvedEndpoint,
    s3: new S3StorageService({
      bucket: env.BACKUP_S3_BUCKET,
      endpoint: endpoint?.origin,
      region: env.BACKUP_S3_REGION,
      forcePathStyle: env.BACKUP_S3_FORCE_PATH_STYLE,
      accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID,
      secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY,
      maxReadBytes: 100 * 1024 * 1024,
      operationTimeoutMs: 90_000,
    }),
    prefix: env.BACKUP_S3_PREFIX,
    identity: backupTargetId(endpoint?.origin, env.BACKUP_S3_BUCKET, env.BACKUP_S3_PREFIX),
  };
}
