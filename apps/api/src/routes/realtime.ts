import { recordAccess } from '../services/record-access.js';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { streamSSE } from 'hono/streaming';
import { hasPermission } from '@crm-studio/shared';
import { createRequireAuth, extractSessionToken, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { inferRealtimeChannel, type RealtimeWorkspaceEvent, type RealtimeEventBus } from '../services/realtime-bus.js';

/**
 * Middleware that automatically publishes workspace-scoped real-time SSE invalidation events
 * whenever an authenticated API mutation (POST/PUT/PATCH/DELETE) succeeds (2xx).
 */
export function createRealtimeBroadcastMiddleware(authService: AuthService, bus: RealtimeEventBus) {
  return createMiddleware(async (c, next) => {
    await next();
    const method = c.req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;
    if (c.res.status < 200 || c.res.status >= 300) return;

    const channel = inferRealtimeChannel(c.req.path);
    if (!channel) return;
    // A workspace-wide refresh signal must not reveal private report IDs.
    const accessChange = /^\/api\/v1\/(roles|record-access|members|teams)(\/|$)/.test(c.req.path);
    const path = accessChange ? '/api/v1/record-access' : channel === 'dashboard' ? '/api/v1/dashboard' : c.req.path;

    const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'), c.req.header('x-api-key'));
    if (!token) return;

    if (token.startsWith('crm_live_')) {
      const apiKeyRes = await authService.resolveApiKeySession(token).catch(() => null);
      if (!apiKeyRes) return;
      bus.publish({
        workspaceId: apiKeyRes.session.workspace.id,
        channel,
        action: `${method} ${path}`,
        actorId: apiKeyRes.session.user.id,
        path,
      });
      return;
    }

    const session = await authService.resolveSession(token).catch(() => null);
    if (!session) return;

    bus.publish({
      workspaceId: session.workspace.id,
      channel,
      action: `${method} ${path}`,
      actorId: session.user.id,
      path,
    });
  });
}

/**
 * Authenticated Server-Sent Events (SSE) endpoint (`GET /api/v1/events/stream`)
 * using Hono's standard `streamSSE` helper with `Last-Event-ID` reconnect replay and abort cleanup.
 */
export function createRealtimeRoutes(authService: AuthService, bus: RealtimeEventBus) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  router.use('/events/*', requireAuth);

  router.get('/events/stream', c => {
    const { workspace, user } = c.get('auth');
    const canReadTickets = user.role.key === 'owner' || hasPermission(user.role.permissions, 'tickets:read');
    const restricted = !!recordAccess();
    const safeEvent = (event: RealtimeWorkspaceEvent) => {
      const accessChange = event.path === '/api/v1/record-access';
      return accessChange || event.channel === 'crm' || restricted
        ? { ...event, action: 'refresh', path: accessChange ? event.path : '/api/v1/' + event.channel, actorId: null }
        : event;
    };
    const lastEventId = c.req.header('last-event-id')?.trim() || c.req.query('lastEventId')?.trim() || '';

    c.header('X-Accel-Buffering', 'no');
    c.header('Cache-Control', 'no-cache, no-transform');

    return streamSSE(c, async stream => {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      };

      stream.onAbort(cleanup);

      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({
          workspaceId: workspace.id,
          userId: user.id,
          timestamp: new Date().toISOString(),
        }),
      });

      // Replay any missed events when the client reconnects with Last-Event-ID
      if (lastEventId) {
        for (const missed of bus.getEventsSince(workspace.id, lastEventId)) {
          if (closed) break;
          if (missed.channel === 'helpdesk' && !canReadTickets) continue;
          await stream.writeSSE({
            id: missed.id,
            event: 'update',
            data: JSON.stringify(safeEvent(missed)),
          });
        }
      }

      unsubscribe = bus.subscribe(workspace.id, evt => {
        if (closed || (evt.channel === 'helpdesk' && !canReadTickets)) return;
        void stream
          .writeSSE({
            id: evt.id,
            event: 'update',
            data: JSON.stringify(safeEvent(evt)),
          })
          .catch(cleanup);
      });

      heartbeat = setInterval(() => {
        if (closed) return;
        void stream.writeln(`: ping ${Date.now()}`).catch(cleanup);
      }, 25_000);

      // Keep the SSE stream alive until the client disconnects
      await new Promise<void>(resolve => {
        stream.onAbort(() => {
          cleanup();
          resolve();
        });
      });
    });
  });

  return router;
}
