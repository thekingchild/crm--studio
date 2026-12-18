import { createMiddleware } from 'hono/factory';
import { isBrokerageControl, mappedRole } from '@crm-studio/shared';
import type { AuthContextVariables } from '../middleware/auth.js';
import type { AccountingState, AccountingStore } from './accounting-store.js';

export function validDocumentAccount(state: AccountingState, id: string, kind: 'income' | 'expense') {
  const row = state.accounts.get(id);
  return (
    !!row &&
    !row.isGroup &&
    !row.archived &&
    !row.systemKey &&
    !isBrokerageControl(row.systemKey) &&
    row.accountClass === kind &&
    (!row.currency || row.currency === state.settings?.currency) &&
    !mappedRole(state.settings?.channelMap, id)
  );
}
export function documentPostingGuard(store: AccountingStore) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const path = c.req.path;
    const route = /^\/api\/v1\/(invoices|credit-notes|expenses|billing\/recurring)(?:\/[^/]+)?\/?$/.exec(path);
    if (!route || !['POST', 'PATCH'].includes(c.req.method)) return next();
    const auth = c.get('requestIdentity')?.session;
    if (!auth) return next();
    const data = await c.req.json().catch(() => null);
    if (!data || data.postingAccountId === undefined) return next();
    const role = auth.user.role;
    if (
      role.key !== 'owner' &&
      !(role.permissions.includes('accounting:read') && (role.permissions.includes('accounting:post') || role.permissions.includes('accounting:accounts')))
    )
      return c.json({ error: 'Accounting read and posting or chart permissions are required.' }, 403);
    const kind = route[1] === 'expenses' ? 'expense' : 'income';
    if (data.postingAccountId !== null && !validDocumentAccount(await store.read(auth.workspace.id, 'configuration'), data.postingAccountId, kind))
      return c.json({ error: 'Choose an active, unreserved ' + kind + ' account in the workspace currency.' }, 400);
    return next();
  });
}
