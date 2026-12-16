import { purgeTaskCopies } from './taskCopy.js';
import { sessionChannel } from './device.js';
export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false && !['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()))
    throw new ApiClientError(0, 'OFFLINE', 'Reconnect before continuing.');
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? ((await res.json()) as Record<string, unknown>) : null;

  if (!res.ok) {
    if (
      typeof window !== 'undefined' &&
      path !== '/api/v1/auth/me' &&
      ['ENROLLMENT_REQUIRED', 'STAFF_NETWORK_DENIED', 'SESSION_INVALID'].includes(String(payload?.code))
    )
      window.dispatchEvent(new Event('staff-access-changed'));
    throw new ApiClientError(
      res.status,
      String(payload?.code ?? 'API_ERROR'),
      String(payload?.error ?? `Request failed (${res.status})`),
      payload?.fieldErrors as Record<string, string> | undefined,
    );
  }

  if (
    (/^\/api\/v1\/(portal\/)?auth\/(login|setup|demo(?:\/switch)?|google\/(token|totp)|magic-link\/verify|client-register)$/.test(path) &&
      init.method === 'POST') ||
    path === '/api/v1/portal/auth/logout'
  ) {
    if (!path.includes('/portal/')) purgeTaskCopies(true);
    sessionChannel?.postMessage(path.startsWith('/api/v1/portal/') ? 'portal' : 'staff');
  }
  return payload as T;
}
