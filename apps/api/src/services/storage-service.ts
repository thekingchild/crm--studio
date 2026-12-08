import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Env } from '../config/env.js';

export interface StoredObjectMeta {
  key: string;
  sizeBytes: number;
  driver: 'local' | 's3';
  publicUrl: string | null;
}

export interface StorageService {
  readonly driver: 'local' | 's3';
  putObject(key: string, bytes: Uint8Array, contentType?: string): Promise<StoredObjectMeta>;
  getObject(key: string): Promise<Uint8Array | null>;
  deleteObject(key: string): Promise<boolean>;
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

  async getObject(key: string): Promise<Uint8Array | null> {
    try {
      const target = this.resolveSafePath(key);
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
    } catch {
      return false;
    }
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

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
}

function sha256HexBytes(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986Path(pathStr: string): string {
  return pathStr
    .split('/')
    .map(seg => encodeURIComponent(seg).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

/**
 * Dependency-free S3-compatible object storage driver using AWS Signature V4.
 * Works natively with Cloudflare R2, MinIO, AWS S3, DigitalOcean Spaces, and Backblaze B2.
 */
export class S3StorageService implements StorageService {
  readonly driver = 's3' as const;

  constructor(
    private readonly cfg: S3StorageConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private buildObjectUrl(key?: string): URL {
    const base = this.cfg.endpoint.replace(/\/+$/, '');
    const bucketPath = `/${encodeURIComponent(this.cfg.bucket)}`;
    const objectPath = key ? `/${encodeRfc3986Path(sanitizeStorageKey(key))}` : '';
    return new URL(`${base}${bucketPath}${objectPath}`);
  }

  private signRequest(method: string, url: URL, body: Uint8Array | null, contentType?: string): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256HexBytes(body ?? '');
    const host = url.host;

    const canonicalHeadersMap: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      canonicalHeadersMap['content-type'] = contentType;
    }

    const sortedKeys = Object.keys(canonicalHeadersMap).sort();
    const canonicalHeaders = sortedKeys.map(k => `${k}:${canonicalHeadersMap[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [method.toUpperCase(), url.pathname, url.search ? url.search.slice(1) : '', canonicalHeaders, signedHeaders, payloadHash].join(
      '\n',
    );

    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256HexBytes(canonicalRequest)].join('\n');

    const kDate = hmacSha256(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const headers: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (contentType) headers['content-type'] = contentType;
    return headers;
  }

  async putObject(key: string, bytes: Uint8Array, contentType = 'application/octet-stream'): Promise<StoredObjectMeta> {
    const cleanKey = sanitizeStorageKey(key);
    const url = this.buildObjectUrl(cleanKey);
    const headers = this.signRequest('PUT', url, bytes, contentType);
    const res = await this.fetchImpl(url.toString(), {
      method: 'PUT',
      headers,
      body: Buffer.from(bytes),
    });
    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`S3 PUT failed (${res.status}): ${errText}`);
    }
    const publicUrl = this.cfg.publicBaseUrl ? `${this.cfg.publicBaseUrl.replace(/\/+$/, '')}/${cleanKey}` : null;
    return {
      key: cleanKey,
      sizeBytes: bytes.byteLength,
      driver: 's3',
      publicUrl,
    };
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    const cleanKey = sanitizeStorageKey(key);
    const url = this.buildObjectUrl(cleanKey);
    const headers = this.signRequest('GET', url, null);
    const res = await this.fetchImpl(url.toString(), { method: 'GET', headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status})`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async deleteObject(key: string): Promise<boolean> {
    const cleanKey = sanitizeStorageKey(key);
    const url = this.buildObjectUrl(cleanKey);
    const headers = this.signRequest('DELETE', url, null);
    const res = await this.fetchImpl(url.toString(), { method: 'DELETE', headers });
    return res.ok || res.status === 404;
  }

  async checkHealth(): Promise<{ ok: boolean; driver: 's3'; error?: string }> {
    if (!this.cfg.endpoint || !this.cfg.bucket || !this.cfg.accessKeyId || !this.cfg.secretAccessKey) {
      return { ok: false, driver: 's3', error: 'Missing S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, or S3_SECRET_ACCESS_KEY' };
    }
    try {
      const url = this.buildObjectUrl();
      const headers = this.signRequest('HEAD', url, null);
      const res = await this.fetchImpl(url.toString(), { method: 'HEAD', headers, signal: AbortSignal.timeout(5000) });
      return res.ok ? { ok: true, driver: 's3' } : { ok: false, driver: 's3', error: `S3 HEAD bucket returned HTTP ${res.status}` };
    } catch (err) {
      return {
        ok: false,
        driver: 's3',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createStorageService(env: Env, fetchImpl: typeof fetch = fetch): StorageService {
  if (env.STORAGE_DRIVER === 's3') {
    return new S3StorageService(
      {
        endpoint: env.S3_ENDPOINT ?? '',
        bucket: env.S3_BUCKET ?? '',
        region: env.S3_REGION ?? 'auto',
        accessKeyId: env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '',
        publicBaseUrl: env.S3_PUBLIC_BASE_URL,
      },
      fetchImpl,
    );
  }
  return new LocalStorageService(env.STORAGE_LOCAL_DIR);
}
