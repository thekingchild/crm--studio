import { WORKER_HEARTBEAT_INTERVAL_MS, type HealthStatus, type SystemHealthDto } from '@crm-studio/shared';

export async function boundedCheck<T>(check: () => Promise<T>, fallback: T, timeoutMs = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      check(),
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

type Dependency = { ok: boolean; configured?: boolean };
type Dependencies = Record<'postgres' | 'redis' | 'storage' | 'gotenberg', Dependency>;

export function systemHealth(
  deps: Dependencies,
  heartbeat: string | null | undefined,
  mail: { enabled: boolean; sentAt: string | null } | null,
  now = Date.now(),
): SystemHealthDto {
  const checkedAt = new Date(now).toISOString();
  const probe = ({ configured, ok }: Dependency) => ({
    status: (configured === false ? 'unconfigured' : ok ? 'healthy' : 'degraded') as HealthStatus,
    observedAt: checkedAt,
  });
  const lastBeat = Date.parse(heartbeat ?? '');
  const seen = Number.isFinite(lastBeat) && lastBeat <= now + WORKER_HEARTBEAT_INTERVAL_MS;
  function workerStatus(): HealthStatus {
    if (deps.redis.configured === false) return 'unconfigured';
    if (!deps.redis.ok || heartbeat === undefined) return 'unknown';
    if (heartbeat === null) return 'degraded';
    if (!seen) return 'unknown';
    return now - lastBeat > 3 * WORKER_HEARTBEAT_INTERVAL_MS ? 'stale' : 'healthy';
  }
  function emailStatus(): HealthStatus {
    if (!mail) return 'unknown';
    if (!mail.enabled) return 'unconfigured';
    if (!mail.sentAt || !Number.isFinite(Date.parse(mail.sentAt))) return 'unknown';
    return now - Date.parse(mail.sentAt) > 86_400_000 ? 'stale' : 'healthy';
  }
  return {
    checkedAt,
    services: {
      postgres: probe(deps.postgres),
      redis: probe(deps.redis),
      storage: probe(deps.storage),
      gotenberg: probe(deps.gotenberg),
      worker: { status: workerStatus(), observedAt: seen ? new Date(lastBeat).toISOString() : null },
      email: { status: emailStatus(), observedAt: mail?.sentAt ?? null },
    },
  };
}
