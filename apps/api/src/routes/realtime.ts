import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { createRequireAuth, extractSessionToken, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { inferRealtimeChannel, type RealtimeEventBus } from '../services/realtime-bus.js';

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

    const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
    if (!token) return;

    const session = await authService.resolveSession(token).catch(() => null);
    if (!session) {
      const apiKeyRes = await authService.resolveApiKeySession(token).catch(() => null);
      if (!apiKeyRes) return;
      bus.publish({
        workspaceId: apiKeyRes.session.workspace.id,
        channel,
        action: `${method} ${c.req.path}`,
        actorId: apiKeyRes.session.user.id,
        path: c.req.path,
      });
      return;
    }

    bus.publish({
      workspaceId: session.workspace.id,
      channel,
      action: `${method} ${c.req.path}`,
      actorId: session.user.id,
      path: c.req.path,
    });
  });
}

/**
 * Authenticated Server-Sent Events (SSE) endpoint (`GET /api/v1/events/stream`)
 * pushing workspace updates in real time to connected browser clients.
 */
export function createRealtimeRoutes(authService: AuthService, bus: RealtimeEventBus) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  router.use('/events/*', requireAuth);

  router.get('/events/stream', c => {
    const { workspace, user } = c.get('auth');
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (eventName: string, payload: unknown) => {
          try {
            controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
          } catch {
            /* stream already closed */
          }
        };

        send('connected', {
          workspaceId: workspace.id,
          userId: user.id,
          timestamp: new Date().toISOString(),
        });

        unsubscribe = bus.subscribe(workspace.id, evt => {
          send('update', evt);
        });

        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
          } catch {
            if (heartbeat) clearInterval(heartbeat);
          }
        }, 25_000);
      },
      cancel() {
        if (heartbeat) clearInterval(heartbeat);
        if (unsubscribe) unsubscribe();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  return router;
}
