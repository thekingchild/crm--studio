import {
  accountingAccounts,
  accountingSettings,
  and,
  brokerageRevisions,
  brokerageRecords,
  customers,
  contacts,
  brokerageBooks,
  brokerageEvents,
  brokerageDeliveries,
  brokerageOutbox,
  brokerageCollections,
  brokerageCommissions,
  brokerageTransfers,
  brokerageCorrections,
  bankStatements,
  brokerageStatements,
  accountingJournals,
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
import type { MemoryCrmStore } from './crm-store.js';
import type { AuthStore } from './auth-store.js';
import { DrizzleAccountingStore, type AccountingState, type AccountingStore } from './accounting-store.js';
import type { PaymentRepository } from './payment-repo.js';
import type { Book, Channel } from './brokerage-bank.js';
import { BrokerageError } from './brokerage-error.js';
import { bankAccount } from './payment-mapping.js';

export type Revision = typeof brokerageRevisions.$inferSelect;
export type Staff = BrokerageMember & { roleKey: string; accounting: boolean; services: boolean };
export type Directory = { brandColor: string; members: Staff[]; currency: string; timezone: string; accounts: { id: string; name: string }[] };
export type ClientEvent = typeof brokerageEvents.$inferSelect;
export type OutboxRow = typeof brokerageOutbox.$inferSelect;
export type Delivery = typeof brokerageDeliveries.$inferSelect;
export type CorrectionRecord = typeof brokerageCorrections.$inferSelect;
export type TransferRecord = typeof brokerageTransfers.$inferSelect;
export type CommissionRecord = typeof brokerageCommissions.$inferSelect;
export type CollectionRecord = typeof brokerageCollections.$inferSelect;
export type PolicyRecord = typeof brokerageRecords.$inferSelect;
export type PolicyDirectory = {
  customers: Pick<typeof customers.$inferSelect, 'id' | 'companyName' | 'ownerId' | 'status' | 'currency'>[];
  contacts: Pick<
    typeof contacts.$inferSelect,
    'id' | 'customerId' | 'firstName' | 'lastName' | 'email' | 'whatsappPhone' | 'portalEnabled' | 'emailOptIn' | 'whatsappOptIn' | 'whatsappConsentAt'
  >[];
};
export type ClientBatch = typeof brokerageStatements.$inferSelect;
export interface BookRecords {
  outbox?: OutboxRow[];
  batches?: ClientBatch[];
  records?: PolicyRecord[];
  collections?: CollectionRecord[];
  corrections?: CorrectionRecord[];
  transfers?: TransferRecord[];
  commissions?: CommissionRecord[];
  book?: Book;
  events: ClientEvent[];
  deliveries: Delivery[];
  revisions: Revision[];
}
export interface BookTransaction {
  outbox: OutboxRow[];
  pending: Delivery[];
  enqueue?: OutboxRow[];
  head?: Revision;
  prior?: Revision;
  directory: Directory;
  ledger: AccountingState;
  channels: Channel[];
  book?: Book;
  events: ClientEvent[];
  records: PolicyRecord[];
  collections: CollectionRecord[];
  appendCollection?: CollectionRecord;
  corrections: CorrectionRecord[];
  appendCorrection?: CorrectionRecord;
  matched: Set<string>;
  batches: ClientBatch[];
  batchWrite?: ClientBatch;
  officeStatements: (typeof bankStatements.$inferSelect)[];
  journals: import('./accounting-store.js').JournalRecord[];
  transfers: TransferRecord[];
  appendTransfer?: TransferRecord;
  posts?: { event: ClientEvent; delivery?: Delivery }[];
  commissions: CommissionRecord[];
  appendCommission?: CommissionRecord;
  clients?: PolicyDirectory;
  appendRecord?: PolicyRecord;
  duplicateDocument: boolean;
  append?: Revision;
  post?: { event: ClientEvent; delivery?: Delivery };
}
type Lookup =
  | {
      delivery?: boolean;
      originalId?: string;
      reconciliation?: boolean;
      correction?: boolean;
      register?: boolean;
      requestId?: string;
      policyId?: never;
      evidenceHash?: never;
      document?: never;
    }
  | { register?: never; requestId: string; policyId: string; evidenceHash: string; document?: { id: string; version: number } };
function matchedIds(records: Iterable<{ history: typeof bankStatements.$inferSelect.history }>) {
  const ids = new Map<string, string>();
  for (const record of records)
    for (const { id, action } of record.history) {
      if (action.kind === 'match') ids.set(id, action.ledgerId.split(':')[0]!);
      if (action.kind === 'undo') ids.delete(action.matchId);
    }
  return new Set(ids.values());
}
type Change<T> = (tx: BookTransaction) => T;
export interface BrokerageStore {
  deliveryWorkspaces(): Promise<string[]>;
  read(ws: string, limit: number): Promise<Revision[]>;
  directory(ws: string): Promise<Directory>;
  book(ws: string): Promise<Book | undefined>;
  transaction<T>(ws: string, lookup: Lookup, decide: Change<T>): Promise<T>;
}

function choices(
  workspace: Pick<typeof workspaces.$inferSelect, 'defaultCurrency' | 'brandColor' | 'timezone' | 'settingsJson'>,
  state: Parameters<typeof bankAccount>[0],
  staff: (Omit<Staff, 'eligible' | 'accounting' | 'services'> & { permissions: string[] })[],
): Directory {
  // SEC02 restricted roles only have access to the supported CRM operations.
  const { rules } = readRecordPolicy(workspace.settingsJson);
  const members = staff
    .filter(m => m.roleKey === 'owner' || !rules[m.roleId])
    .map(({ permissions, ...m }) => ({
      ...m,
      eligible: eligibleBrokeragePermissions(m.roleKey, permissions),
      accounting: m.roleKey === 'owner' || permissions.includes('accounting:read'),
      services: m.roleKey === 'owner' || ['reports:read', 'invoices:read', 'payments:read'].every(p => permissions.includes(p)),
    }));
  const accounts = [...state.accounts.values()]
    .filter(a => state.settings?.currency === 'NGN' && bankAccount(state, a.id))
    .map(a => ({ id: a.id, name: a.number + ' · ' + a.name }));
  return { brandColor: workspace.brandColor, currency: state.settings?.currency ?? workspace.defaultCurrency, timezone: workspace.timezone, accounts, members };
}

const table = brokerageRevisions;
export class DrizzleBrokerageStore implements BrokerageStore {
  constructor(private db: DbClient) {}
  async deliveryWorkspaces() {
    const latest = this.db
      .selectDistinctOn([table.workspaceId], { id: table.workspaceId, status: table.status })
      .from(table)
      .orderBy(table.workspaceId, desc(table.revision))
      .as('current_brokerage');
    return (
      await this.db
        .select({ id: latest.id })
        .from(latest)
        .where(or(eq(latest.status, 'active'), eq(latest.status, 'winding_down')))
    ).map(w => w.id);
  }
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
        .select({
          brandColor: workspaces.brandColor,
          defaultCurrency: workspaces.defaultCurrency,
          timezone: workspaces.timezone,
          settingsJson: workspaces.settingsJson,
        })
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
      const events = lookup.register
        ? await tx.select().from(e).where(eq(e.workspaceId, ws))
        : policyId !== undefined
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
      const delivery = 'delivery' in lookup && lookup.delivery;
      const o = brokerageOutbox;
      // Polling and listing need only the version of each original. Read the
      // encrypted PDF only for a requested download, send or command replay.
      const originalId = ('originalId' in lookup && lookup.originalId) || requestId || '';
      const outbox =
        delivery || requestId
          ? await tx
              .select({
                workspaceId: o.workspaceId,
                requestId: o.requestId,
                actorId: o.actorId,
                stream: o.stream,
                revision: o.revision,
                digest: o.digest,
                createdAt: o.createdAt,
                snapshotEnc: sql<
                  string | null
                >`case when ${o.stream} like 'file:%' and ${o.requestId}::text <> ${originalId} then null else ${o.snapshotEnc} end`,
              })
              .from(o)
              .where(and(eq(o.workspaceId, ws), delivery ? undefined : eq(o.requestId, requestId!)))
              .orderBy(desc(o.revision))
          : [];
      if (!delivery && outbox.length) throw new BrokerageError(409, 'Request ID already used.');
      const pending = delivery ? await tx.select().from(d).where(eq(d.workspaceId, ws)) : [];
      const duplicateDocument =
        !!document &&
        !!(
          await tx
            .select()
            .from(d)
            .where(and(eq(d.workspaceId, ws), eq(d.documentId, document.id), eq(d.version, document.version)))
        )[0];
      const x = brokerageCorrections;
      const corrections =
        lookup.register || requestId
          ? await tx
              .select()
              .from(x)
              .where(and(eq(x.workspaceId, ws), lookup.register ? undefined : eq(x.requestId, requestId!)))
              .orderBy(desc(x.revision))
          : [];
      const report = 'reconciliation' in lookup && lookup.reconciliation;
      const batches =
        report || ('correction' in lookup && lookup.correction)
          ? await tx.select().from(brokerageStatements).where(eq(brokerageStatements.workspaceId, ws))
          : [];
      const officeStatements =
        report && book
          ? await tx
              .select()
              .from(bankStatements)
              .where(and(eq(bankStatements.workspaceId, ws), eq(bankStatements.accountId, book.officeAccountId)))
          : [];
      const journals = report ? await tx.select().from(accountingJournals).where(eq(accountingJournals.workspaceId, ws)) : [];
      const matched = matchedIds(
        'correction' in lookup && lookup.correction
          ? await tx.select({ history: bankStatements.history }).from(bankStatements).where(eq(bankStatements.workspaceId, ws))
          : [],
      );
      for (const batch of batches) for (const id of batch.matched) matched.add(id);
      const t = brokerageTransfers;
      const transfers =
        lookup.register || requestId
          ? await tx
              .select()
              .from(t)
              .where(and(eq(t.workspaceId, ws), lookup.register ? undefined : eq(t.requestId, requestId!)))
              .orderBy(desc(t.revision))
          : [];
      const m = brokerageCommissions;
      const commissions =
        lookup.register || requestId
          ? await tx
              .select()
              .from(m)
              .where(and(eq(m.workspaceId, ws), lookup.register ? undefined : or(eq(m.requestId, requestId!), policyId ? eq(m.policyId, policyId) : undefined)))
              .orderBy(desc(m.revision))
          : [];
      const c = brokerageCollections;
      const collections =
        lookup.register || requestId
          ? await tx
              .select()
              .from(c)
              .where(
                and(
                  eq(c.workspaceId, ws),
                  lookup.register ? undefined : or(eq(c.requestId, requestId!), evidenceHash ? eq(c.bankHash, evidenceHash) : undefined),
                ),
              )
              .orderBy(desc(c.revision))
          : [];
      const r = brokerageRecords;
      const records =
        lookup.register || requestId
          ? await tx
              .select()
              .from(r)
              .where(and(eq(r.workspaceId, ws), lookup.register ? undefined : eq(r.requestId, requestId!)))
              .orderBy(desc(r.revision))
          : [];
      const clients = lookup.register
        ? {
            customers: await tx
              .select({
                id: customers.id,
                companyName: customers.companyName,
                ownerId: customers.ownerId,
                status: customers.status,
                currency: customers.currency,
              })
              .from(customers)
              .where(eq(customers.workspaceId, ws))
              .orderBy(customers.id)
              .for('share'),
            contacts: await tx
              .select({
                id: contacts.id,
                customerId: contacts.customerId,
                firstName: contacts.firstName,
                lastName: contacts.lastName,
                email: contacts.email,
                whatsappPhone: contacts.whatsappPhone,
                portalEnabled: contacts.portalEnabled,
                emailOptIn: contacts.emailOptIn,
                whatsappOptIn: contacts.whatsappOptIn,
                whatsappConsentAt: contacts.whatsappConsentAt,
              })
              .from(contacts)
              .where(eq(contacts.workspaceId, ws))
              .for('share'),
          }
        : undefined;
      // Accounting writes run in a savepoint of this transaction. A later failure
      // rolls back even a successfully inserted office journal.
      const { result, change } = await new DrizzleAccountingStore(tx).change(
        ws,
        ledger => {
          const change: BookTransaction = {
            head,
            prior,
            outbox,
            pending,
            directory,
            ledger,
            channels,
            book,
            events,
            duplicateDocument,
            records,
            collections,
            corrections,
            matched,
            batches,
            officeStatements,
            journals,
            transfers,
            commissions,
            clients,
          };
          return { result: decide(change), change };
        },
        'configuration',
      );
      if (change.book !== book) {
        if (book) await tx.delete(brokerageBooks).where(eq(brokerageBooks.workspaceId, ws));
        if (change.book) await tx.insert(brokerageBooks).values(change.book);
      }
      if (change.enqueue?.length) await tx.insert(o).values(change.enqueue);
      if (change.appendRecord) await tx.insert(r).values(change.appendRecord);
      if (change.append) await tx.insert(table).values(change.append);
      for (const post of change.posts ?? (change.post ? [change.post] : [])) {
        await tx.insert(e).values(post.event);
        if (post.delivery) await tx.insert(d).values(post.delivery);
      }
      if (change.batchWrite) {
        const row = change.batchWrite;
        if (batches.some(b => b.id === row.id))
          await tx
            .update(brokerageStatements)
            .set({ snapshotEnc: row.snapshotEnc, matched: row.matched })
            .where(and(eq(brokerageStatements.workspaceId, ws), eq(brokerageStatements.id, row.id)));
        else await tx.insert(brokerageStatements).values(row);
      }
      if (change.appendCorrection) await tx.insert(x).values(change.appendCorrection);
      if (change.appendTransfer) await tx.insert(t).values(change.appendTransfer);
      if (change.appendCommission) await tx.insert(m).values(change.appendCommission);
      if (change.appendCollection) await tx.insert(c).values(change.appendCollection);
      return result;
    });
  }
}

