import { accountingAccounts, accountingSettings, and, brokerageRevisions, desc, eq, roles, sql, users, workspaces, type DbClient } from '@crm-studio/db';
import { eligibleBrokeragePermissions, readRecordPolicy, type BrokerageMember } from '@crm-studio/shared';
import type { AuthStore } from './auth-store.js';
import type { AccountingStore } from './accounting-store.js';
import { bankAccount } from './payment-mapping.js';

export type Revision = typeof brokerageRevisions.$inferSelect;
export type Staff = BrokerageMember & { roleKey: string };
export type Directory = { members: Staff[]; currency: string; timezone: string; accounts: { id: string; name: string }[] };
type Change = (latest: Revision | undefined, previous: Revision | undefined, directory: Directory) => Revision;
export interface BrokerageStore {
  read(ws: string, limit: number): Promise<Revision[]>;
  directory(ws: string): Promise<Directory>;
  change(ws: string, requestId: string, decide: Change): Promise<Revision>;
}

function choices(
  workspace: Pick<typeof workspaces.$inferSelect, 'defaultCurrency' | 'timezone' | 'settingsJson'>,
  state: Parameters<typeof bankAccount>[0],
  staff: (Omit<Staff, 'eligible'> & { permissions: string[] })[],
): Directory {
  // SEC02 restricted roles only have access to the supported CRM operations.
  const { rules } = readRecordPolicy(workspace.settingsJson);
  const members = staff
    .filter(m => m.roleKey === 'owner' || !rules[m.roleId])
    .map(({ permissions, ...m }) => ({ ...m, eligible: eligibleBrokeragePermissions(m.roleKey, permissions) }));
  const accounts = [...state.accounts.values()]
    .filter(a => state.settings?.currency === 'NGN' && bankAccount(state, a.id))
    .map(a => ({ id: a.id, name: a.number + ' · ' + a.name }));
  return { currency: state.settings?.currency ?? workspace.defaultCurrency, timezone: workspace.timezone, accounts, members };
}

const table = brokerageRevisions;
export class DrizzleBrokerageStore implements BrokerageStore {
  constructor(private db: DbClient) {}
  read(ws: string, limit: number) {
    return this.db.select().from(table).where(eq(table.workspaceId, ws)).orderBy(desc(table.revision)).limit(limit);
  }
  async directory(ws: string, lock = false) {
    const staff = this.db
      .select({ id: users.id, name: users.name, roleId: roles.id, role: roles.name, roleKey: roles.key, permissions: roles.permissions })
      .from(users)
      .innerJoin(roles, and(eq(roles.id, users.roleId), eq(roles.workspaceId, users.workspaceId)))
      .where(and(eq(users.workspaceId, ws), eq(users.status, 'active')))
      .orderBy(users.id);
    const [members, accounts, [settings], [workspace]] = await Promise.all([
      lock ? staff.for('share') : staff,
      this.db.select().from(accountingAccounts).where(eq(accountingAccounts.workspaceId, ws)),
      this.db.select().from(accountingSettings).where(eq(accountingSettings.workspaceId, ws)),
      this.db
        .select({ defaultCurrency: workspaces.defaultCurrency, timezone: workspaces.timezone, settingsJson: workspaces.settingsJson })
        .from(workspaces)
        .where(eq(workspaces.id, ws)),
    ]);
    if (!workspace) throw new Error('Workspace unavailable');
    return choices(workspace, { settings: settings ?? null, accounts: new Map(accounts.map(a => [a.id, a])) }, members);
  }
  change(ws: string, requestId: string, decide: Change) {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + ws},0))`);
      const store = new DrizzleBrokerageStore(tx);
      const [head] = await store.read(ws, 1);
      const [prior] = await tx
        .select()
        .from(table)
        .where(and(eq(table.workspaceId, ws), eq(table.requestId, requestId)));
      const result = decide(head, prior, await store.directory(ws, true));
      if (!prior) await tx.insert(table).values(result);
      return result;
    });
  }
}

export class MemoryBrokerageStore implements BrokerageStore {
  private rows = new Map<string, Revision[]>();
  constructor(
    private auth: AuthStore,
    private ledger: AccountingStore,
  ) {}
  async read(ws: string, limit: number) {
    return structuredClone((this.rows.get(ws) ?? []).slice(0, limit));
  }
  async directory(ws: string) {
    const [workspace, staff, roles, state] = await Promise.all([
      this.auth.getWorkspaceById(ws),
      this.auth.listUsers(ws),
      this.auth.listRoles(ws),
      this.ledger.read(ws, 'configuration'),
    ]);
    if (!workspace) throw new Error('Workspace unavailable');
    return choices(
      workspace,
      state,
      staff.flatMap(user => {
        const role = roles.find(r => r.id === user.roleId);
        return role && user.status === 'active'
          ? [{ id: user.id, name: user.name, roleId: role.id, role: role.name, roleKey: role.key, permissions: role.permissions }]
          : [];
      }),
    );
  }
  async change(ws: string, requestId: string, decide: Change) {
    const directory = await this.directory(ws);
    // No await between reading the current revision, validation and publication.
    const rows = this.rows.get(ws) ?? [];
    const prior = rows.find(r => r.requestId === requestId);
    const result = decide(rows[0], prior, directory);
    if (!prior) this.rows.set(ws, [result, ...rows]);
    return result;
  }
  restore(ws: string, rows: Revision[]) {
    this.rows.set(
      ws,
      rows.sort((a, b) => b.revision - a.revision),
    );
  }
}
