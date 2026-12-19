import { JournalSeriesError } from '../services/journal-series.js';
import { MappingError } from '../services/payment-mapping.js';
import { savePaymentRoutesSchema } from '@crm-studio/shared';
import { AssetError } from '../services/fixed-assets.js';
import type { Planning } from '../services/planning.js';
import { FxError } from '../services/foreign-exchange.js';
import type { TaxReviews } from '../services/tax-review.js';
import type { CrmStore } from '../services/crm-store.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { accountingEvents, and, isNull, workspaces, eq, type DbClient } from '@crm-studio/db';
import { Hono } from 'hono';
import { z } from 'zod';
import type { SettlementService } from '../services/settlements.js';
import type { BankStatementService } from '../services/bank-statements.js';
import {
  assetCommandSchema,
  assetPostSchema,
  budgetScopeSchema,
  saveBudgetSchema,
  cashQuerySchema,
  PlanningRangeError,
  periodDecisionSchema,
  fxPostSchema,
  fxQuerySchema,
  closingDateSchema,
  type PeriodSnapshot,
  taxActionSchema,
  hasPermission,
  saveTaxReviewSchema,
  settlementInputSchema,
  settlementCommitSchema,
  statementImportSchema,
  statementPresetSchema,
  statementCommitSchema,
  statementReviewSchema,
  ACCOUNTING_REPORT_TYPES,
  accountingAccountSchema,
  accountingJournalSchema,
  accountingLedgerFilterSchema,
  financialYearSchema,
  financialYearEnd,
  financialYears,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { AccountingError, type AccountingService } from '../services/accounting-service.js';
import { PeriodRangeError } from '../services/period-close.js';
import { AccountingLedgerQueryError } from '../services/accounting-store.js';
import type { AuthService } from '../services/auth-service.js';
import type { PlatformStore } from '../services/platform-store.js';

const uuid = z.string().uuid();
const date = z.iso.date();
const reversalSchema = z.object({ postingDate: date, reason: z.string().trim().min(1).max(500) });

function csvCell(value: string | number | null | undefined) {
  const raw = String(value ?? '');
  const safe = typeof value === 'string' && /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function createAccountingRoutes(
  authService: AuthService,
  accounting: AccountingService,
  platform: PlatformStore,
  statements: BankStatementService,
  settlements: SettlementService,
  reviews: TaxReviews,
  planning: Planning,
  clientStatements: import('../services/brokerage-statements.js').ClientStatementService,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('/accounting/*', createRequireAuth(authService));

  router.onError((err, c) => {
    if (err instanceof AccountingError) return c.json({ error: err.message }, err.status);
    if (
      err instanceof JournalSeriesError ||
      err instanceof MappingError ||
      err instanceof AssetError ||
      err instanceof PlanningRangeError ||
      err instanceof FxError ||
      err instanceof PeriodRangeError ||
      err instanceof AccountingLedgerQueryError
    )
      return c.json({ error: err.message }, 409);
    if (err instanceof z.ZodError || err instanceof SyntaxError)
      return c.json({ error: err instanceof z.ZodError ? err.issues[0]?.message : 'Invalid JSON' }, 400);
    throw err;
  });

  const read = requirePermission('accounting:read');
  const accounts = requirePermission('accounting:accounts');
  const draft = requirePermission('accounting:draft');
  const post = requirePermission('accounting:post');

  router.get('/accounting/financial-years', read, async c => {
    const ws = await authService.getWorkspaceRaw(c.get('auth').workspace.id);
    return c.json({ years: financialYears(ws?.settingsJson ?? {}) });
  });
  router.post('/accounting/financial-years', read, accounts, async c => {
    const { workspace } = c.get('auth');
    const input = financialYearSchema.parse(await c.req.json());
    const year = { ...input, to: financialYearEnd(input.from) };
    const saved = await authService.updateWorkspaceSettings(workspace.id, settings => {
      const years = financialYears(settings);
      if (years.some(y => y.name.toLowerCase() === year.name.toLowerCase() || (y.from <= year.to && year.from <= y.to)))
        throw new AccountingError(409, 'Choose a unique financial year name and non-overlapping dates.');
      return { ...settings, financialYears: [...years, year].sort((a, b) => b.from.localeCompare(a.from)) };
    });
    if (!saved) return c.json({ error: 'Workspace unavailable' }, 404);
    c.set('auditChange', { action: 'integration', resource: 'ledger', after: { status: 'created', through: Date.parse(year.to) } });
    return c.json({ year }, 201);
  });
  router.get('/accounting/payment-postings/:id', read, requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json(await accounting.paymentPostings(workspace, uuid.parse(c.req.param('id'))));
  });
  router.get('/accounting/payment-banks', async c => {
    const { workspace, user } = c.get('auth');
    if (
      c.get('actorType') !== 'user' ||
      (user.role.key !== 'owner' &&
        !(['accounting:read', 'expenses:read', 'expenses:write', 'expenses:reimburse', 'credit_notes:apply'] as const).some(p =>
          hasPermission(user.role.permissions, p),
        ))
    )
      return c.json({ error: 'Bank access required.' }, 403);
    return c.json(await accounting.paymentBanks(workspace));
  });
  router.get('/accounting/payment-mapping', read, async c => c.json(await accounting.paymentMapping(c.get('auth').workspace)));
  router.put('/accounting/payment-mapping', read, accounts, requirePermission('workspace:manage'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff sign-in required.' }, 403);
    const { workspace, user } = c.get('auth');
    const input = savePaymentRoutesSchema.parse(await c.req.json());
    const saved = await accounting.updatePaymentMapping(workspace, input, user.id);
    await platform.recordAuditLog({
      workspaceId: workspace.id,
      actorId: user.id,
      actorType: 'user',
      verb: 'accounting:payment_mapping',
      entityType: 'accounting_settings',
      entityId: null,
      metadataJson: { revision: saved.revision, routes: saved.routes, reason: saved.reason },
    });
    return c.json(saved);
  });
  router.get('/accounting/assets', read, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await accounting.fixedAssets(c.get('auth').workspace));
  });
  router.post('/accounting/assets/preview', read, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await accounting.previewAsset(c.get('auth').workspace, assetCommandSchema.parse(await c.req.json())));
  });
  router.post('/accounting/assets', read, post, async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Sign in as a staff member to post asset changes.' }, 403);
    const { workspace, user } = c.get('auth');
    const event = await accounting.postAsset(workspace, user, assetPostSchema.parse(await c.req.json()));
    return c.json({ event }, 201);
  });

  const projects = requirePermission('projects:read');
  router.get('/accounting/budgets', read, projects, async c => {
    c.header('Cache-Control', 'no-store');
    const { version, ...scope } = c.req.query();
    return c.json(
      await planning.review(c.get('auth').workspace, budgetScopeSchema.parse(scope), z.coerce.number().int().min(1).max(2147483647).optional().parse(version)),
    );
  });
  router.post('/accounting/budgets', read, projects, requirePermission('accounting:budgets'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Sign in as a staff member to save budgets.' }, 403);
    const { workspace, user } = c.get('auth');
    const version = await planning.save(workspace, user, saveBudgetSchema.parse(await c.req.json()));
    return c.json({ version }, 201);
  });
  router.post('/accounting/cash-forecast', read, requirePermission('invoices:read'), requirePermission('expenses:read'), async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await planning.cash(c.get('auth').workspace, cashQuerySchema.parse(await c.req.json())));
  });
  router.get('/accounting/tax-reviews', read, async c => {
    const version = z.coerce.number().int().positive().max(2147483647).optional().parse(c.req.query('version'));
    c.header('Cache-Control', 'no-store');
    return c.json(await reviews.read(c.get('auth').workspace, version));
  });
  router.post('/accounting/tax-reviews', read, accounts, async c => {
    const { workspace, user } = c.get('auth');
    if (c.get('actorType') !== 'user') return c.json({ error: 'Sign in as a staff member to save tax rules' }, 403);
    const request = saveTaxReviewSchema.parse(await c.req.json());
    const review = await reviews.save(workspace, user.id, request);
    return c.json({ postingEnabled: (await reviews.policy(workspace.id)).enabled, review }, 201);
  });
  router.post('/accounting/tax-reviews/control', read, async c => {
    const { workspace, user } = c.get('auth');
    const input = taxActionSchema.parse(await c.req.json());
    const permission =
      input.action === 'submit' ? 'accounting:accounts' : input.action === 'approve' || input.action === 'reject' ? 'finance:approve' : 'workspace:manage';
    if (c.get('actorType') !== 'user' || (user.role.key !== 'owner' && !hasPermission(user.role.permissions, permission)))
      return c.json({ error: 'A staff member with ' + permission + ' is required' }, 403);
    const policy = await reviews.change(workspace, user.id, input);
    if (input.action === 'approve' || input.action === 'reject')
      c.set('auditChange', { action: 'approval', resource: 'tax', after: { decision: input.action } });
    return c.json({ policy });
  });

  const reconcile = requirePermission('accounting:reconcile');
  const payments = requirePermission('payments:read');
  router.get('/accounting/settlements', read, reconcile, payments, async c => {
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(100000)
      .parse(c.req.query('page') ?? 1);
    return c.json({ settlements: await settlements.list(c.get('auth').workspace.id, page) });
  });
  router.post('/accounting/settlements/preview', read, reconcile, payments, async c =>
    c.json(await settlements.preview(c.get('auth').workspace.id, settlementInputSchema.parse(await c.req.json()))),
  );
  router.post('/accounting/settlements', read, reconcile, payments, async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await settlements.commit(workspace.id, c.get('apiKey')?.id ?? user.id, settlementCommitSchema.parse(await c.req.json())));
  });
  router.get('/accounting/settlements/totals', read, reconcile, payments, async c => c.json({ totals: await settlements.totals(c.get('auth').workspace.id) }));
  router.get('/accounting/settlements/:id', read, reconcile, payments, async c =>
    c.json(await settlements.detail(c.get('auth').workspace.id, uuid.parse(c.req.param('id')))),
  );
  router.post('/accounting/settlements/:id/transfer', read, reconcile, payments, post, async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff sign-in required.' }, 403);
    const { user, workspace } = c.get('auth');
    const { token } = z.strictObject({ token: z.string().length(64) }).parse(await c.req.json());
    return c.json(await settlements.transfer(workspace.id, uuid.parse(c.req.param('id')), user.id, token));
  });
  router.post('/accounting/settlements/:id/void', read, reconcile, payments, async c => {
    const { workspace, user } = c.get('auth');
    const { reason } = z.object({ reason: z.string().trim().min(1).max(500) }).parse(await c.req.json());
    await settlements.void(workspace.id, uuid.parse(c.req.param('id')), c.get('apiKey')?.id ?? user.id, reason);
    return c.json({ ok: true });
  });
  router.get('/accounting/statements', read, reconcile, async c => {
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(100000)
      .parse(c.req.query('page') ?? 1);
    return c.json({ statements: await statements.list(c.get('auth').workspace.id, page) });
  });
  router.post('/accounting/statements/preview', read, reconcile, async c => {
    return c.json(await statements.preview(c.get('auth').workspace.id, statementImportSchema.parse(await c.req.json())));
  });
  router.post('/accounting/statements', read, reconcile, async c => {
    const { workspace, user } = c.get('auth');
    return c.json({ statement: await statements.commit(workspace.id, c.get('apiKey')?.id ?? user.id, statementCommitSchema.parse(await c.req.json())) });
  });

  router.get('/accounting/statements/presets', read, reconcile, async c => c.json({ presets: await statements.presets(c.get('auth').workspace.id) }));
  router.post('/accounting/statements/presets', read, reconcile, async c =>
    c.json({ presets: await statements.changePreset(c.get('auth').workspace.id, statementPresetSchema.parse(await c.req.json())) }, 201),
  );
  router.delete('/accounting/statements/presets/:id', read, reconcile, async c =>
    c.json({ presets: await statements.changePreset(c.get('auth').workspace.id, uuid.parse(c.req.param('id'))) }),
  );

  router.get('/accounting/statements/:id', read, reconcile, async c => {
    return c.json(await statements.detail(c.get('auth').workspace.id, uuid.parse(c.req.param('id'))));
  });
  router.post('/accounting/statements/:id/review', read, reconcile, async c => {
    const { workspace, user } = c.get('auth');
    return c.json(
      await statements.review(workspace.id, c.get('apiKey')?.id ?? user.id, uuid.parse(c.req.param('id')), statementReviewSchema.parse(await c.req.json())),
    );
  });

  router.get('/accounting/accounts', read, async c => {
    const { workspace } = c.get('auth');
    const asOf = date.parse(c.req.query('asOf') ?? new Date().toISOString().slice(0, 10));
    return c.json(await accounting.chart(workspace, asOf));
  });

  router.post('/accounting/accounts', accounts, async c => {
    const { workspace } = c.get('auth');
    const account = await accounting.saveAccount(workspace, accountingAccountSchema.parse(await c.req.json()));
    return c.json({ account }, 201);
  });

  router.put('/accounting/accounts/:id', accounts, async c => {
    const { workspace } = c.get('auth');
    const account = await accounting.saveAccount(workspace, accountingAccountSchema.parse(await c.req.json()), uuid.parse(c.req.param('id')));
    return c.json({ account });
  });

  router.delete('/accounting/accounts/:id', accounts, async c => {
    const { workspace } = c.get('auth');
    await accounting.deleteAccount(workspace, uuid.parse(c.req.param('id')));
    return c.json({ ok: true });
  });

  for (const type of ['customer', 'supplier'] as const) {
    router.get('/accounting/journal-parties/' + type, draft, requirePermission(type === 'customer' ? 'customers:read' : 'expenses:read'), async c => {
      c.header('Cache-Control', 'no-store');
      return c.json({ parties: await accounting.journalParties(c.get('auth').workspace, type) });
    });
  }

  router.get('/accounting/journals', read, async c => {
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(100000)
      .parse(c.req.query('page') ?? 1);
    return c.json(await accounting.journals(c.get('auth').workspace, page));
  });

  router.get('/accounting/journals/:id', read, async c => {
    return c.json({ journal: await accounting.journal(c.get('auth').workspace, uuid.parse(c.req.param('id'))) });
  });

  router.post('/accounting/journals', draft, async c => {
    const { workspace, user } = c.get('auth');
    const journal = await accounting.draft(workspace, user.id, accountingJournalSchema.parse(await c.req.json()), user.role.permissions);
    return c.json({ journal }, 201);
  });

  router.post('/accounting/journals/:id/post', post, async c => {
    const { workspace, user } = c.get('auth');
    return c.json({ journal: await accounting.post(workspace, user.id, uuid.parse(c.req.param('id'))) });
  });

  router.post('/accounting/journals/:id/reverse', post, async c => {
    const { workspace, user } = c.get('auth');
    const { postingDate, reason } = reversalSchema.parse(await c.req.json());
    return c.json({ journal: await accounting.reverse(workspace, user.id, uuid.parse(c.req.param('id')), postingDate, reason) });
  });

  async function visible(snapshot: PeriodSnapshot, user: AuthContextVariables['auth']['user'], ws: string, staff: boolean) {
    const showClient = snapshot.client && staff && (await clientStatements.canRead(ws, user.id));
    return {
      ...snapshot,
      client: showClient ? snapshot.client : undefined,
      issues: snapshot.issues.map(item => {
        const permission = item.kind === 'payment' ? 'payments:read' : item.kind === 'statement' ? 'accounting:reconcile' : null;
        if (!permission || user.role.key === 'owner' || hasPermission(user.role.permissions, permission)) return item;
        return { kind: item.kind, date: item.date, id: '', reference: 'Restricted', detail: 'Requires ' + permission };
      }),
    };
  }
  router.post('/accounting/fx/preview', read, async c => {
    const query = fxQuerySchema.parse(await c.req.json());
    return c.json(await accounting.fxPreview(c.get('auth').workspace, query));
  });
  router.post('/accounting/fx/revalue', read, post, async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff sign-in required' }, 403);
    const { workspace, user } = c.get('auth');
    const input = fxPostSchema.parse(await c.req.json());
    const pair = await accounting.revalue(workspace, user.id, input);
    await platform.recordAuditLog({
      workspaceId: workspace.id,
      actorId: user.id,
      actorType: 'user',
      verb: 'accounting:revalue',
      entityType: 'accounting_journal',
      entityId: pair.journal.id,
      metadataJson: { ...input, reversalId: pair.reversal.id },
    });
    return c.json(pair, 201);
  });
  router.get('/accounting/period-lock', read, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await accounting.periods(c.get('auth').workspace));
  });
  router.get('/accounting/period-lock/preview', read, async c => {
    const { workspace, user } = c.get('auth');
    const through = closingDateSchema.parse(c.req.query('through'));
    const checkBank = z.enum(['0', '1']).parse(c.req.query('bank') ?? '0') === '1';
    if (checkBank && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'accounting:reconcile'))
      return c.json({ error: 'Bank reconciliation permission required' }, 403);
    const { revision, snapshot } = await accounting.previewPeriod(workspace, through, checkBank);
    c.header('Cache-Control', 'no-store');
    return c.json({ revision, snapshot: await visible(snapshot, user, workspace.id, c.get('actorType') === 'user') });
  });
  router.get('/accounting/period-lock/snapshots/:revision', read, async c => {
    const { workspace, user } = c.get('auth');
    const snapshot = await accounting.periodSnapshot(workspace, z.coerce.number().int().positive().max(2147483647).parse(c.req.param('revision')));
    c.header('Cache-Control', 'no-store');
    return c.json({ snapshot: await visible(snapshot, user, workspace.id, c.get('actorType') === 'user') });
  });
  router.put('/accounting/period-lock', read, async c => {
    const { workspace, user } = c.get('auth');
    const input = periodDecisionSchema.parse(await c.req.json());
    const permission = input.action === 'reopen' ? 'accounting:reopen' : 'accounting:post';
    if (c.get('actorType') !== 'user' || (user.role.key !== 'owner' && !hasPermission(user.role.permissions, permission)))
      return c.json({ error: 'A staff member with ' + permission + ' is required' }, 403);
    if (input.action === 'close' && input.checkBank && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'accounting:reconcile'))
      return c.json({ error: 'Bank reconciliation permission required' }, 403);
    const result = await accounting.decidePeriod(workspace, user, input);
    await platform.recordAuditLog({
      workspaceId: workspace.id,
      actorId: user.id,
      actorType: c.get('actorType'),
      verb: 'accounting:period_lock',
      entityType: 'accounting_period',
      entityId: null,
      metadataJson: { ...result.decision },
    });
    return c.json(result);
  });

  router.get('/accounting/postings/pending', read, async c => c.json({ postings: await accounting.pendingPostings(c.get('auth').workspace) }));
  router.post('/accounting/postings/retry', post, async c => c.json(await accounting.processEvents(c.get('auth').workspace, true)));

  router.get('/accounting/reports/:type', read, async c => {
    const type = z.enum(ACCOUNTING_REPORT_TYPES).parse(c.req.param('type'));
    const { from, to } = z.object({ from: date, to: date }).parse(c.req.query());
    return c.json({ report: await accounting.report(c.get('auth').workspace, type, from, to) });
  });

  router.get('/accounting/ledger', read, async c => {
    return c.json({ ledger: await accounting.ledger(c.get('auth').workspace, accountingLedgerFilterSchema.parse(c.req.query())) });
  });

  router.get('/accounting/ledger.csv', read, async c => {
    const ledger = await accounting.ledger(c.get('auth').workspace, accountingLedgerFilterSchema.parse(c.req.query()), true);
    const rows = [
      [
        'Posting date',
        'Account number',
        'Account name',
        'Voucher',
        'Source type',
        'Debit minor',
        'Credit minor',
        'Balance minor',
        'Currency',
        'Transaction currency',
        'Transaction minor',
        'Offset accounts',
        'Memo',
        'Party type',
        'Party',
        'Party ID',
      ],
      ['', '', 'Opening', '', '', '', '', ledger.openingMinor, ledger.currency],
      ...ledger.rows.map(row => [
        row.postingDate,
        row.accountNumber,
        row.accountName,
        row.voucher,
        row.sourceType,
        row.debitMinor,
        row.creditMinor,
        row.balanceMinor,
        ledger.currency,
        row.transactionCurrency,
        row.transactionMinor,
        row.offsetAccounts.join(', '),
        row.memo,
        row.partyType,
        row.partyName,
        row.partyId,
      ]),
      ['', '', 'Filtered totals', '', '', ledger.filteredDebitMinor, ledger.filteredCreditMinor, '', ledger.currency],
      ['', '', 'Period totals', '', '', ledger.debitMinor, ledger.creditMinor, '', ledger.currency],
      ['', '', 'Closing', '', '', '', '', ledger.closingMinor, ledger.currency],
    ];
    c.set('auditChange', { action: 'export', resource: 'ledger', after: { format: 'csv' } });
    return new Response(rows.map(row => row.map(csvCell).join(',')).join('\r\n'), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="general-ledger.csv"', 'Cache-Control': 'no-store' },
    });
  });

  return router;
}