export class MemoryBrokerageStore implements BrokerageStore {
  constructor(
    private auth: AuthStore,
    private ledger: AccountingStore,
    private payments?: Pick<PaymentRepository, 'listOfflineMethods'>,
    readonly crm?: MemoryCrmStore,
  ) {}
  async deliveryWorkspaces() {
    const ws = await this.auth.getFirstWorkspace();
    if (!ws) return [];
    const [head] = await this.read(ws.id, 1);
    return head && ['active', 'winding_down'].includes(head.status) ? [ws.id] : [];
  }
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
    const commit = (crm?: MemoryCrmStore) =>
      this.ledger.change(
        ws,
        ledger => {
          const current = ledger.brokerage ?? { revisions: [], events: [], deliveries: [] };
          const { book, events, deliveries, revisions } = current;
          if (!('delivery' in lookup && lookup.delivery) && lookup.requestId && current.outbox?.some(r => r.requestId === lookup.requestId))
            throw new BrokerageError(409, 'Request ID already used.');
          const change: BookTransaction = {
            ledger,
            outbox: current.outbox ?? [],
            pending: deliveries,
            records: current.records ?? [],
            collections: current.collections ?? [],
            corrections: current.corrections ?? [],
            matched: new Set([...matchedIds(ledger.statements.values()), ...(current.batches ?? []).flatMap(b => b.matched)]),
            batches: current.batches ?? [],
            officeStatements: [...ledger.statements.values()].filter(s => s.accountId === book?.officeAccountId),
            journals: [...ledger.journals.values()],
            transfers: current.transfers ?? [],
            commissions: current.commissions ?? [],
            clients: lookup.register ? crm?.policyDirectory(ws) : undefined,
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
          const posts = change.posts ?? (change.post ? [change.post] : []);
          if (
            change.enqueue ||
            change.batchWrite ||
            change.append ||
            posts.length ||
            change.appendCorrection ||
            change.appendTransfer ||
            change.appendRecord ||
            change.appendCollection ||
            change.appendCommission
          )
            ledger.brokerage = {
              outbox: change.enqueue ? [...change.enqueue, ...change.outbox] : current.outbox,
              batches: change.batchWrite ? [change.batchWrite, ...change.batches.filter(b => b.id !== change.batchWrite!.id)] : current.batches,
              corrections: change.appendCorrection ? [change.appendCorrection, ...change.corrections] : current.corrections,
              transfers: change.appendTransfer ? [change.appendTransfer, ...change.transfers] : current.transfers,
              commissions: change.appendCommission ? [change.appendCommission, ...change.commissions] : current.commissions,
              collections: change.appendCollection ? [change.appendCollection, ...change.collections] : current.collections,
              records: change.appendRecord ? [change.appendRecord, ...change.records] : current.records,
              book: change.book,
              revisions: change.append ? [change.append, ...revisions] : revisions,
              events: [...posts.map(p => p.event), ...events],
              deliveries: [...posts.flatMap(p => (p.delivery ? [p.delivery] : [])), ...deliveries],
            };
          return result;
        },
        'configuration',
      );
    return lookup.register && this.crm ? this.crm.salesTransaction(ws, tx => commit(tx as MemoryCrmStore)) : commit();
  }
  archive(ws: string) {
    return this.ledger.read(ws);
  }
  restore(
    ws: string,
    rows: Revision[],
    financial?: Pick<AccountingState, 'settings' | 'accounts' | 'journals' | 'brokerage'> & Partial<Pick<AccountingState, 'periodRecords' | 'statements'>>,
    records: PolicyRecord[] = [],
  ) {
    return this.ledger.change(ws, state => {
      if (financial) Object.assign(state, financial);
      state.brokerage = {
        events: [],
        deliveries: [],
        ...financial?.brokerage,
        records: records.sort((a, b) => b.revision - a.revision),
        revisions: rows.sort((a, b) => b.revision - a.revision),
      };
    });
  }
}
