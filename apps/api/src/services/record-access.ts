import { AsyncLocalStorage } from 'node:async_hooks';
import { createMiddleware } from 'hono/factory';
import { getCookie } from 'hono/cookie';
import { customerPolicyFields, dealPolicyFields, type CustomerDto, type Opportunity, type RoleAccess, type SalesEntry } from '@crm-studio/shared';
import { type AuthContextVariables, extractSessionToken, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import type { AuthService } from './auth-service.js';
import type { PmStore } from './pm-store.js';
import type { CrmStore } from './crm-store.js';

export interface RecordAccess {
  workspaceId: string;
  userId: string;
  rule: RoleAccess;
  customerOwners: Set<string> | null;
  dealOwners: Set<string> | null;
}

// Scope is per request, including nested stores inside sales transactions.
const context = new AsyncLocalStorage<RecordAccess>();
export function recordAccess(ws?: string) {
  const access = context.getStore();
  if (access && ws && access.workspaceId !== ws) throw new Error('Record access workspace mismatch');
  return access;
}

export function allowsOwner(owners: Set<string> | null | undefined, id?: string | null) {
  return !owners || (!!id && owners.has(id));
}

export function maskCustomer(customer: CustomerDto) {
  const access = recordAccess();
  if (!access) return customer;
  const row = { ...customer };
  for (const field of customerPolicyFields) if (access.rule.fields[field] === 'hidden') Reflect.deleteProperty(row, field);
  // Linked contact records and project counts are outside the pilot.
  delete row.contactEmails;
  delete row.contactNames;
  row.projectCount = 0;
  row.contactCount = 0;
  return row;
}

export function maskDeal(deal: Opportunity) {
  const access = recordAccess();
  if (!access) return deal;
  const row = { ...deal };
  for (const field of dealPolicyFields) if (access.rule.fields[field] === 'hidden') Reflect.deleteProperty(row, field);
  return row;
}

export function deniedFields(body: unknown) {
  const access = recordAccess();
  return (
    !!access && !!body && typeof body === 'object' && (Object.hasOwn(body, 'ownerId') || Object.keys(access.rule.fields).some(k => Object.hasOwn(body, k)))
  );
}

export async function scopedSales(store: CrmStore, ws: string, entries: SalesEntry[]) {
  const access = recordAccess(ws);
  if (!access) return entries;
  if (!entries.some(r => r.kind === 'deal' || r.kind === 'merge')) return [];
  const visible = new Set((await store.listCustomers(ws)).map(c => c.id));
  const linked = entries.some(r => r.kind === 'deal' && r.deal.leadId)
    ? new Map((await store.getPipelineBootstrap(ws)).leads.map(l => [l.id, l.convertedCustomerId]))
    : undefined;
  return entries.filter(row => {
    if (row.kind !== 'deal') return row.kind === 'merge' && visible.has(row.duplicateId);
    const d = row.deal;
    const id = d.customerId ?? (d.leadId && linked?.get(d.leadId));
    return allowsOwner(access.dealOwners, d.ownerId) && (!id || visible.has(id));
  });
}

// Mixed-resource routes cannot safely return their workspace-wide projections to a pilot role.
function supported(path: string, method: string) {
  if (/^\/api\/v1\/(media|reminders|auth\/connections)(\/|$)/.test(path)) return true;
  if (path === '/mcp' || path === '/mcp/') return true;
  const route = path.slice('/api/v1/'.length);
  if (/^auth\/(me|profile|login|logout|status|change-password|sessions|2fa)(\/|$)/.test(route)) return true;
  if (method === 'GET')
    return /^(customers(\/[\da-f-]+)?|customer-groups|custom-fields|data\/export\/customers|workspace\/bootstrap|search|dashboard\/summary|events\/stream|sales\/overview|leads\/pipeline|record-access\/me)$/i.test(
      route,
    );
  if (method === 'POST') return ['customers', 'sales/deals'].includes(route);
  if (method === 'PATCH') return /^(customers|sales\/deals)\/[\da-f-]+$/i.test(route);
  return false;
}

export function recordAccessMiddleware(auth: AuthService, pm: PmStore) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    // Public links and portal sessions have their own credentials and permissions.
    if (/^\/api\/v1\/(public|portal)\//.test(c.req.path)) return next();
    const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'), c.req.header('x-api-key'));
    if (!token) return next();
    const identity =
      token.startsWith('crm_live_') || (c.req.path === '/mcp' && token.startsWith('crm_mcp_'))
        ? await auth.resolveApiKeySession(token)
        : await auth.resolveStaffRequest(token);
    c.set('requestIdentity', identity);
    if (!identity || !identity.roleId) return next();
    // Apply staff restrictions before any cached response, including for owners and CRM-only roles.
    if ('networkDenied' in identity) {
      const path = c.req.path;
      if (/^\/api\/v1\/auth\/(status|logout|login|google|public-config|forgot-password|reset-password|client-register)(\/|$)/.test(path)) return next();
      if (identity.networkDenied) {
        await auth.logout(token);
        return c.json({ error: 'Staff session ended because this network is not permitted.', code: 'STAFF_NETWORK_DENIED' }, 401);
      }
      if (
        identity.session.signIn?.enrollmentRequired &&
        !(path === '/api/v1/auth/me' && c.req.method === 'GET') &&
        !(c.req.method === 'POST' && ['/api/v1/auth/2fa/setup', '/api/v1/auth/2fa/confirm'].includes(path))
      ) {
        return c.json({ error: 'Set up an authenticator to continue.', code: 'ENROLLMENT_REQUIRED' }, 403);
      }
    }
    const {
      session: {
        user,
        workspace: { id: ws },
      },
      policy,
      roleId,
    } = identity;
    const rule = policy.rules[roleId];
    if (!rule || user.role.key === 'owner') return next();
    if (!supported(c.req.path, c.req.method)) return c.json({ error: 'This operation is outside your CRM record access.', code: 'RECORD_ACCESS_DENIED' }, 403);
    const shared = new Set([user.id]);
    if (rule.customers === 'team' || rule.opportunities === 'team') {
      for (const team of await pm.listTeamsForUser(ws, user.id)) {
        if (team.isMember) for (const id of await pm.teamMemberIds(ws, team.id)) shared.add(id);
      }
    }
    const department = new Set([user.id]);
    for (const [id, name] of Object.entries(policy.departments)) if (name === policy.departments[user.id]) department.add(id);
    const owners = { all: null, own: new Set([user.id]), team: shared, department };
    c.header('Cache-Control', 'no-store');
    return context.run({ workspaceId: ws, userId: user.id, rule, customerOwners: owners[rule.customers], dealOwners: owners[rule.opportunities] }, next);
  });
}
