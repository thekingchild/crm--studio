import { randomUUID } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { routePath } from 'hono/route';

declare module 'hono' {
  interface ContextVariableMap {
    correlationId: string;
  }
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  requestId?: string;
  [key: string]: unknown;
}

export function writeStructuredLog(level: LogLevel, message: string, fields: Record<string, unknown> = {}, service = 'crm-studio/api'): void {
  const format = process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'json' : 'pretty');
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service,
    message,
    ...fields,
  };

  if (format === 'json') {
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    return;
  }

  if (process.env.NODE_ENV === 'test' && level === 'debug') return;
  const extras = Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
  const line = `[${service}] ${level.toUpperCase()} ${message}${extras}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function createStructuredRequestLogger(service = 'crm-studio/api') {
  return createMiddleware(async (c, next) => {
    const requestId = randomUUID();
    c.set('correlationId', requestId);
    c.header('X-Request-Id', requestId);
    const start = performance.now();
    await next();
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    const status = c.res.status;
    const level: LogLevel = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    if (process.env.LOG_FORMAT === 'json' || process.env.NODE_ENV === 'production') {
      writeStructuredLog(
        level,
        'http_request',
        {
          requestId,
          method: c.req.method,
          path: routePath(c) || '<unmatched>',
          status,
          durationMs,
          userAgent: c.req.header('user-agent') ?? null,
        },
        service,
      );
    }
  });
}
