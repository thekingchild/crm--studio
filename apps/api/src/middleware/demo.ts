import { RateLimiterMemory } from 'rate-limiter-flexible';
import { extractTrustedClientIp } from './security.js';
import { getCookie, deleteCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { Hono } from 'hono';
import { enterDemoSchema, switchDemoSchema, type DemoAccount, type AuthSessionPayload, type DemoSettings } from '@crm-studio/shared';
import type { AppDependencies } from '../app.js';
import type { AuthService } from '../services/auth-service.js';
import { createScenario } from '../services/demo-scenario.js';
import { generateOpaqueToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from './auth.js';

// Only forward explicitly supported local actions. The nested app also applies normal RBAC.
const reads = [
  /^public\/print-toolbar\.js$/,
  /^public\/(invoice|estimate|credit-note|proposal|contract)\/[A-Za-z0-9_-]{32}(\/(html|pdf))?$/,
  /^public\/invoice\/[A-Za-z0-9_-]{32}\/payments\/[a-f0-9-]+\/receipt(\/(html|pdf))?$/,
  /^billing\/documents\/(invoice|estimate|credit[_-]note)\/[a-f0-9-]+\/(html|pdf)$/,
  /^billing\/recurring\/[a-f0-9-]+\/invoices$/,
  /^payments\/[a-f0-9-]+\/receipt\/(html|pdf)$/,
  /^customers\/[a-f0-9-]+\/statement(\/(html|pdf))?$/,
  /^(proposal-templates|contract-templates|(proposals|contracts)(\/[a-f0-9-]+(\/pdf)?)?)$/,
  /^reports\/[a-z-]+\/export\.(html|pdf)$/,
  /^brokerage\/(debit-notes\/[A-Z0-9-]{1,32}|collections\/[a-f0-9-]+\/(receipt|notice)\.pdf|transfers\/[a-f0-9-]+\/advice\.pdf)$/,
  /^accounting\/journal-parties\/(customer|supplier)$/,
  /^document-activity\/(invoices|expenses|estimates|credit-notes|contracts|proposals)\/[a-f0-9-]+$/,
  /^(auth\/(me|profile|sessions)|record-access\/me|workspace\/bootstrap|members|search|finance-approvals)$/,
  /^(dashboard\/(layouts|summary|records|goals)|notifications\/(unread-count|inbox))$/,
  /^(sales\/[a-z-]+|leads\/pipeline|customer-groups|custom-fields|customers(\/[a-f0-9-]+)?)$/,
  /^(tasks\/[a-f0-9-]+\/comments|projects\/[a-f0-9-]+\/financials|time-entries)$/,
  /^billing\/(catalog|currencies|branding|numbering|taxes|plans|recurring|tax-rules|reminders|unbilled)$/,
  /^(invoices|estimates|credit-notes|payments|expenses)(\/[a-f0-9-]+)?$/,
  /^(expenses\/approvals|expense-categories|procurement|roles|logs\/activity)$/,
  /^payments\/(activity|gateways|offline-methods)$/,
  /^accounting\/(accounts|financial-years|assets|ledger|journals|period-lock|payment-mapping|postings\/pending|reports\/[a-z_]+)$/,
  /^(brokerage\/(policies|reports|delivery|setup|reconciliation)|reports\/[a-z_-]+(\/ledger)?)$/,
  /^(accounting|brokerage)\/statements(\/[a-f0-9-]+)?$/,
  /^accounting\/(payment-banks|journals\/[a-f0-9-]+|payment-postings\/[a-f0-9-]+|statements\/presets|settlements(\/totals)?)$/,
];
const creates = [
  /^accounting\/journals(\/[a-f0-9-]+\/(post|reverse))?$/,
  /^(customers(\/[a-f0-9-]+\/contacts)?|projects|tasks(\/[a-f0-9-]+\/(comments|subtasks))?)$/,
  /^(leads|time-entries|invoices|estimates|brokerage\/(policies|collections)|sales\/(deals|activities))$/,
  /^(teams|expenses|expense-categories|expenses\/[a-f0-9-]+\/status|procurement\/(suppliers|orders))$/,
  /^(payments\/manual|credit-notes(\/[a-f0-9-]+\/apply)?|accounting\/cash-forecast)$/,
];
function permitted(method: string, path: string) {
  if (/^reminders(\/[a-f0-9-]+(\/(void|unvoid|duplicate))?)?$/.test(path)) return true;
  if (method === 'GET') return reads.some(pattern => pattern.test(path));
  if (method === 'POST') return creates.some(pattern => pattern.test(path));
  if (method === 'PATCH') return /^(auth\/profile|(tasks|subtasks|projects|customers|leads|invoices|estimates|expenses|sales\/deals)\/[a-f0-9-]+)$/.test(path);
  return method === 'PUT' && path === 'dashboard/layouts';
}

type Copy = {
  account: DemoAccount;
  revision: string;
  expires: number;
  ready: ReturnType<typeof createScenario>;
  timer: NodeJS.Timeout;
  writes: number;
};

export function demoMiddleware(auth: AuthService, secure: boolean, build: (deps: AppDependencies) => Hono) {
  const admissions = new RateLimiterMemory({ points: 6, duration: 60 });
  const copies = new Map<string, Copy>();
  function drop(key: string) {
    clearTimeout(copies.get(key)?.timer);
    copies.delete(key);
  }
  function start(key: string, demo: DemoSettings, account: DemoAccount) {
    drop(key);
    const duration = demo.resetMinutes * 60000;
    const copy: Copy = {
      account,
      revision: demo.revision,
      expires: Date.now() + duration,
      writes: 0,
      ready: createScenario(build, demo.scenario),
      // A short grace period lets an open tab refresh after the deadline.
      // Requests check the deadline independently of the cleanup timer.
      timer: setTimeout(() => drop(key), duration + 90000).unref(),
    };
    copies.set(key, copy);
    return copy;
  }
  return createMiddleware(async (c, next) => {
    const method = c.req.method;
    const path = c.req.path.slice('/api/v1/'.length);
    const enter = method === 'POST' && path === 'auth/demo';
    const switching = method === 'POST' && path === 'auth/demo/switch';
    const cookie = getCookie(c, SESSION_COOKIE_NAME);
    const visitor = !!cookie && /^demo_[A-Za-z0-9_-]{43}$/.test(cookie);
    if (switching && !visitor) return c.json({ error: 'Start a demo first.' }, 403);
    if (!visitor && !enter) {
      await next();
      if (method === 'PUT' && path === 'auth/demo' && c.res.ok) for (const key of copies.keys()) drop(key);
      return;
    }
    if (visitor && method === 'POST' && path === 'auth/logout') {
      drop(cookie);
      deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
      return c.json({ ok: true });
    }
    if (['auth/status', 'auth/public-config', 'public/site-branding'].includes(path) && method === 'GET') return next();
    if (path === 'auth/login' && method === 'POST') {
      await next();
      if (c.res.ok && cookie) drop(cookie);
      return;
    }
    const expired = () => {
      deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
      return c.json({ error: 'The demo has ended. Sign in or start another demo.', code: 'SESSION_INVALID' }, 401);
    };
    const blocked = () => c.json({ error: 'This action is unavailable in a demo.', code: 'DEMO_RESTRICTED' }, 403);
    if (c.req.header('authorization') || c.req.header('x-api-key')) return blocked();
    if (enter && cookie && !visitor && (await auth.resolveStaffRequest(cookie))) return c.json({ error: 'Sign out before starting a demo.' }, 409);
    // Never accept a client-selected session identifier on entry.
    const key = visitor && (!enter || copies.has(cookie)) ? cookie : 'demo_' + generateOpaqueToken(32);
    if (!enter && !copies.has(key)) return expired();
    const { workspace } = await auth.getSetupStatus();
    let copy = copies.get(key);
    if (!enter && !copy) return expired();
    const demo = workspace?.demo;
    if (!demo || (copy && demo.revision !== copy.revision)) {
      drop(key);
      return enter ? blocked() : expired();
    }
    const me = method === 'GET' && path === 'auth/me';
    if (copy && Date.now() >= copy.expires && !me && !enter)
      return c.json({ error: 'The sample data has reset. Refresh to continue.', code: 'SESSION_INVALID' }, 409);
    if (!enter && !switching && !permitted(method, path)) return blocked();
    let account = copy?.account ?? 'staff';
    if (enter) {
      const input = enterDemoSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json({ error: 'Choose a demo account.' }, 400);
      account = input.data.account ?? account;
    }
    if (!copy || Date.now() >= copy.expires) {
      if (!copy) {
        try {
          await admissions.consume(extractTrustedClientIp(c) ?? 'local');
        } catch {
          return c.json({ error: 'Too many demos started. Try again in a minute.' }, 429);
        }
      }
      if (!copy && copies.size >= 24) return c.json({ error: 'All demo sessions are in use. Please try again later.' }, 429);
      copy = start(key, demo, account);
    }
    let instance;
    try {
      instance = await copy.ready;
    } catch {
      drop(key);
      return c.json({ error: 'Sample data could not be prepared. Please try again.' }, 503);
    }
    if (copies.get(key) !== copy) return expired();
    const write = !enter && method !== 'GET';
    if (write && ++copy.writes > 250) return c.json({ error: 'Demo edit limit reached. Start a new session to continue.' }, 429);
    const body = write ? await c.req.text() : undefined;
    if (body && Buffer.byteLength(body) > 16384) return c.json({ error: 'Demo edits are limited to 16 KB.' }, 413);
    if (switching) {
      const input = switchDemoSchema.safeParse(await c.req.json().catch(() => null));
      if (!input.success || input.data.workspaceId !== instance.workspaceId) return blocked();
      account = input.data.account;
    }
    const selectAccount = enter || switching;
    const publicRead = path.startsWith('public/');
    if (publicRead && path !== 'public/print-toolbar.js') {
      const rights = instance.permissions[account];
      const kind = path.split('/')[1];
      const required =
        kind === 'credit-note'
          ? 'credit_notes:read'
          : kind === 'proposal'
            ? 'proposals:read'
            : kind === 'contract'
              ? 'contracts:read'
              : kind === 'estimate'
                ? 'estimates:read'
                : 'invoices:read';
      if (!rights.includes(required) || (path.includes('/payments/') && !rights.includes('payments:read'))) return blocked();
    }
    // Keep rendering local. PDF links open the same print layout with the browser's Save as PDF option.
    const search = new URL(c.req.url).searchParams;
    const engagement = /^(proposals|contracts)\//.test(path);
    if (method === 'GET' && (path.endsWith('/pdf') || path.endsWith('/export.pdf')) && !(engagement && search.get('format') === 'html')) {
      search.set('autoprint', '1');
      if (engagement) search.set('format', 'html');
      return c.redirect('/api/v1/' + (engagement ? path : path.slice(0, -3) + 'html') + '?' + search.toString());
    }
    const route = selectAccount ? 'auth/me' : path + new URL(c.req.url).search;
    const result = await instance.app.request('/api/v1/' + route, {
      method: selectAccount ? 'GET' : method,
      body: selectAccount ? undefined : body,
      // A public token is its own credential. A bearer header here would trigger portal authorization.
      headers: publicRead ? {} : { authorization: 'Bearer ' + instance.tokens[account], 'content-type': 'application/json' },
    });
    if (result.ok && path.startsWith('brokerage/') && result.headers.get('content-type') === 'application/pdf') {
      // The sample brokerage renderer returns the authorized print template, without contacting Gotenberg.
      return new Response(result.body, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-modals",
        },
      });
    }
    if (!result.ok || !(me || selectAccount || path === 'auth/profile')) return result;
    const session = (await result.json()) as AuthSessionPayload;
    if (copies.get(key) !== copy) return expired();
    if (selectAccount) copy.account = account;
    session.workspace.accent = workspace.accent;
    session.demoVisitor = { scenario: demo.scenario, resetsAt: new Date(copy.expires).toISOString(), account };
    if (enter) setCookie(c, SESSION_COOKIE_NAME, key, { httpOnly: true, sameSite: 'Lax', secure, path: '/' });
    return c.json(session);
  });
}
