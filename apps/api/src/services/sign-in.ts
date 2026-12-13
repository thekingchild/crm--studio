import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createMiddleware } from 'hono/factory';
import { networkRange, signInPolicySchema, type SignInDirectory, type SignInDraft, type SignInPolicy, type StaffSignIn } from '@crm-studio/shared';

type Connection = SignInDirectory['connection'];
const connections = new AsyncLocalStorage<Connection>();
export function connection(): Connection {
  return connections.getStore() ?? { source: null, peer: null, address: null, problem: 'The server could not determine the connecting address.' };
}

function normalized(ip?: string) {
  if (!ip || ip.includes('%') || !isIP(ip)) return null;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return mapped?.[1] ?? ip;
}
function matches(address: string, ranges: string[]) {
  const list = new BlockList();
  for (const range of ranges) {
    const [ip, bits] = range.split('/');
    list.addSubnet(ip!, Number(bits), isIP(ip!) === 4 ? 'ipv4' : 'ipv6');
  }
  return list.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}

// Never infer trust from forwarding headers. Only a configured socket peer may supply X-Real-IP.
export function inspectConnection(remote: string | undefined, real: string | undefined, forwarded: boolean, trusted?: string): Connection {
  const peer = normalized(remote);
  const unknown = (problem: string): Connection => ({ peer, source: null, address: null, problem });
  if (!peer) return unknown('The server could not determine the socket address.');
  if (!trusted?.trim()) {
    if (real !== undefined || forwarded) return unknown('Forwarding headers detected. Configure STAFF_TRUSTED_PROXIES on the API server.');
    return { peer, source: 'direct', address: peer, problem: null };
  }
  const proxies = trusted.split(',').map(s => s.trim());
  if (!proxies.every(p => networkRange.safeParse(p).success)) return unknown('Invalid proxy CIDR configuration.');
  if (!matches(peer, proxies)) return unknown('The connecting peer is outside the configured proxy ranges.');
  const address = normalized(real?.trim());
  if (!address || matches(address, proxies)) return unknown('The proxy must overwrite X-Real-IP with a single client address outside the proxy ranges.');
  return { peer, source: 'proxy', address, problem: null };
}
export function staffConnection(trusted?: string) {
  return createMiddleware(async (c, next) => {
    let remote: string | undefined;
    try {
      remote = getConnInfo(c).remote.address;
    } catch {
      /* In-process requests may have no network transport. */
    }
    const info = inspectConnection(
      remote,
      c.req.header('x-real-ip'),
      !!(c.req.header('x-forwarded-for') || c.req.header('forwarded') || c.req.header('x-forwarded-proto')),
      trusted,
    );
    return connections.run(info, next);
  });
}

export function emptySignInPolicy(revision = 0): SignInPolicy {
  return { revision, deadlines: {}, networks: [], source: null };
}
export function readSignIn(settings: Record<string, unknown> | null): SignInPolicy {
  return settings?.staffSignIn === undefined ? emptySignInPolicy() : signInPolicySchema.parse(settings.staffSignIn);
}
export function allowedNetwork(policy: SignInPolicy, client = connection()) {
  return !policy.networks.length || (!!client.address && !!client.source && policy.source === client.source && matches(client.address, policy.networks));
}
export function enrollment(policy: SignInPolicy, roleId: string, enabled: boolean): StaffSignIn | undefined {
  const deadline = policy.deadlines[roleId];
  return deadline ? { deadline, enrollmentRequired: !enabled && Date.parse(deadline) <= Date.now() } : undefined;
}

export function planPolicy(directory: SignInDirectory, draft: SignInDraft, now: number) {
  const { members, policy, connection: client } = directory;
  const deadlines: Record<string, string> = {};
  for (const id of draft.roleIds) {
    // Editing another role or the network must never restart a running grace period.
    deadlines[id] = policy.deadlines[id] ?? new Date(now + draft.graceDays * 86400000).toISOString();
  }
  const candidate: SignInPolicy = { revision: policy.revision + 1, deadlines, networks: draft.networks, source: draft.networks.length ? client.source : null };
  const affected = members.filter(m => deadlines[m.roleId]);
  const unenrolled = affected.filter(m => !m.enrolled);
  const problems: string[] = [];
  if (!allowedNetwork(candidate, client)) problems.push(client.problem ?? 'The network list would block your current connection.');
  if (unenrolled.some(m => m.owner)) problems.push('Enroll all owners in two-factor authentication before requiring it for their role.');
  return {
    candidate,
    impact: {
      deadlines,
      affected: affected.length,
      unenrolled: unenrolled.length,
      blocked: unenrolled.filter(m => Date.parse(deadlines[m.roleId]!) <= Date.now()).length,
      problems,
    },
  };
}

// Proofs are short-lived, purpose separated and bound to the owner and policy revision.
export function signProof(key: string, purpose: 'preview' | 'rehearsal', data: unknown, issuedAt = Date.now()) {
  const mac = createHmac('sha256', key)
    .update(JSON.stringify(['staff-sign-in', purpose, issuedAt, data]))
    .digest('hex');
  return issuedAt + '.' + mac;
}
export function verifyProof(key: string, purpose: 'preview' | 'rehearsal', data: unknown, proof: string) {
  const at = Number(proof.split('.')[0]);
  if (!Number.isSafeInteger(at) || at > Date.now() || Date.now() - at > 900000) return null;
  const expected = Buffer.from(signProof(key, purpose, data, at));
  const input = Buffer.from(proof);
  return input.length === expected.length && timingSafeEqual(input, expected) ? at : null;
}
