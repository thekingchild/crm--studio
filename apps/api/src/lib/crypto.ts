import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import * as OTPAuth from 'otpauth';

const scryptAsync = promisify(scrypt);

const ARGON2_OPTIONS = {
  algorithm: 2 as const, // Argon2id (numeric literal for isolatedModules compatibility)
  memoryCost: 19_456, // 19 MiB (OWASP recommended baseline)
  timeCost: 2,
  parallelism: 1,
};

/**
 * Hashes a password asynchronously using OWASP-recommended Argon2id.
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, ARGON2_OPTIONS);
}

/**
 * Verifies a password against an Argon2id hash or legacy `scrypt:<salt>:<hex>` hash
 * without blocking the Node.js event loop.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith('$argon2')) {
    try {
      return await argon2Verify(stored, password);
    } catch {
      return false;
    }
  }

  // Backward compatibility for legacy scrypt hashes
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = (await scryptAsync(password, salt, 64)) as Buffer;
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const HKDF_INFO = Buffer.from('crm-studio:secret:v2', 'utf8');

function deriveLegacyAesKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

function deriveHkdfAesKey(secret: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, HKDF_INFO, 32));
}

/**
 * Encrypts a secret using AES-256-GCM with a per-ciphertext salted HKDF-SHA256 derived key.
 * Format: `aes256gcm:v2:<salt>:<iv>:<tag>:<ciphertext>`
 */
export function encryptSecret(plaintext: string, encryptionKey: string): string {
  const salt = randomBytes(16);
  const key = deriveHkdfAesKey(encryptionKey, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `aes256gcm:v2:${salt.toString('base64url')}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Decrypts both `aes256gcm:v2:...` (HKDF-SHA256) and legacy `aes256gcm:<iv>:<tag>:<data>` (SHA-256) payloads.
 */
export function decryptSecret(ciphertext: string, encryptionKey: string): string {
  const parts = ciphertext.split(':');
  if (parts.length === 6 && parts[0] === 'aes256gcm' && parts[1] === 'v2') {
    const [, , saltB64, ivB64, tagB64, dataB64] = parts;
    const key = deriveHkdfAesKey(encryptionKey, Buffer.from(saltB64!, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]);
    return decrypted.toString('utf8');
  }

  if (parts.length === 4 && parts[0] === 'aes256gcm') {
    const [, ivB64, tagB64, dataB64] = parts;
    const key = deriveLegacyAesKey(encryptionKey);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]);
    return decrypted.toString('utf8');
  }

  throw new Error('Unsupported encrypted payload format');
}

// Standard RFC 4648 Base32 & RFC 6238 TOTP via `otpauth`
export function base32Encode(buf: Buffer): string {
  return new OTPAuth.Secret({ buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }).base32;
}

export function base32Decode(str: string): Buffer {
  const secret = OTPAuth.Secret.fromBase32(str.toUpperCase().replace(/[^A-Z2-7]/g, ''));
  return Buffer.from(secret.buffer);
}

export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

function createTotpInstance(secretBase32: string, stepSeconds = 30, issuer?: string, label?: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: stepSeconds,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function generateTotpCode(secretBase32: string, timestampMs = Date.now(), stepSeconds = 30): string {
  return createTotpInstance(secretBase32, stepSeconds).generate({ timestamp: timestampMs });
}

/**
 * Validates a TOTP token and returns the matched time-step counter (for RFC 6238 §5.2 replay protection),
 * or `null` if invalid.
 */
export function verifyTotpCodeWithStep(secretBase32: string, code: string, timestampMs = Date.now(), window = 1, stepSeconds = 30): number | null {
  const clean = code.trim();
  if (!/^\d{6}$/.test(clean)) return null;
  try {
    const delta = createTotpInstance(secretBase32, stepSeconds).validate({
      token: clean,
      timestamp: timestampMs,
      window,
    });
    if (delta === null) return null;
    const baseStep = Math.floor(timestampMs / 1000 / stepSeconds);
    return baseStep + delta;
  } catch {
    return null;
  }
}

export function verifyTotpCode(secretBase32: string, code: string, timestampMs = Date.now(), window = 1): boolean {
  return verifyTotpCodeWithStep(secretBase32, code, timestampMs, window) !== null;
}

export function buildOtpAuthUri(issuer: string, email: string, secretBase32: string): string {
  return createTotpInstance(secretBase32, 30, issuer, email).toString();
}
