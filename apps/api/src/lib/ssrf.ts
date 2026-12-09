import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'postgres',
  'redis',
  'gotenberg',
  'api',
  'worker',
  'web',
]);

function isPublicUnicastIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!ipaddr.isValid(cleaned)) return false;
  try {
    const parsed = ipaddr.process(cleaned);
    return parsed.range() === 'unicast';
  } catch {
    return false;
  }
}

/**
 * Synchronous syntax and literal-host SSRF validation for outbound webhook URLs.
 * Returns an error message string if unsafe, or `null` if safe.
 */
export function validateWebhookUrlSyntax(rawUrl: string, opts: { requireHttps?: boolean } = {}): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'Webhook URL must be a valid absolute URL.';
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'Webhook URL must use the http or https scheme.';
  }
  if (opts.requireHttps && parsed.protocol !== 'https:') {
    return 'Webhook URL must use HTTPS in production.';
  }
  if (parsed.username || parsed.password) {
    return 'Webhook URL must not include embedded credentials.';
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return 'Webhook URL must specify a hostname.';
  }
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return `Webhook target host "${host}" is not permitted.`;
  }

  const unbracketed = host.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(unbracketed)) {
    if (!isPublicUnicastIp(unbracketed)) {
      return `Webhook target IP "${unbracketed}" is in a private or reserved network range.`;
    }
    return null;
  }

  // Reject single-label hostnames (e.g., internal Docker/Kubernetes service names)
  if (!host.includes('.')) {
    return `Webhook target host "${host}" must be a fully qualified domain name.`;
  }

  return null;
}

/**
 * Validates a raw hostname or IP address for non-HTTP outbound connectors (e.g. MySQL migration).
 * Blocks loopback, RFC 1918 private networks, link-local/cloud metadata IPs, and single-label Docker service names.
 */
export async function assertSafeHost(rawHost: string, opts: { resolveDns?: boolean } = {}): Promise<void> {
  const host = rawHost.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('SSRF_BLOCKED: Host must not be empty.');
  }
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    throw new Error(`SSRF_BLOCKED: Target host "${host}" is not permitted.`);
  }
  if (ipaddr.isValid(host)) {
    if (!isPublicUnicastIp(host)) {
      throw new Error(`SSRF_BLOCKED: Target IP "${host}" is in a private or reserved network range.`);
    }
    return;
  }
  if (!host.includes('.')) {
    throw new Error(`SSRF_BLOCKED: Target host "${host}" must be a fully qualified domain name.`);
  }
  if (opts.resolveDns === false) return;

  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length) {
    throw new Error(`SSRF_BLOCKED: Host "${host}" did not resolve to any IP address.`);
  }
  for (const rec of records) {
    if (!isPublicUnicastIp(rec.address)) {
      throw new Error(`SSRF_BLOCKED: Host "${host}" resolved to private/reserved IP "${rec.address}".`);
    }
  }
}

/**
 * Full outbound SSRF check: validates URL syntax, blocks private/reserved IP literals,
 * and (when `resolveDns` is true) resolves DNS and ensures every A/AAAA record is public unicast.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  opts: { requireHttps?: boolean; resolveDns?: boolean } = {},
): Promise<void> {
  const syntaxErr = validateWebhookUrlSyntax(rawUrl, opts);
  if (syntaxErr) {
    throw new Error(`SSRF_BLOCKED: ${syntaxErr}`);
  }

  if (opts.resolveDns === false) return;

  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(host)) return; // Already verified above

  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length) {
    throw new Error(`SSRF_BLOCKED: Host "${host}" did not resolve to any IP address.`);
  }
  for (const rec of records) {
    if (!isPublicUnicastIp(rec.address)) {
      throw new Error(`SSRF_BLOCKED: Host "${host}" resolved to private/reserved IP "${rec.address}".`);
    }
  }
}
