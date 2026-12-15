import {
  accountingAccounts,
  accountingSettings,
  and,
  brokerageRevisions,
  brokerageBooks,
  brokerageEvents,
  brokerageDeliveries,
  offlinePaymentMethods,
  desc,
  eq,
  or,
  roles,
  sql,
  users,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import { eligibleBrokeragePermissions, readRecordPolicy, type BrokerageMember } from '@crm-studio/shared';
import type { AuthStore } from './auth-store.js';
import { DrizzleAccountingStore, type AccountingState, type AccountingStore } from './accounting-store.js';
import type { PaymentRepository } from './payment-repo.js';
import type { Book, Channel } from './brokerage-bank.js';
import { bankAccount } from './payment-mapping.js';

export type Revision = typeof brokerageRevisions.$inferSelect;
export type Staff = BrokerageMember & { roleKey: string };
export type Directory = { members: Staff[]; currency: string; timezone: string; accounts: { id: string; name: string }[] };
export type ClientEvent = typeof brokerageEvents.$inferSelect;
export type Delivery = typeof brokerageDeliveries.$inferSelect;
export interface BookRecords {
  book?: Book;
  events: ClientEvent[];
  deliveries: Delivery[];
  revisions: Revision[];
}
export interface BookTransaction {
  head?: Revision;
  prior?: Revision;
  directory: Directory;
  ledger: AccountingState;
  channels: Channel[];
  book?: Book;
  events: ClientEvent[];
  duplicateDocument: boolean;
  append?: Revision;
  post?: { event: ClientEvent; delivery?: Delivery };
}
type Lookup =
  | { requestId?: string; policyId?: never; evidenceHash?: never; document?: never }
  | { requestId: string; policyId: string; evidenceHash: string; document?: { id: string; version: number } };
type Change<T> = (tx: BookTransaction) => T;
export interface BrokerageStore {
  read(ws: string, limit: number): Promise<Revision[]>;
  directory(ws: string): Promise<Directory>;
  book(ws: string): Promise<Book | undefined>;
  transaction<T>(ws: string, lookup: Lookup, decide: Change<T>): Promise<T>;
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
  async book(ws: string) {
    return (await this.db.select().from(brokerageBooks).where(eq(brokerageBooks.workspaceId, ws)))[0];
  }

  transaction<T>(ws: string, lookup: Lookup, decide: Change<T>): Promise<T> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + ws},0))`);
      const store = new DrizzleBrokerageStore(tx);
      const { requestId, policyId, evidenceHash, document } = lookup;
      const [head] = await store.read(ws, 1);
      const [prior] = requestId
        ? await tx
            .select()
            .from(table)
            .where(and(eq(table.workspaceId, ws), eq(table.requestId, requestId)))
        : [];
      const book = await store.book(ws);
      const directory = await store.directory(ws, true);
      const channels = await tx
        .select({ bankName: offlinePaymentMethods.bankName, accountNumber: offlinePaymentMethods.accountNumber })
        .from(offlinePaymentMethods)
        .where(eq(offlinePaymentMethods.workspaceId, ws));
      const e = brokerageEvents;
      const events =
        policyId !== undefined
          ? await tx
              .select()
              .from(e)
              .where(and(eq(e.workspaceId, ws), or(eq(e.policyId, policyId), eq(e.requestId, requestId), eq(e.evidenceHash, evidenceHash))))
          : await tx
              .select()
              .from(e)
              .where(and(eq(e.workspaceId, ws), requestId ? eq(e.requestId, requestId) : undefined))
              .limit(1);
      if (!policyId && book && !events.length) {
        const [posted] = await tx.select().from(e).where(eq(e.workspaceId, ws)).limit(1);
        if (posted) events.push(posted);
      }
      const d = brokerageDeliveries;
      const duplicateDocument =
        !!document &&
        !!(
          await tx
            .select()
            .from(d)
            .where(and(eq(d.workspaceId, ws), eq(d.documentId, document.id), eq(d.version, document.version)))
        )[0];
      // Accounting writes run in a savepoint of this transaction. A later failure
      // rolls back even a successfully inserted office journal.
      const { result, change } = await new DrizzleAccountingStore(tx).change(
        ws,
        ledger => {
          const change: BookTransaction = { head, prior, directory, ledger, channels, book, events, duplicateDocument };
          return { result: decide(change), change };
        },
        'configuration',
      );
      if (change.book !== book) {
        if (book) await tx.delete(brokerageBooks).where(eq(brokerageBooks.workspaceId, ws));
        if (change.book) await tx.insert(brokerageBooks).values(change.book);
      }
      if (change.append) await tx.insert(table).values(change.append);
      if (change.post) {
        await tx.insert(e).values(change.post.event);
        if (change.post.delivery) await tx.insert(d).values(change.post.delivery);
      }
      return result;
    });
  }
}

export class MemoryBrokerageStore implements BrokerageStore {
  constructor(
    private auth: AuthStore,
    private ledger: AccountingStore,
    private payments?: Pick<PaymentRepository, 'listOfflineMethods'>,
  ) {}
  async read(ws: string, limit: number) {
    return structuredClone((await this.ledger.read(ws, 'configuration')).brokerage?.revisions.slice(0, limit) ?? []);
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
  async book(ws: string) {
    return (await this.ledger.read(ws, 'configuration')).brokerage?.book;
  }
  async transaction<T>(ws: string, lookup: Lookup, decide: Change<T>) {
    const directory = await this.directory(ws);
    const channels = (await this.payments?.listOfflineMethods(ws)) ?? [];
    return this.ledger.change(
      ws,
      ledger => {
        const current = ledger.brokerage ?? { revisions: [], events: [], deliveries: [] };
        const { book, events, deliveries, revisions } = current;
        const change: BookTransaction = {
          ledger,
          head: revisions[0],
          prior: revisions.find(r => r.requestId === lookup.requestId),
          directory: {
            ...directory,
            accounts: [...ledger.accounts.values()]
              .filter(a => ledger.settings?.currency === 'NGN' && bankAccount(ledger, a.id))
              .map(a => ({ id: a.id, name: a.number + ' · ' + a.name })),
          },
          channels,
          book,
          events,
          duplicateDocument: deliveries.some(d => d.documentId === lookup.document?.id && d.version === lookup.document.version),
        };
        const result = decide(change);
        // Replace immutable records in the staged ledger only after every check succeeds.
        if (change.append || change.post)
          ledger.brokerage = {
            book: change.book,
            revisions: change.append ? [change.append, ...revisions] : revisions,
            events: change.post ? [change.post.event, ...events] : events,
            deliveries: change.post?.delivery ? [change.post.delivery, ...deliveries] : deliveries,
          };
        return result;
      },
      'configuration',
    );
  }
  archive(ws: string) {
    return this.ledger.read(ws);
  }
  restore(ws: string, rows: Revision[], financial?: Pick<AccountingState, 'settings' | 'accounts' | 'journals' | 'brokerage'>) {
    return this.ledger.change(ws, state => {
      if (financial) Object.assign(state, financial);
      state.brokerage = { events: [], deliveries: [], ...financial?.brokerage, revisions: rows.sort((a, b) => b.revision - a.revision) };
    });
  }
}