export function createInternalAccountingRoutes(db: DbClient | undefined, accounting: AccountingService, encryptionKey: string, crm: CrmStore) {
  const router = new Hono();
  router.post('/internal/accounting/process', async c => {
    const timestamp = c.req.header('x-crm-worker-ts') ?? '';
    const signature = c.req.header('x-crm-worker-sig') ?? '';
    if (!db || !encryptionKey || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 60_000 || !/^[0-9a-f]{64}$/.test(signature)) {
      return c.json({ error: 'Invalid worker credentials' }, 401);
    }
    const expected = createHmac('sha256', encryptionKey).update(`accounting-cron:${timestamp}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return c.json({ error: 'Invalid worker credentials' }, 401);
    const pending = await db
      .selectDistinct({ id: workspaces.id, defaultCurrency: workspaces.defaultCurrency })
      .from(accountingEvents)
      .innerJoin(workspaces, eq(workspaces.id, accountingEvents.workspaceId))
      .where(and(isNull(accountingEvents.processedAt), isNull(accountingEvents.error)))
      .limit(30);
    let posted = 0;
    let failed = 0;
    for (const workspace of pending) {
      const result = await accounting.processEvents(workspace);
      posted += result.posted;
      failed += result.failed;
    }
    const reminders = await crm.remindExpenseApprovals();
    return c.json({ posted, failed, reminders });
  });
  return router;
}
