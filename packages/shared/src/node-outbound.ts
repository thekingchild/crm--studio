import { lookup } from 'node:dns/promises';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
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
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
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
export async function assertSafeHost(rawHost: string, opts: { resolveDns?: boolean } = {}): Promise<string> {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('SSRF_BLOCKED: Host must not be empty.');
  }
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw new Error(`SSRF_BLOCKED: Target host "${host}" is not permitted.`);
  }
  if (ipaddr.isValid(host)) {
    if (!isPublicUnicastIp(host)) {
      throw new Error(`SSRF_BLOCKED: Target IP "${host}" is in a private or reserved network range.`);
    }
    return host;
  }
  if (!host.includes('.')) {
    throw new Error(`SSRF_BLOCKED: Target host "${host}" must be a fully qualified domain name.`);
  }
  if (opts.resolveDns === false) return host;

  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length) {
    throw new Error(`SSRF_BLOCKED: Host "${host}" did not resolve to any IP address.`);
  }
  for (const rec of records) {
    if (!isPublicUnicastIp(rec.address)) {
      throw new Error(`SSRF_BLOCKED: Host "${host}" resolved to private/reserved IP "${rec.address}".`);
    }
  }
  return records[0]!.address;
}

/**
 * Full outbound SSRF check: validates URL syntax, blocks private/reserved IP literals,
 * and (when `resolveDns` is true) resolves DNS and ensures every A/AAAA record is public unicast.
 */
export async function assertSafeOutboundUrl(rawUrl: string, opts: { requireHttps?: boolean; resolveDns?: boolean } = {}): Promise<void> {
  const syntaxErr = validateWebhookUrlSyntax(rawUrl, opts);
  if (syntaxErr) {
    throw new Error(`SSRF_BLOCKED: ${syntaxErr}`);
  }

  if (opts.resolveDns === false) return;

  await assertSafeHost(new URL(rawUrl).hostname);
}

/** The socket uses the checked address, while HTTP Host and HTTPS certificate validation use the URL hostname. */
export async function requestPublicUrl(
  rawUrl: string,
  options: { requireHttps?: boolean; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; maxBytes: number; truncate?: boolean },
): Promise<{ status: number; contentType: string; bytes: Buffer }> {
  await assertSafeOutboundUrl(rawUrl, { requireHttps: options.requireHttps, resolveDns: false });
  const url = new URL(rawUrl);
  const address = await assertSafeHost(url.hostname);
  const family = isIP(address);
  const request = url.protocol === 'https:' ? requestHttps : requestHttp;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        family,
        lookup: (_hostname, _options, callback) => callback(null, address, family),
        method: options.method ?? 'GET',
        headers: options.headers,
        signal: AbortSignal.timeout(10_000),
      },
      res => {
        const status = res.statusCode ?? 502;
        const contentType = res.headers['content-type'] ?? '';
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('error', reject);
        res.on('data', (part: Buffer) => {
          if (length + part.length > options.maxBytes) {
            if (options.truncate) {
              chunks.push(part.subarray(0, options.maxBytes - length));
              resolve({ status, contentType, bytes: Buffer.concat(chunks) });
            } else {
              reject(new Error('Outbound response exceeded the allowed size.'));
            }
            res.destroy();
            return;
          }
          chunks.push(part);
          length += part.length;
        });
        res.on('end', () => resolve({ status, contentType, bytes: Buffer.concat(chunks, length) }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}
