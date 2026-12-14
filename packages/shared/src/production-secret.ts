const WEAK_SECRET_PATTERNS = [/changeme/i, /change-in-production/i, /replace-with/i, /^dev-/i, /example/i, /secret123/i];

/** Validate without changing the key material used by the API or worker. */
export function assertProductionSecret(name: 'SESSION_SECRET' | 'ENCRYPTION_KEY' | 'AUDIT_SIGNING_KEY', value: string): void {
  const trimmed = value.trim();
  if (trimmed.length < 32) {
    throw new Error(`[crm-studio/security] ${name} must be at least 32 characters in production. Generate with: openssl rand -hex 32`);
  }
  if (WEAK_SECRET_PATTERNS.some(pattern => pattern.test(trimmed))) {
    throw new Error(`[crm-studio/security] ${name} appears to be a default placeholder. Replace it with a strong random secret before running in production.`);
  }
}
