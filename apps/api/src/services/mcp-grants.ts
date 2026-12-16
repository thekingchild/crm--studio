import { and, eq, gt, lte, mcpGrants, type DbClient } from '@crm-studio/db';
import { sha256Hex } from '../lib/crypto.js';
import { PERMISSIONS } from '@crm-studio/shared';
type Grant = typeof mcpGrants.$inferSelect;
export interface GrantStore {
  issue(row: Grant): Promise<void>;
  exchange(hash: string): Promise<Grant | undefined>;
  rotate(row: Grant, next: Grant): Promise<boolean>;
  access(hash: string): Promise<Grant | undefined>;
  list(ws: string, user: string): Promise<Grant[]>;
  revoke(ws: string, user: string, id: string): Promise<boolean>;
}
export class MemoryGrantStore implements GrantStore {
  private rows = new Map<string, Grant>();
  async issue(row: Grant) {
    for (const r of this.rows.values()) if (r.expiresAt <= new Date()) this.rows.delete(r.id);
    this.rows.set(row.id, row);
  }
  async exchange(hash: string) {
    return [...this.rows.values()].find(r => r.exchangeHash === hash && r.expiresAt > new Date());
  }
  async rotate(row: Grant, next: Grant) {
    if (this.rows.get(row.id) !== row || row.expiresAt <= new Date()) return false;
    this.rows.set(row.id, next);
    return true;
  }
  async access(hash: string) {
    return [...this.rows.values()].find(r => r.accessHash === hash && r.accessUntil && r.accessUntil > new Date() && r.expiresAt > new Date());
  }
  async list(ws: string, user: string) {
    return [...this.rows.values()].filter(r => r.workspaceId === ws && r.userId === user && r.expiresAt > new Date());
  }
  async revoke(ws: string, user: string, id: string) {
    const r = this.rows.get(id);
    return r?.workspaceId === ws && r.userId === user && this.rows.delete(id);
  }
}
export class DrizzleGrantStore implements GrantStore {
  constructor(private db: DbClient) {}
  async issue(row: Grant) {
    await this.db.delete(mcpGrants).where(lte(mcpGrants.expiresAt, new Date()));
    await this.db.insert(mcpGrants).values(row);
  }
  async exchange(hash: string) {
    return (
      await this.db
        .select()
        .from(mcpGrants)
        .where(and(eq(mcpGrants.exchangeHash, hash), gt(mcpGrants.expiresAt, new Date())))
    )[0];
  }
  async rotate(row: Grant, next: Grant) {
    const { exchangeHash, accessHash, accessUntil, expiresAt } = next;
    return !!(
      await this.db
        .update(mcpGrants)
        .set({ exchangeHash, accessHash, accessUntil, expiresAt })
        .where(
          and(
            eq(mcpGrants.workspaceId, row.workspaceId),
            eq(mcpGrants.id, row.id),
            eq(mcpGrants.exchangeHash, row.exchangeHash),
            gt(mcpGrants.expiresAt, new Date()),
          ),
        )
        .returning({ id: mcpGrants.id })
    ).length;
  }
  async access(hash: string) {
    return (
      await this.db
        .select()
        .from(mcpGrants)
        .where(and(eq(mcpGrants.accessHash, hash), gt(mcpGrants.accessUntil, new Date()), gt(mcpGrants.expiresAt, new Date())))
    )[0];
  }
  list(ws: string, user: string) {
    return this.db
      .select()
      .from(mcpGrants)
      .where(and(eq(mcpGrants.workspaceId, ws), eq(mcpGrants.userId, user), gt(mcpGrants.expiresAt, new Date())));
  }
  async revoke(ws: string, user: string, id: string) {
    return !!(
      await this.db
        .delete(mcpGrants)
        .where(and(eq(mcpGrants.workspaceId, ws), eq(mcpGrants.userId, user), eq(mcpGrants.id, id)))
        .returning({ id: mcpGrants.id })
    ).length;
  }
}
export async function resolveGrant(store: GrantStore, token: string) {
  const row = await store.access(sha256Hex(token));
  return row
    ? {
        id: row.id,
        createdById: row.userId,
        workspaceId: row.workspaceId,
        name: row.name,
        keyPrefix: 'crm_mcp_',
        scopes: PERMISSIONS.filter(p => row.scopes.includes(p)),
        rateLimitPerMin: 120,
      }
    : null;
}
