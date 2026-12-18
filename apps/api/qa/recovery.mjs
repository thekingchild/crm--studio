import { DrizzleReminderStore } from '../dist/services/reminders.js';
import { reminderSchema } from '@crm-studio/shared';
import { DrizzleReportScheduleStore } from '../dist/services/report-schedule-store.js';
import { EmailTransportRegistry } from '../dist/services/email-providers.js';
import { processImapPipingJob } from '../../worker/dist/imap-poller.js';
import { DrizzleReplyStore } from '../dist/services/scheduled-replies.js';
import { DrizzleExecutionStore, WorkflowExecutions } from '../dist/services/workflow-executions.js';
import { DrizzleAutomationStore, AutomationService } from '../dist/services/automation-service.js';
import { DrizzleConversationStore, Conversations } from '../dist/services/conversations.js';
import { DrizzleHelpdeskStore } from '../dist/services/helpdesk-store.js';
import { DrizzleNotificationStore } from '../dist/services/notification-store.js';
import { Planning } from '../dist/services/planning.js';
import { DrizzlePlanningStore } from '../dist/services/planning-store.js';
import { DrizzleSavedReportStore } from '../dist/services/saved-report-store.js';
import { createApp } from '../dist/app.js';
import { Procurement } from '../dist/services/procurement.js';
import { DrizzleTaxReviewStore, TaxReviews } from '../dist/services/tax-review.js';
import { personalLayoutsSchema, sampleTaxReview, supplierStatement } from '@crm-studio/shared';
// Standalone disposable drill. Never use runtime DATABASE_URL, secrets, queues or email transports.
import assert from 'node:assert/strict';
import { paystackReport, paystackPages, flutterwavePages } from './settlement-fixture.mjs';
import { SettlementService } from '../dist/services/settlements.js';
import { DrizzleSettlementStore } from '../dist/services/settlement-store.js';
import { walletWorkbook } from './statement-fixture.mjs';
import { serve } from '@hono/node-server';
import { Queue, QueueEvents } from 'bullmq';
import { spawn, execFileSync } from 'node:child_process';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { emailPipingConfigs, accountingJournals, createDb, customers, files, invoices, payments, runMigrations } from '@crm-studio/db';
import { loadEnv } from '../dist/config/env.js';
import { decryptSecret, encryptSecret } from '../dist/lib/crypto.js';
import { BankStatementService } from '../dist/services/bank-statements.js';
import { DrizzlePaymentRepository } from '../dist/services/payment-repo.js';
import { AccountingService } from '../dist/services/accounting-service.js';
import { DrizzleAccountingStore } from '../dist/services/accounting-store.js';
import { DrizzlePmStore } from '../dist/services/pm-store.js';
import { DrizzleBillingStore } from '../dist/services/billing-store.js';
import { DrizzleCrmStore } from '../dist/services/crm-store.js';
import { DrizzleSalesStore, activityChanges } from '../dist/services/sales-store.js';
import { AuthService } from '../dist/services/auth-service.js';
import { DrizzleAuthStore } from '../dist/services/auth-store.js';
import { BackupService } from '../dist/services/backup-service.js';
import { LocalStorageService, createBackupStorage } from '../dist/services/storage-service.js';

const start = Date.now();
const temp = await mkdtemp(join(tmpdir(), 'crm-recovery-'));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const dbPassword = randomUUID();
const key = randomUUID();
const migrationPassphrase = randomUUID();
const owner = {
  adminEmail: 'owner@example.test',
  password: randomUUID() + 'Ab1!',
  adminName: 'Recovery Owner',
  workspaceName: 'Recovery Test',
  defaultCurrency: 'NGN',
  timezone: 'UTC',
};
const attachment = Buffer.from('Recovery test upload');
const clients = [];
let container;
const objects = new Map();
// Loopback S3 protocol fixture. Require signed SDK requests and confine writes to the synthetic bucket.
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') || !/^\/drill\/(crm-studio|owner)\/backups\//.test(url.pathname))
    return res.writeHead(403).end();
  if (req.method === 'PUT') {
    const chunks = [];
    for await (const block of req) chunks.push(block);
    objects.set(url.pathname, Buffer.concat(chunks));
    return res.writeHead(200).end();
  }
  if (req.method === 'DELETE') {
    objects.delete(url.pathname);
    return res.writeHead(204).end();
  }
  const bytes = objects.get(url.pathname);
  if (!bytes) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = loadEnv({
    NODE_ENV: 'test',
    BACKUP_S3_BUCKET: 'drill',
    BACKUP_S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port,
    BACKUP_S3_ALLOW_HTTP: 'true',
    BACKUP_S3_ACCESS_KEY_ID: randomUUID(),
    BACKUP_S3_SECRET_ACCESS_KEY: randomUUID(),
  });
  container = docker('run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=' + dbPassword, '-p', '127.0.0.1::5432', 'postgres:16-alpine');
  const pg = (...args) => docker('exec', container, ...args);
  const port = docker('port', container, '5432/tcp').split(':').pop();
  for (let i = 0; i < 60; i++) {
    try {
      pg('pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch (error) {
      if (i === 59) throw error;
      await sleep(500);
    }
  }
  const url = name => 'postgres://postgres:' + dbPassword + '@127.0.0.1:' + port + '/' + name;
  for (const name of ['source', 'portable', 'dump']) pg('createdb', '-U', 'postgres', name);
  const legacy = join(temp, 'legacy.tar');
  execFileSync('git', ['archive', '--output=' + legacy, 'v1.5.0', 'packages/db/drizzle']);
  execFileSync('tar', ['-xf', legacy, '-C', temp]);
  await runMigrations(url('source'), join(temp, 'packages/db/drizzle'));
  function services(name, secret) {
    const { db, queryClient } = createDb(url(name));
    clients.push(queryClient);
    const store = new DrizzleAuthStore(db);
    const auth = new AuthService(store, secret);
    const storage = new LocalStorageService(join(temp, name));
    const backup = new BackupService(db, store, auth, storage, secret, undefined, createBackupStorage(env, storage));
    return { db, auth, store, storage, secret, backup };
  }
  const source = services('source', key);
  const { session } = await source.auth.completeInitialSetup(owner);
  const workspaceId = session.workspace.id;
  const legacyRule = randomUUID();
  pg(
    'psql',
    '-U',
    'postgres',
    '-d',
    'source',
    '-c',
    `insert into automation_rules(id,workspace_id,name,trigger,actions_json) values ('${legacyRule}','${workspaceId}','Legacy alert','ticket.created','[{"type":"notify_staff","config":{"title":"Ticket {{ticketNumber}}"}}]')`,
  );
  await runMigrations(url('source'));
  await runMigrations(url('source'));
  await runMigrations(url('portable'));
  const migrationCount = name => pg('psql', '-U', 'postgres', '-d', name, '-Atc', 'SELECT count(*) FROM drizzle.__drizzle_migrations');
  assert.equal(migrationCount('source'), migrationCount('portable'));

  assert.equal((await source.store.getWorkspaceById(workspaceId)).name, owner.workspaceName);
  const { db, backup, storage } = source;
  const reminder = {
    id: randomUUID(),
    workspaceId,
    authorId: session.user.id,
    revision: 1,
    createdAt: new Date(),
    subscriptionId: null,
    onHold: false,
    voided: false,
    nextAlert: new Date('2038-01-02T12:00:00Z'),
    data: reminderSchema.parse({ title: 'Recovery rehearsal', start: '2038-01-02T12:00', timezone: 'UTC', repeat: 'yearly' }),
  };
  await new DrizzleReminderStore(db).insert(reminder);
  const [legacySession] = await source.store.listUserSessions(session.user.id);
  assert.equal(legacySession.pushEndpointEnc, null);
  const pushEndpointEnc = encryptSecret('https://fcm.googleapis.com/fcm/send/synthetic', key);
  assert.equal(await source.store.setSessionPush(legacySession, { pushEndpointEnc, pushEndpointHash: digest('synthetic') }), true);
  const library = new DrizzleSavedReportStore(db);
  const reportDefinition = {
    name: 'Recovery report',
    teamId: null,
    query: {
      range: { from: '2024-01-01', to: '2024-01-31' },
      measures: ['invoiced', 'collected'],
      comparison: 'previous',
      groupBy: 'customer',
      sort: { by: 'group', direction: 'asc' },
    },
  };
  const originalReport = await library.save(workspaceId, session.user.id, reportDefinition);
  const reportEdits = await Promise.all(
    [1, 2].map(n => library.save(workspaceId, session.user.id, { ...reportDefinition, name: 'Review ' + n }, originalReport)),
  );
  assert.equal(reportEdits.filter(Boolean).length, 1);
  const savedReport = reportEdits.find(Boolean);
  assert.equal(await library.remove(workspaceId, session.user.id, originalReport), false);
  assert.deepEqual(await library.list(randomUUID(), savedReport.id), []);
  const activeId = randomUUID();
  const dashboardLayouts = {
    version: randomUUID(),
    activeId,
    layouts: [
      {
        id: activeId,
        name: 'Review',
        dates: { range: '30d' },
        widgets: [
          { id: 'metrics', width: 'full', figures: [{ id: 'collections', placement: 'pin', width: 'double' }] },
          { id: 'report:' + savedReport.id, width: 'half', dates: { range: '7d' } },
        ],
        narrow: [
          { id: 'attention', width: 'full' },
          { id: 'metrics', width: 'full', figures: [{ id: 'expenses', placement: 'hide', width: 'single' }] },
        ],
      },
      { id: randomUUID(), name: 'Legacy', widgets: [{ id: 'metrics', width: 'full' }] },
    ],
  };
  const dashboardTemplates = { [session.user.role.id]: [{ id: 'metrics', width: 'full' }] };
  const dashboardGoals = {
    '2026-12:NGN': { version: randomUUID(), targets: { revenue: 5000000, collections: 0, conversion: 6000, delivery: 4, retention: 9000 } },
  };
  assert.equal(await source.store.saveDashboardLayouts(randomUUID(), session.user.id, null, dashboardLayouts), false);
  const saves = await Promise.all([1, 2].map(() => source.store.saveDashboardLayouts(workspaceId, session.user.id, null, dashboardLayouts)));
  assert.equal(saves.filter(Boolean).length, 1);
  await source.auth.updateMyProfile(session.user.id, { prefs: { dashboardWidgets: { showActivity: false } } });
  assert.deepEqual((await source.store.getUserById(session.user.id)).prefsJson.dashboardLayouts, dashboardLayouts);
  await source.store.updateWorkspaceSettings(workspaceId, settings => ({ ...settings, dashboardTemplates, dashboardGoals }));
  const schedules = new DrizzleReportScheduleStore(db);
  const dueAt = new Date(Date.now() - 60000);
  const scheduled = {
    workspaceId,
    reportId: savedReport.id,
    revision: savedReport.revision,
    version: randomUUID(),
    config: {
      cadence: 'daily',
      weekday: 1,
      monthDay: 1,
      timezone: 'Africa/Lagos',
      time: '09:00',
      format: 'csv',
      paused: false,
      recipientIds: [session.user.id],
    },
    nextAt: dueAt,
    runId: null,
    last: null,
    expiresAt: null,
    fileEnc: null,
  };
  assert.ok(await schedules.save(scheduled, null));
  assert.equal(await schedules.get(randomUUID(), savedReport.id), undefined);
  const [pendingReport] = await schedules.due(workspaceId, new Date());
  const claimed = { ...pendingReport, runId: randomUUID(), nextAt: new Date(Date.now() + 86400000) };
  assert.deepEqual((await Promise.all([1, 2].map(() => schedules.claim(claimed, dueAt)))).sort(), [false, true]);
  assert.ok(await schedules.progress(claimed, { last: null, fileEnc: 'synthetic-ephemeral-export', expiresAt: claimed.nextAt }));
  assert.equal((await schedules.get(workspaceId, savedReport.id)).fileEnc, null);
  assert.equal((await schedules.get(workspaceId, savedReport.id, true)).fileEnc, 'synthetic-ephemeral-export');
  const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'Sample Customer' }).returning();
  const crm = new DrizzleCrmStore(db, new DrizzlePmStore(db), key, ws => source.auth.listMembers(ws));
  const sales = new DrizzleSalesStore(db);
  const boot = await crm.getPipelineBootstrap(workspaceId);
  const pipelineId = await crm.salesTransaction(workspaceId, tx => tx.createPipeline(workspaceId, 'Renewals'));
  const lead = await crm.createLead(workspaceId, session.user.id, {
    name: 'Prospect',
    stageId: boot.stages[0].id,
    company: 'Drill',
    email: '',
    phone: '',
    whatsappPhone: '',
    notes: '',
    currency: 'NGN',
    valueMinor: 0,
    customFields: {},
  });
  const activityId = await sales.create(
    workspaceId,
    session.user.id,
    { leadId: lead.id, customerId: null },
    activityChanges(
      {
        kind: 'call',
        title: 'Sales call',
        status: 'open',
        ownerId: session.user.id,
        dueAt: new Date().toISOString(),
        timezone: 'Africa/Lagos',
        outcome: '',
        reminderMinutes: 0,
      },
      session.user.id,
    ),
  );
  const [first, second] = await Promise.all([1, 2].map(() => crm.convertLead(workspaceId, lead.id, session.user.id, { createProject: false })));
  assert.equal(first.customer.id, second.customer.id);
  await crm.saveSalesEntry(workspaceId, 'target:drill', {
    kind: 'target',
    target: { ownerId: session.user.id, period: 'month', start: '2026-01-01', amountMinor: 50000, currency: 'NGN' },
  });
  const reviewId = await sales.create(
    workspaceId,
    session.user.id,
    { leadId: null, customerId: customer.id },
    activityChanges(
      {
        kind: 'note',
        title: 'Merge review',
        status: 'completed',
        ownerId: session.user.id,
        dueAt: new Date().toISOString(),
        timezone: 'UTC',
        outcome: 'Reviewed',
        reminderMinutes: null,
      },
      session.user.id,
    ),
  );
  await assert.rejects(
    crm.salesTransaction(workspaceId, async tx => {
      await tx.lockCustomers(workspaceId, [first.customer.id, customer.id]);
      await tx.updateCustomer(workspaceId, first.customer.id, { companyName: 'Interrupted change' });
      await tx.moveCustomerActivities(workspaceId, customer.id, first.customer.id);
      await tx.saveSalesEntry(workspaceId, 'merge:' + customer.id, {
        kind: 'merge',
        duplicateId: customer.id,
        survivorId: first.customer.id,
        fields: [],
        counts: { activities: 1 },
        actorId: session.user.id,
        at: new Date().toISOString(),
        aliases: [customer.companyName],
      });

      await tx.updateCustomer(workspaceId, customer.id, { status: 'inactive' });
      throw Error('Interrupted merge');
    }),
    /Interrupted merge/,
  );
  assert.equal((await crm.getCustomerById(workspaceId, customer.id)).status, 'active');
  assert.equal((await crm.getCustomerById(workspaceId, first.customer.id)).companyName, first.customer.companyName);
  assert.equal((await sales.list(workspaceId, { id: reviewId }))[0].customerId, customer.id);
  assert.equal(await crm.salesEntry(workspaceId, 'merge:' + customer.id), undefined);
  const [invoice] = await db
    .insert(invoices)
    .values({
      workspaceId,
      customerId: customer.id,
      invoiceNumber: 'QA-1',
      publicToken: randomUUID(),
      status: 'sent',
      currency: 'NGN',
      issueDate: '2026-01-01',
      dueDate: '2026-02-01',
      totalMinor: 25000,
      balanceDueMinor: 25000,
    })
    .returning();
  const accounting = new AccountingService(new DrizzleAccountingStore(db));
  assert.equal((await accounting.processEvents({ id: workspaceId, defaultCurrency: 'NGN' })).posted, 1);
  const workspace = { id: workspaceId, defaultCurrency: 'NGN' };
  const statements = new BankStatementService(new DrizzleAccountingStore(db));
  const { accounts } = await accounting.chart(workspace, '2026-01-31');
  const bank = accounts.find(a => a.systemKey === 'bank');
  const input = {
    accountId: bank.id,
    currency: 'NGN',
    from: '2026-01-01',
    to: '2026-01-31',
    opening: '0',
    closing: '250',
    delimiter: ',',
    dateFormat: 'YYYY-MM-DD',
    columns: { date: 'Date', reference: 'Reference', debit: 'Debit', credit: 'Credit', currency: 'Currency' },
    csv: 'Date,Reference,Debit,Credit,Currency\n2026-01-10,QA-1,,250,NGN',
  };
  const preview = await statements.preview(workspaceId, input);
  const commit = () => statements.commit(workspaceId, session.user.id, { ...input, fingerprint: preview.fingerprint });
  const [batch, retry] = await Promise.all([commit(), commit()]);
  assert.equal(batch.id, retry.id);
  assert.equal((await statements.list(workspaceId, 1)).length, 1);
  assert.equal((await statements.detail(workspaceId, batch.id)).ledger.length, 0);
  const [pending] = await db
    .insert(payments)
    .values({
      workspaceId,
      invoiceId: invoice.id,
      customerId: customer.id,
      status: 'pending',
      provider: 'manual',
      method: 'bank_transfer',
      currency: 'NGN',
      amountMinor: 25000,
      paymentDate: '2026-01-10',
      reference: 'QA-1',
    })
    .returning();
  const repo = new DrizzlePaymentRepository(db);
  await repo.applyPaymentMutation(workspaceId, await repo.getPayment(workspaceId, pending.id), { status: 'succeeded' });
  assert.equal((await accounting.processEvents(workspace)).posted, 1);
  const review = await statements.detail(workspaceId, batch.id);
  const match = () =>
    statements.review(workspaceId, session.user.id, batch.id, {
      version: 1,
      action: { kind: 'match', lineId: batch.lines[0].id, ledgerId: review.ledger[0].id, amountMinor: 25000 },
    });
  const decisions = await Promise.allSettled([match(), match()]);
  assert.equal(decisions.filter(d => d.status === 'fulfilled').length, 1);
  assert.equal(decisions.find(d => d.status === 'rejected').reason.status, 409);
  const signed = await statements.review(workspaceId, session.user.id, batch.id, { version: 2, action: { kind: 'sign' } });
  assert.equal(signed.differenceMinor, 0);
  assert.equal(signed.statement.status, 'signed');
  const trial = await accounting.report(workspace, 'trial_balance', input.from, input.to);
  assert.equal(trial.rows.find(r => r.accountId === bank.id).debitMinor, 25000);
  assert.equal(trial.rows.at(-1).debitMinor, trial.rows.at(-1).creditMinor);
  const mapping = { format: 'xlsx', sheet: 'wallet', dateBasis: 'value' };
  const preset = { name: 'Wallet fixture', mapping };
  const savedPresets = await statements.changePreset(workspaceId, preset);
  const workbook = { accountId: bank.id, currency: 'NGN', ...mapping, xlsx: walletWorkbook({ savings: true }).toString('base64') };
  const checked = await statements.preview(workspaceId, workbook);
  const wallet = await statements.commit(workspaceId, session.user.id, { ...workbook, fingerprint: checked.fingerprint });
  assert.equal(wallet.source, 'wallet-value');
  const overlap = await statements.preview(workspaceId, { ...workbook, sheet: 'savings' });
  assert.equal(overlap.overlap.id, wallet.id);
  assert.equal(overlap.overlap.repeat, false);
  const settlements = new SettlementService(new DrizzleSettlementStore(db), statements);
  const payout = { provider: 'paystack', json: JSON.stringify(paystackReport()) };
  const before = await settlements.preview(workspaceId, payout);
  assert.ok(before.lines.every(row => row.issues.includes('No payment found')));
  const savePayout = () => settlements.commit(workspaceId, session.user.id, { ...payout, fingerprint: before.fingerprint });
  const [saved, duplicate] = await Promise.all([savePayout(), savePayout()]);
  assert.equal(saved.id, duplicate.id);
  assert.equal((await settlements.list(workspaceId, 1)).length, 1);
  const other = paystackReport();
  other.settlement.id = 600;
  const repeated = await settlements.preview(workspaceId, { ...payout, json: JSON.stringify(other) });
  assert.ok(repeated.lines.every(row => row.issues.some(issue => issue.includes('Duplicate'))));
  const mappedAccount = (number, name, parent, accountClass = 'asset') =>
    accounting.saveAccount(workspace, {
      number,
      name,
      accountClass,
      parentId: accounts.find(a => a.number === parent).id,
      isGroup: false,
      currency: null,
      archived: false,
    });
  const destination = await mappedAccount('1202', 'Payout bank', '1200');
  const processor = await mappedAccount('1221', 'Paystack clearing', '1200');
  const feeLedger = await mappedAccount('5121', 'Paystack fees', '5100', 'expense');
  const { routes } = await accounting.paymentMapping(workspace);
  routes.paystack = { bankId: destination.id, clearingId: processor.id, feeId: feeLedger.id };
  await accounting.updatePaymentMapping(workspace, { revision: 0, routes, reason: 'Route Paystack' }, session.user.id);
  for (const row of paystackReport().transactions) {
    const amountMinor = row.requested_amount ?? row.amount;
    const customerFeeMinor = row.amount - amountMinor;
    const [bill] = await db
      .insert(invoices)
      .values({
        workspaceId,
        customerId: customer.id,
        invoiceNumber: row.reference,
        publicToken: randomUUID(),
        status: 'sent',
        currency: 'NGN',
        issueDate: '2026-01-05',
        dueDate: '2026-02-10',
        totalMinor: amountMinor,
        balanceDueMinor: amountMinor,
      })
      .returning();
    const payment = await repo.createPayment({
      workspaceId,
      invoiceId: bill.id,
      customerId: customer.id,
      status: 'pending',
      provider: 'paystack',
      method: 'paystack',
      currency: 'NGN',
      amountMinor,
      paymentDate: '2026-01-06',
      reference: row.reference,
    });
    await repo.applyPaymentMutation(workspaceId, payment, {
      status: 'succeeded',
      feeMinor: row.fees - customerFeeMinor,
      providerTransactionId: String(row.id),
      metadata: { gatewayCapture: { chargedMinor: row.amount, customerFeeMinor } },
    });
  }
  assert.equal((await accounting.processEvents(workspace)).posted, 4);
  const linked = await settlements.detail(workspaceId, saved.id);
  assert.ok(linked.lines.every(l => !l.issues.length && l.journals.length === 1));
  assert.equal(linked.transfer.bankId, destination.id);
  assert.equal(linked.transfer.clearingId, processor.id);
  const payoutBalances = async () => (await accounting.chart(workspace, '2026-01-31')).accounts;
  const pendingPayout = await payoutBalances();
  assert.equal(pendingPayout.find(a => a.id === processor.id).balanceMinor, 25000);
  assert.equal(pendingPayout.find(a => a.id === feeLedger.id).balanceMinor, 400);
  const transfer = () => settlements.transfer(workspaceId, saved.id, session.user.id, linked.transfer.token);
  const postedTransfers = await Promise.all([transfer(), transfer()]);
  assert.equal(postedTransfers[0].journalId, postedTransfers[1].journalId);
  const deposited = await payoutBalances();
  assert.equal(deposited.find(a => a.id === processor.id).balanceMinor, 0);
  assert.equal(deposited.find(a => a.id === destination.id).balanceMinor, 25000);
  const payoutStatement = { ...input, accountId: destination.id, csv: input.csv.replace('2026-01-10', linked.date) };
  const mappedPreview = await statements.preview(workspaceId, payoutStatement);
  assert.equal(mappedPreview.fingerprint !== preview.fingerprint, true);
  await assert.rejects(settlements.void(workspaceId, saved.id, session.user.id, 'Cannot void posted transfer'), /Reverse/);
  assert.equal(linked.customerFeeMinor, 100);
  assert.equal(linked.merchantFeeMinor, 400);
  assert.equal(new Set(linked.lines.map(l => l.invoiceId)).size, 2);
  assert.equal((await savePayout()).id, saved.id);
  const native = paystackPages();
  const retryPages = { provider: 'paystack', json: JSON.stringify(native.summary), payoutId: '501', pages: native.pages.map(page => JSON.stringify(page)) };
  assert.equal((await settlements.commit(workspaceId, session.user.id, { ...retryPages, fingerprint: before.fingerprint })).id, saved.id);
  const [firstPage, secondPage] = flutterwavePages();
  const multiPage = { provider: 'flutterwave', json: JSON.stringify(firstPage), pages: [JSON.stringify(secondPage)] };
  const detailPreview = await settlements.preview(workspaceId, multiPage);
  const dueReport = await settlements.commit(workspaceId, session.user.id, { ...multiPage, fingerprint: detailPreview.fingerprint });
  assert.equal(dueReport.dateBasis, 'due');
  const totals = await settlements.totals(workspaceId);
  assert.deepEqual(
    totals.map(row => [row.provider, row.currency, row.payouts, row.netMinor]),
    [
      ['flutterwave', 'USD', 1, 3030],
      ['paystack', 'NGN', 1, 25000],
    ],
  );
  assert.equal((await repo.listPayments(workspaceId)).length, 3);
  const adminRole = (await source.store.listRoles(workspaceId)).find(role => role.key === 'admin');
  async function reviewer(name) {
    const email = name + '@example.test';
    const { temporaryPassword, member } = await source.auth.inviteMember(workspaceId, { email, name, roleId: adminRole.id }, session.user);
    await source.auth.login({ email, password: temporaryPassword });
    return member.id;
  }
  const alice = await reviewer('Alice'),
    bob = await reviewer('Bob');
  const rule = {
    currency: 'NGN',
    fromMinor: 0,
    reviewHours: 1,
    steps: [
      { kind: 'role', id: adminRole.id },
      { kind: 'user', id: bob },
    ],
  };
  const policy = await crm.saveExpensePolicy(workspaceId, session.user.id, { version: 0, bands: [rule] });
  const claim = await crm.createExpense(workspaceId, session.user.id, {
    title: 'Courier',
    amountMinor: 500,
    currency: 'NGN',
    expenseDate: '2026-05-04',
    paymentMode: 'cash',
    notes: '',
    reference: '',
    isBillable: false,
  });
  const approve = () => crm.updateExpenseStatus(workspaceId, claim.id, alice, 'approved', '', claim.approval.token);
  const attempts = await Promise.allSettled([approve(), approve()]);
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(a => a.status === 'rejected').reason.status, 409);
  const overdue = new Date(Date.now() + 7200000);
  const reminders = await Promise.all([crm.remindExpenseApprovals(overdue), crm.remindExpenseApprovals(overdue)]);
  assert.equal(reminders[0] + reminders[1], 2);
  const waiting = await crm.getExpense(workspaceId, claim.id);
  assert.equal(waiting.status, 'submitted');
  assert.deepEqual(waiting.approval.approvedBy, [alice]);
  assert.equal(waiting.approval.remindedAt, overdue.toISOString());
  assert.equal((await accounting.processEvents(workspace)).posted, 0);
  // Import the worker handler without starting queues or cron tasks.
  process.env.NODE_ENV = 'test';
  const { processRecurringScanJob } = await import('../../worker/dist/index.js');
  const billing = new DrizzleBillingStore(db, crm, new DrizzlePmStore(db));
  const discountPolicy = await billing.finance.savePolicy(workspaceId, session.user.id, 'discount', {
    version: 0,
    bands: [{ ...rule, steps: [{ kind: 'user', id: alice }] }],
  });
  const date = '2026-03-10';
  const schedule = await billing.createRecurringInvoice(workspaceId, session.user.id, {
    customerId: customer.id,
    title: 'Recovery check',
    nextRunDate: date,
    frequency: 'monthly',
    currency: 'NGN',
    maxOccurrences: 1,
    discountType: 'fixed',
    discountValue: 200,
    items: [{ name: 'Services', quantity: 1, unitPriceMinor: 10000 }],
  });
  await billing.updateRecurringInvoice(workspaceId, schedule.id, { title: 'Edited schedule' }, true, bob);
  const scan = db => processRecurringScanJob(db, 'http://localhost', date);
  assert.equal((await scan(db)).invoicesGenerated, 0);
  assert.equal((await billing.runDueRecurringInvoices(workspaceId, date)).generated.length, 0);
  const requests = await billing.finance.list(workspaceId);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.documentId, schedule.id);
  assert.equal(request.approval.submitterId, bob);
  assert.equal(request.documentTotalMinor, 9800);
  assert.equal(request.details.pricing.discountMinor, 200);
  assert.equal(request.details.pricing.lines[0].name, 'Services');
  const { revision } = await billing.finance.get(workspaceId, request.id);
  const reviewed = {
    ...request,
    status: 'approved',
    approval: { ...request.approval, approvedBy: [alice] },
    decisions: [{ actorId: alice, at: new Date().toISOString(), decision: 'approve' }],
  };
  assert.deepEqual((await Promise.all([1, 2].map(() => billing.finance.replace(workspaceId, revision, reviewed)))).sort(), [false, true]);

  // Orders and delivery notes are commitments, not accounting events.
  const buyer = new Procurement(crm, workspaceId, session.user.id);
  const supplier = await buyer.supplier({
    name: 'Frames Ltd',
    currency: 'NGN',
    contact: 'Store',
    joinedDate: '2026-06-01',
    phone: '+2348012345678',
    address: '',
    email: 'billing@example.test',
  });
  const members = await source.auth.listMembers(workspaceId);
  const order = await buyer.order(
    { supplierId: supplier.id, requestId: randomUUID(), notes: '', orderDate: '2026-07-01', lines: [{ name: 'Frames', quantity: 10, unitPriceMinor: 2000 }] },
    members,
  );
  const reviewOrder = (actor, reviewToken) =>
    new Procurement(crm, workspaceId, actor).decide(order.id, { status: 'approved', reviewToken, reason: '' }, members);
  const step = await reviewOrder(alice, order.approval.token);
  await reviewOrder(bob, step.approval.token);
  const lineId = order.lines[0].id;
  const deliveries = await Promise.allSettled(
    ['A', 'B'].map(reference => buyer.receive(order.id, { requestId: randomUUID(), reference, receivedOn: '2026-07-02', lines: [{ lineId, quantity: 6 }] })),
  );
  assert.equal(deliveries.filter(d => d.status === 'fulfilled').length, 1);
  assert.equal((await accounting.processEvents(workspace)).posted, 0);
  const taxReviews = new TaxReviews(new DrizzleTaxReviewStore(db), accounting);
  const sample = { input: { ...sampleTaxReview, reverse: true, creditBps: 2000 }, baseVersion: 0, requestId: randomUUID() };
  const [taxA, taxB] = await Promise.all([1, 2].map(() => taxReviews.save(workspace, session.user.id, sample)));
  assert.deepEqual(taxA, taxB);
  assert.equal(taxA.result.balanceMinor, 19600000);
  await assert.rejects(taxReviews.save(workspace, session.user.id, { ...sample, requestId: randomUUID() }), /Version/);
  assert.equal((await accounting.processEvents(workspace)).posted, 0);
  const pendingTax = await taxReviews.change(workspace, session.user.id, { action: 'submit', revision: 0, version: 1, reason: 'Review Nigerian policy' });
  const beforeBill = await accounting.chart(workspace, '2026-12-31');
  const balance = (chart, key) => chart.accounts.find(row => row.systemKey === key).balanceMinor;
  const invoiceInput = {
    requestId: randomUUID(),
    expenseDate: '2026-07-02',
    dueOn: '2026-08-02',
    reference: 'FR-1',
    notes: '',
    lines: [{ lineId, quantity: 6, unitPriceMinor: 2000 }],
  };
  const results = await Promise.all([buyer.bill(order.id, invoiceInput), buyer.bill(order.id, invoiceInput)]);
  assert.equal(results.filter(r => r.created).length, 1);
  const bill = results[0].expense;
  const firstApproval = await crm.updateExpenseStatus(workspaceId, bill.id, alice, 'approved', '', bill.approval.token);
  assert.equal((await accounting.processEvents(workspace)).posted, 0);
  await crm.updateExpenseStatus(workspaceId, bill.id, bob, 'approved', '', firstApproval.expense.approval.token);
  assert.equal((await accounting.processEvents(workspace)).posted, 1);
  const paymentInput = { requestId: randomUUID(), postingDate: '2026-07-03', reference: 'FR-PAY', amountMinor: 4500, method: 'bank_transfer' };
  await Promise.all([1, 2].map(() => crm.recordExpenseVendorPayment(workspaceId, bill.id, session.user.id, paymentInput)));
  assert.equal((await accounting.processEvents(workspace)).posted, 1);
  const afterBill = await accounting.chart(workspace, '2026-12-31');
  assert.equal(balance(afterBill, 'expense') - balance(beforeBill, 'expense'), 12000);
  assert.equal(balance(afterBill, 'payable') - balance(beforeBill, 'payable'), -7500);

  const [fxInvoice] = await db
    .insert(invoices)
    .values({
      workspaceId,
      customerId: customer.id,
      invoiceNumber: 'FX-RESTORE',
      publicToken: randomUUID(),
      currency: 'USD',
      exchangeRateMicros: 1500000000,
      issueDate: '2026-08-01',
      dueDate: '2026-09-01',
      status: 'sent',
      totalMinor: 10000,
      balanceDueMinor: 10000,
    })
    .returning();
  const fxReceipt = await repo.createPayment({
    workspaceId,
    invoiceId: fxInvoice.id,
    customerId: customer.id,
    status: 'pending',
    provider: 'manual',
    method: 'bank_transfer',
    currency: 'USD',
    amountMinor: 4000,
    paymentDate: '2026-08-15',
    reference: 'FX-RECEIPT',
    metadata: { settlementRateMicros: 1600000000 },
  });
  await repo.applyPaymentMutation(workspaceId, fxReceipt, { status: 'succeeded' });
  assert.deepEqual(await accounting.processEvents(workspace), { posted: 2, failed: 0 });
  const rateCheck = { currency: 'USD', through: '2026-08-31', rateMicros: 1550000000 };
  const fxReview = await accounting.fxPreview(workspace, rateCheck);
  assert.equal(fxReview.positions[0].adjustmentMinor, 300000);
  assert.equal(fxReview.movements[0].realizedMinor, 400000);
  const valuePeriod = () => accounting.revalue(workspace, session.user.id, { ...rateCheck, reason: 'Review before backup', token: fxReview.token });
  const valuations = await Promise.allSettled([valuePeriod(), valuePeriod()]);
  assert.equal(valuations.filter(v => v.status === 'fulfilled').length, 1);
  const valued = await accounting.fxPreview(workspace, rateCheck);
  assert.equal(valued.positions[0].adjustmentMinor, 0);
  assert.equal(valued.history.length, 1);

  const department = await new DrizzlePmStore(db).createTeam(workspaceId, session.user.id, {
    name: 'Planning',
    description: '',
    color: '#5162cc',
    icon: 'users',
  });
  const directory = new DrizzlePmStore(db);
  assert.equal((await directory.listTeamsForUser(workspaceId, session.user.id)).find(t => t.id === department.id).isMember, true);
  assert.equal((await directory.listTeamsForUser(workspaceId, randomUUID())).find(t => t.id === department.id).isMember, false);
  assert.deepEqual(await directory.listTeamsForUser(randomUUID(), session.user.id), []);
  const planning = new Planning(new DrizzlePlanningStore(db));
  const planScope = { currency: 'USD', basis: 'native', month: '2026-08' };
  const planReview = await planning.review(workspace, planScope);
  const sale = planReview.postings.find(p => p.incomeMinor === 10000);
  assert.ok(sale);
  const savePlan = () =>
    planning.save(workspace, session.user, {
      ...planScope,
      requestId: randomUUID(),
      baseVersion: 0,
      reason: 'Planning drill',
      targets: [{ unitId: department.id, incomeMinor: 12000, expenseMinor: 2000 }],
      allocations: [{ journalId: sale.journalId, shares: [{ unitId: department.id, bps: 10000 }] }],
    });
  const writes = await Promise.allSettled([savePlan(), savePlan()]);
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1);
  const budget = (await planning.review(workspace, planScope)).version;
  assert.equal(budget.version, 1);
  const assetCommand = {
    action: 'acquire',
    tag: 'FA-001',
    name: 'Office scanner',
    evidence: 'INV-SCAN',
    policyReference: 'Sample asset policy',
    rounding: 'cumulative_half_up',
    acquiredOn: '2026-09-01',
    inService: '2026-09-01',
    costMinor: 10001,
    residualMinor: 0,
    lifeMonths: 3,
    policy: 'monthly',
    costId: accounts.find(a => a.number === '1740').id,
    accumulatedId: accounts.find(a => a.number === '1780').id,
    expenseId: accounts.find(a => a.number === '5110').id,
    source: { kind: 'purchase', paymentId: bank.id },
  };
  const assetPost = async command => ({ command, requestId: randomUUID(), token: (await accounting.previewAsset(workspace, command)).token });
  const purchased = await accounting.postAsset(workspace, session.user, await assetPost(assetCommand));
  const runAsset = await assetPost({ action: 'depreciate', revision: 1, assetId: purchased.assetId, through: '2026-09-30' });
  const runs = await Promise.all([accounting.postAsset(workspace, session.user, runAsset), accounting.postAsset(workspace, session.user, runAsset)]);
  assert.deepEqual(runs[0], runs[1]);
  const fixed = await accounting.fixedAssets(workspace);
  assert.equal(fixed.assets[0].bookMinor, 6667);
  assert.ok(fixed.reconciliation.every(row => row.differenceMinor === 0));
  const january = await accounting.previewPeriod(workspace, input.to, true);
  assert.equal(january.snapshot.signedStatements, 1);
  const januaryClose = await accounting.decidePeriod(workspace, session.user, {
    action: 'close',
    revision: 0,
    through: input.to,
    checkBank: true,
    token: january.snapshot.token,
    reason: 'January signed',
    exceptionNote: 'Review unmatched transactions',
  });
  function inboxFor(db) {
    const pm = new DrizzlePmStore(db);
    const contacts = new DrizzleCrmStore(db, pm, key);
    return new Conversations(
      new DrizzleConversationStore(db),
      new DrizzleHelpdeskStore(db, env, contacts, pm, new DrizzleBillingStore(db, contacts, pm)),
      new DrizzleNotificationStore(db),
      contacts,
      pm,
    );
  }
  const automation = new AutomationService(new DrizzleAutomationStore(db), { pmStore: new DrizzlePmStore(db) });
  const migrated = await automation.getRule(workspaceId, legacyRule);
  assert.equal(migrated.version, 1);
  const simulation = await automation.simulate(workspaceId, migrated, { ticketNumber: 'A1' });
  assert.equal(simulation.actions[0].preview.title, 'Ticket A1');
  assert.equal((await automation.listRuns(workspaceId)).length, 0);
  const live = await automation.dispatch(workspaceId, 'ticket.created', { ticketNumber: 'A1' });
  assert.equal(live[0].ruleVersion, 1);
  assert.equal(live[0].status, 'succeeded');
  const edited = await automation.updateRule(workspaceId, legacyRule, { name: 'Updated alert' });
  const workflowDraft = { ...edited.history[0].workflow, name: 'Pending alert' };
  const races = await Promise.allSettled(
    [1, 2].map(() => automation.updateRule(workspaceId, legacyRule, { action: 'draft', revision: 1, workflow: workflowDraft })),
  );
  assert.equal(races.filter(r => r.status === 'fulfilled').length, 1);
  const versionsForTiming = new DrizzleAutomationStore(db);
  function workflowEngine(db, auth) {
    const rules = new DrizzleAutomationStore(db);
    const mailer = new AutomationService(rules, { pmStore: new DrizzlePmStore(db) });
    return new WorkflowExecutions(new DrizzleExecutionStore(db), rules, {
      auth,
      plan: (ws, run, action) => mailer.prepareAction(ws, run.definition, action, run.payload),
    });
  }
  const engine = workflowEngine(db, source.auth);
  const workflowPolicy = await engine.setPolicy(workspaceId, session.user.id, {
    name: 'Check alert',
    version: 0,
    reviewerId: alice,
    timeoutHours: 12,
    onReject: 'cancel',
  });
  assert.equal(workflowPolicy.version, 1);
  const timedDraft = await versionsForTiming.createRule(
    workspaceId,
    {
      ...workflowDraft,
      name: 'After restart',
      timing: { timezone: 'UTC', days: [0, 1, 2, 3, 4, 5, 6], opens: 0, closes: 24, holidays: [], limit: 1, stopOnClose: true, stopOnReply: true },
      actions: [
        {
          ...workflowDraft.actions[0],
          delayMinutes: 1,
          approval: { policyId: workflowPolicy.id, version: 1, request: 'Verify the alert before notifying staff' },
        },
      ],
    },
    true,
  );
  const timed = await versionsForTiming.updateRule(workspaceId, timedDraft.id, { action: 'publish', revision: 0 }, session.user.id);

  assert.equal(await engine.start(workspaceId, timed, { ticketNumber: 'A2', eventId: 'recovery' }, new Date(Date.now() - 120000)), true);
  await engine.tick(workspaceId);
  assert.equal((await engine.list(workspaceId))[0].state, 'approval');
  const notifications = new DrizzleNotificationStore(db);
  const { dto: sent } = await notifications.createDeliveryLog({
    workspaceId,
    customerId: customer.id,
    provider: 'fixture',
    channel: 'email',
    recipient: 'client@example.test',
    subject: 'Review',
    bodyPreview: 'Example',
    eventType: 'invoice.sent',
  });
  await notifications.updateDeliveryLog(workspaceId, sent.id, { status: 'sent', providerMessageId: '<review@studio.test>' });
  await db
    .insert(emailPipingConfigs)
    .values({ workspaceId, enabled: true, imapHost: 'imap.example.test', imapUser: 'inbox@example.test' })
    .onConflictDoUpdate({ target: emailPipingConfigs.workspaceId, set: { enabled: true, imapHost: 'imap.example.test', imapUser: 'inbox@example.test' } });
  async function replay(db, expected) {
    const cursors = [];
    const result = await processImapPipingJob(db, key, () => ({
      connect: async () => {},
      logout: async () => {},
      markSeen: async () => {},
      checkpoint: { lastUid: '7', validity: '2' },
      listUnseen: async cursor => {
        cursors.push(cursor?.lastUid);
        return [
          {
            uid: '7',
            fromEmail: 'client@example.test',
            fromName: 'Client',
            subject: 'Re: Review',
            messageId: '<response@studio.test>',
            inReplyTo: '<review@studio.test>',
            bodyText: 'Received',
            bodyHtml: '',
            files: [{ name: 'note.txt', size: 2, content: 'b2s=' }],
          },
        ];
      },
    }));
    assert.deepEqual(result.errors, []);
    assert.equal(result.repliesAdded, expected);
    assert.deepEqual(cursors, [expected ? undefined : '7']);
  }
  await replay(db, 1);
  const inbox = inboxFor(db);
  const [thread] = await inbox.list(session);
  const claims = await Promise.all(
    [1, 2].map(() => inbox.change(session, thread.id, { revision: 0, note: { body: 'Internal review', mentions: [session.user.id] } })),
  );
  assert.equal(claims.filter(result => result.revision === 1).length, 1);
  assert.equal(claims.filter(result => result.status === 409).length, 1);
  const pendingMail = {
    id: randomUUID(),
    requestId: randomUUID(),
    authorId: session.user.id,
    threadId: thread.id,
    recipient: 'client@example.test',
    customerId: customer.id,
    contactId: null,
    body: 'Unsent',
    subject: 'Review',
    state: 'scheduled',
    reason: '',
    sendAt: new Date(Date.now() - 1000).toISOString(),
  };
  const replyStore = new DrizzleReplyStore(db);
  assert.ok(await replyStore.save(workspaceId, pendingMail));
  const archivedLink = await inbox.convert(session, thread.id, { kind: 'lead', messageId: sent.id, revision: 1 });
  const settings = {
    enabled: false,
    destination: 'local',
    frequency: 'daily',
    hourUtc: 2,
    dayOfWeek: 0,
    dayOfMonth: 1,
    includeFiles: true,
    includeSecrets: true,
    retentionCount: 5,
    retentionDays: 30,
    migrationPassphrase,
  };
  await backup.updateSettings(workspaceId, settings);
  const storageKey = 'workspaces/' + workspaceId + '/files/example';
  await db.insert(files).values({ workspaceId, name: 'example.txt', storageKey });
  await assert.rejects(backup.createBackup(workspaceId, { trigger: 'manual' }), /Attachment missing/);
  const { lastRunAt } = await backup.getSettings(workspaceId);
  await storage.putObject(storageKey, attachment);
  const local = await backup.createBackup(workspaceId, { trigger: 'manual', retryLastRunAt: lastRunAt });
  const legacyArchive = JSON.parse(gunzipSync((await backup.getRunArchive(workspaceId, local.id)).bytes));
  assert.equal(legacyArchive.tables.sessions, undefined);
  assert.equal(JSON.stringify(legacyArchive).includes(pushEndpointEnc), false);
  delete legacyArchive.manifest.checksumVersion;
  legacyArchive.manifest.checksumSha256 = digest(JSON.stringify({ tables: legacyArchive.tables, files: legacyArchive.files }));
  assert.ok(backup.validateArchive(Buffer.from(JSON.stringify(legacyArchive)), migrationPassphrase).valid);
  await backup.testS3(workspaceId);
  await backup.updateSettings(workspaceId, { ...settings, destination: 's3' });
  const deploymentRun = await backup.createBackup(workspaceId, { trigger: 'manual' });
  const connection = {
    mode: 'workspace',
    version: null,
    location: { bucket: 'drill', region: 'auto', prefix: 'owner', endpoint: env.BACKUP_S3_ENDPOINT, forcePathStyle: true },
    credentials: { accessKeyId: randomUUID(), secretAccessKey: randomUUID() },
  };
  const { testId } = await backup.s3.test(workspaceId, session.user.id, connection);
  const activations = await Promise.allSettled([1, 2].map(() => backup.s3.activate(workspaceId, session.user.id, connection, testId)));
  assert.equal(activations.filter(a => a.status === 'fulfilled').length, 1);
  const activeS3 = await backup.s3.status(workspaceId);
  assert.equal(activeS3.mode, 'workspace');
  assert.ok(await backup.getRunArchive(workspaceId, deploymentRun.id));
  const remote = await backup.createBackup(workspaceId, { trigger: 'manual' });
  const { bytes } = await backup.getRunArchive(workspaceId, remote.id);
  assert.equal(objects.size, 2);
  assert.ok([...objects.keys()].some(k => k.startsWith('/drill/owner/backups/')));
  const storedS3 = (await source.store.getWorkspaceById(workspaceId)).settingsJson.backupS3;
  assert.equal(JSON.stringify(storedS3).includes(connection.credentials.accessKeyId), false);
  assert.equal(JSON.stringify(storedS3).includes(connection.credentials.secretAccessKey), false);
  assert.equal(gunzipSync(bytes).toString().includes(storedS3.targets[0].credentialsEnc), false);
  assert.equal(JSON.parse(gunzipSync(bytes)).tables.workspaces[0].settingsJson.backupS3, undefined);
  const portable = services('portable', randomUUID());
  await portable.backup.restoreArchive(bytes, { migrationPassphrase });
  assert.deepEqual(await portable.store.listUserSessions(session.user.id), []);
  assert.equal((await portable.backup.s3.status(workspaceId)).mode, 'disconnected');
  assert.equal((await portable.backup.getSettings(workspaceId)).s3Available, false);
  const corrupt = JSON.parse(gunzipSync(bytes));
  corrupt.tables.workspaces[0].name = 'Invalid replacement';
  await assert.rejects(
    portable.backup.restoreArchive(Buffer.from(JSON.stringify(corrupt)), { targetWorkspaceId: workspaceId, migrationPassphrase }),
    /checksum/,
  );

  async function exerciseQueue(app, db) {
    // Use only the isolated dump database. There must be no external polling or dispatch.
    await db.update(emailPipingConfigs).set({ enabled: false });
    const redisPassword = randomUUID();
    const redis = docker('run', '-d', '--rm', '-p', '127.0.0.1::6379', 'redis:7-alpine', 'redis-server', '--requirepass', redisPassword);
    let worker, http, queue, events, billingQueue, billingEvents;
    async function stopWorker() {
      if (!worker || worker.exitCode !== null || worker.signalCode) return;
      const exited = once(worker, 'exit');
      const deadline = setTimeout(() => worker.kill('SIGKILL'), 10000);
      worker.kill('SIGTERM');
      try {
        await exited;
      } finally {
        clearTimeout(deadline);
      }
    }
    try {
      const port = Number(docker('port', redis, '6379/tcp').split(':').pop());
      const connection = { host: '127.0.0.1', port, password: redisPassword };
      http = serve({
        fetch: req =>
          ['/api/v1/auth/internal/automations/tick', '/api/v1/auth/internal/reports/tick', '/api/v1/auth/internal/reminders/tick'].includes(
            new URL(req.url).pathname,
          )
            ? app.fetch(req)
            : new Response('{}'),
        hostname: '127.0.0.1',
        port: 0,
      });
      await once(http, 'listening');
      queue = new Queue('crm-helpdesk', { connection });
      events = new QueueEvents('crm-helpdesk', { connection });
      await events.waitUntilReady();
      await queue.pause();
      billingQueue = new Queue('crm-billing', { connection });
      billingEvents = new QueueEvents('crm-billing', { connection });
      await billingEvents.waitUntilReady();
      await billingQueue.pause();
      const launch = () =>
        spawn(process.execPath, ['apps/worker/dist/index.js'], {
          stdio: 'inherit',
          env: {
            DATABASE_URL: url('dump'),
            REDIS_URL: 'redis://:' + redisPassword + '@127.0.0.1:' + port,
            INTERNAL_API_URL: 'http://127.0.0.1:' + http.address().port,
            ENCRYPTION_KEY: key,
            STORAGE_LOCAL_DIR: temp,
            GOTENBERG_URL: 'http://127.0.0.1:1',
          },
        });
      worker = launch();
      for (let i = 0; i < 150 && !(await queue.getJobScheduler('resume-workflows')); i++) await sleep(100);
      assert.ok(await queue.getJobScheduler('resume-workflows'));
      await stopWorker();
      assert.equal(worker.exitCode, 0);
      assert.ok(await billingQueue.getJobScheduler('scheduled-reports'));
      assert.ok(await billingQueue.getJobScheduler('reminder-delivery'));
      const reminderJob = await billingQueue.add('reminders:tick', {});
      const job = await queue.add('workflows:tick', {});
      const reportJobs = await Promise.all([1, 2].map(() => billingQueue.add('reports:tick', {})));
      worker = launch();
      await queue.resume();
      await billingQueue.resume();
      await job.waitUntilFinished(events, 30000);
      assert.deepEqual(await reminderJob.waitUntilFinished(billingEvents, 30000), { processed: 0 });
      await Promise.all(reportJobs.map(job => job.waitUntilFinished(billingEvents, 30000)));
      console.log('Workflow queue resumed after worker restart');
    } finally {
      await stopWorker();
      await Promise.allSettled([events?.close(), queue?.close(), billingEvents?.close(), billingQueue?.close()]);
      http?.closeAllConnections();
      http?.close();
      docker('rm', '-f', redis);
    }
  }
  async function verify({ db, store, auth, secret, storage }, withQueue = false) {
    const [restoredReminder] = await new DrizzleReminderStore(db).list(workspaceId);
    assert.deepEqual(restoredReminder, reminder);
    const restoredLayouts = (await store.getUserById(session.user.id)).prefsJson.dashboardLayouts;
    assert.deepEqual(restoredLayouts, dashboardLayouts);
    assert.deepEqual(personalLayoutsSchema.parse(restoredLayouts), dashboardLayouts);
    assert.deepEqual((await store.getWorkspaceById(workspaceId)).settingsJson.dashboardTemplates, dashboardTemplates);
    assert.deepEqual((await store.getWorkspaceById(workspaceId)).settingsJson.dashboardGoals, dashboardGoals);
    const [restoredReport] = await new DrizzleSavedReportStore(db).list(workspaceId, savedReport.id);
    assert.equal(restoredReport.revision, savedReport.revision);
    assert.equal(restoredReport.ownerId, session.user.id);
    assert.deepEqual(restoredReport.query, reportDefinition.query);
    const restoredSchedules = new DrizzleReportScheduleStore(db);
    const restoredSchedule = await restoredSchedules.get(workspaceId, savedReport.id, true);
    assert.deepEqual(restoredSchedule.config, { ...scheduled.config, paused: secret !== key });
    if (secret !== key) {
      assert.equal(restoredSchedule.nextAt, null);
      assert.equal(restoredSchedule.fileEnc, null);
      assert.equal(restoredSchedule.runId, null);
    }
    await replay(db, 0);
    const [conversation] = await inboxFor(db).list(session);
    const replies = conversation.messages.filter(m => m.body === 'Received');
    assert.equal(replies.length, 1);
    const receipt = replies[0].attachments[0].receiptId;
    assert.equal((await inboxFor(db).download(session, thread.id, receipt, 0)).bytes.toString(), 'ok');
    assert.equal(await inboxFor(db).download(session, 'wrong', receipt, 0), null);
    const executionStore = new DrizzleExecutionStore(db);
    const [pending] = await executionStore.list(workspaceId);
    assert.equal(pending.state, 'approval');
    const approvals = workflowEngine(db, auth);
    assert.equal((await approvals.list(workspaceId, bob)).length, 0);
    const [assigned] = await approvals.list(workspaceId, alice);
    assert.deepEqual(assigned.reviews[0].policy, workflowPolicy);
    const decision = { revision: pending.revision, decision: 'approve', requestId: pending.reviews[0].id, comment: 'Verified' };
    assert.equal(await approvals.decide(workspaceId, pending.id, session.user.id, decision), 403);
    const decisionResults = await Promise.all([1, 2].map(() => approvals.decide(workspaceId, pending.id, alice, decision)));
    assert.deepEqual(decisionResults.sort(), [200, 409]);
    assert.deepEqual(conversation.links, [archivedLink]);
    const restoredReplies = new DrizzleReplyStore(db);
    assert.equal((await restoredReplies.get(workspaceId, pendingMail.id)).state, 'scheduled');
    const mailbox = [];
    const emailTransports = new EmailTransportRegistry({
      smtp: {
        provider: 'smtp',
        async send(_cfg, message) {
          mailbox.push(message);
          return { provider: 'smtp', messageId: randomUUID() };
        },
      },
    });
    const app = createApp({ db, emailTransports, env: { ...env, ENCRYPTION_KEY: secret, STORAGE_LOCAL_DIR: temp } });
    const tick = (sig, ts) =>
      app.request('/api/v1/auth/internal/automations/tick', { method: 'POST', headers: { 'x-crm-worker-sig': sig, 'x-crm-worker-ts': ts } });
    const ts = String(Date.now());
    assert.equal((await tick('invalid', ts)).status, 401);
    const signature = createHmac('sha256', secret)
      .update('automation-tick:' + ts)
      .digest('hex');
    if (withQueue) {
      await new DrizzleNotificationStore(db).upsertEmailConfig(workspaceId, {
        provider: 'smtp',
        enabled: true,
        fromName: 'QA',
        fromEmail: 'qa@example.test',
        smtpHost: 'smtp.example.test',
        smtpPort: 465,
        smtpSecure: true,
      });
      assert.ok(await restoredSchedules.save({ ...scheduled, version: randomUUID() }, scheduled.version));
      await exerciseQueue(app, db);
      assert.equal(mailbox.length, 1);
      assert.equal(mailbox[0].to, owner.adminEmail);
      const delivered = await restoredSchedules.get(workspaceId, savedReport.id, true);
      assert.equal(delivered.last.statuses[session.user.id], 'sent');
      assert.match(delivered.fileEnc, /^aes256gcm:/);
      assert.ok(delivered.nextAt > new Date());
      assert.equal((await executionStore.list(workspaceId))[0].state, 'completed');
    }
    for (const res of await Promise.all([tick(signature, ts), tick(signature, ts)])) assert.equal(res.status, 200);
    const [run] = await executionStore.list(workspaceId);
    assert.equal(run.state, 'completed', run.reason);
    assert.deepEqual(run.completed, [run.id + ':0']);
    assert.equal(run.revision, 4);
    assert.equal(run.reviews[0].decidedBy, alice);
    assert.equal((await restoredReplies.get(workspaceId, pendingMail.id)).state, 'blocked');
    assert.equal(conversation.id, thread.id);
    assert.equal(conversation.messages.filter(m => m.body === 'Internal review').length, 1);
    const versions = new DrizzleAutomationStore(db);
    const restoredWorkflow = await versions.getRule(workspaceId, legacyRule);
    assert.equal(restoredWorkflow.version, 2);
    assert.deepEqual(restoredWorkflow.draft, workflowDraft);
    assert.equal(restoredWorkflow.history[0].workflow.name, 'Legacy alert');
    assert.equal((await versions.listRuns(workspaceId))[0].ruleVersion, 1);
    const restored = await store.getWorkspaceById(workspaceId);
    assert.equal(restored.name, owner.workspaceName);
    assert.equal(decryptSecret(restored.settingsJson.backup.migrationPassphraseEnc, secret), migrationPassphrase);
    const login = await auth.login({ email: owner.adminEmail, password: owner.password });
    assert.equal(login.session.user.id, session.user.id);
    assert.equal(login.session.user.role.key, 'owner');
    const [file] = await db.select().from(files);
    assert.equal(digest(await storage.getObject(file.storageKey)), digest(attachment));
    const restoredCrm = new DrizzleCrmStore(db, new DrizzlePmStore(db), secret, ws => auth.listMembers(ws));
    assert.deepEqual(await restoredCrm.getExpensePolicy(workspaceId), policy);
    assert.deepEqual((await restoredCrm.getExpense(workspaceId, claim.id)).approval, waiting.approval);
    const final = await restoredCrm.updateExpenseStatus(workspaceId, claim.id, bob, 'approved', '', waiting.approval.token);
    assert.equal(final.expense.status, 'approved');
    await assert.rejects(restoredCrm.updateExpense(workspaceId, claim.id, { amountMinor: 25 }), /Posted expenses/);
    const restoredBilling = new DrizzleBillingStore(db, restoredCrm, new DrizzlePmStore(db));
    assert.deepEqual(await restoredBilling.finance.policy(workspaceId, 'discount'), discountPolicy);
    assert.deepEqual(await restoredBilling.finance.list(workspaceId), [reviewed]);
    const scans = await Promise.all([scan(db), scan(db)]);
    assert.equal(scans[0].invoicesGenerated + scans[1].invoicesGenerated, 1);
    assert.equal((await restoredBilling.finance.get(workspaceId, request.id)).request.status, 'consumed');
    const restoredSales = new DrizzleSalesStore(db);
    assert.equal((await restoredSales.list(workspaceId, { customerId: first.customer.id }))[0].id, activityId);
    assert.equal((await restoredCrm.salesEntry(workspaceId, 'target:drill')).target.amountMinor, 50000);
    assert.ok((await restoredCrm.getPipelineBootstrap(workspaceId)).pipelines.some(p => p.id === pipelineId));
    const restoredStatements = new BankStatementService(new DrizzleAccountingStore(db));
    assert.deepEqual(await restoredStatements.presets(workspaceId), savedPresets);
    const [restoredWallet, restoredBatch] = await restoredStatements.list(workspaceId, 1);
    assert.equal(restoredWallet.source, 'wallet-value');
    assert.equal(restoredWallet.id, wallet.id);
    assert.equal(restoredBatch.fingerprint, batch.fingerprint);
    const journals = await db.select().from(accountingJournals);
    const recovered = await new BankStatementService(new DrizzleAccountingStore(db)).detail(workspaceId, batch.id);
    assert.equal(recovered.statement.status, 'signed');
    assert.deepEqual(recovered.history, signed.history);
    assert.equal(recovered.differenceMinor, 0);
    const restoredSettlements = new SettlementService(new DrizzleSettlementStore(db), restoredStatements);
    assert.deepEqual(await restoredSettlements.totals(workspaceId), totals);
    assert.equal((await restoredSettlements.list(workspaceId, 1)).find(row => row.id === dueReport.id).dateBasis, 'due');
    const recoveredPayout = await restoredSettlements.detail(workspaceId, saved.id);
    assert.deepEqual(recoveredPayout.lines, linked.lines);
    assert.equal(recoveredPayout.differenceMinor, 0);
    await restoredSettlements.void(workspaceId, dueReport.id, session.user.id, 'Test correction');
    assert.deepEqual(await restoredSettlements.totals(workspaceId), totals.slice(1));
    assert.deepEqual(await new DrizzleTaxReviewStore(db).policy(workspaceId), pendingTax);
    assert.deepEqual(await new DrizzleTaxReviewStore(db).get(workspaceId), taxA);
    const purchases = await restoredCrm.procurementData(workspaceId);
    assert.deepEqual(purchases.suppliers[0], supplier);
    assert.equal(purchases.orders[0].receipts.length, 1);
    assert.deepEqual(supplierStatement(purchases, purchases.suppliers[0]).balances, [['NGN', 7500]]);
    const restoredPlan = await new Planning(new DrizzlePlanningStore(db)).review(workspace, planScope);
    assert.deepEqual(restoredPlan.version, budget);
    assert.deepEqual(restoredPlan.postings, planReview.postings);
    const recoveredLedger = new AccountingService(new DrizzleAccountingStore(db));
    assert.deepEqual((await recoveredLedger.periods(workspace)).history, [januaryClose.decision]);
    assert.deepEqual(await recoveredLedger.periodSnapshot(workspace, 1), january.snapshot);
    assert.equal(journals.length, 15);
    assert.equal((await recoveredLedger.paymentMapping(workspace)).routes.paystack.bankId, destination.id);
    assert.equal(recoveredPayout.transfer.journalId, postedTransfers[0].journalId);
    const recoveredAssets = await recoveredLedger.fixedAssets(workspace);
    assert.deepEqual(recoveredAssets.assets, fixed.assets);
    assert.deepEqual(recoveredAssets.reconciliation, fixed.reconciliation);
    assert.deepEqual(await recoveredLedger.postAsset(workspace, session.user, runAsset), runs[0]);
    const fxResult = await recoveredLedger.fxPreview(workspace, rateCheck);
    assert.deepEqual(fxResult.positions, valued.positions);
    assert.deepEqual(fxResult.movements, valued.movements);
    assert.deepEqual(fxResult.history, valued.history);
    const reversedFx = await recoveredLedger.fxPreview(workspace, { ...rateCheck, through: valued.reversalDate });
    assert.equal(reversedFx.positions[0].previousMinor, 0);
    assert.equal(reversedFx.history.length, 2);
    for (const field of ['debitMinor', 'creditMinor'])
      assert.equal(
        journals.find(j => j.sourceId === invoice.id).lines.reduce((sum, line) => sum + line[field], 0),
        25000,
      );
  }
  await verify(portable);
  await portable.backup.restoreArchive(Buffer.from(JSON.stringify(legacyArchive)), { targetWorkspaceId: workspaceId, migrationPassphrase });
  await verify(portable);
  delete legacyArchive.tables.conversation_states;
  for (const table of [
    'report_schedules',
    'mailbox_cursors',
    'scheduled_replies',
    'workflow_review_policies',
    'mail_files',
    'mail_receipts',
    'workflow_executions',
  ])
    delete legacyArchive.tables[table];
  for (const row of legacyArchive.tables.automation_rules)
    for (const field of ['version', 'revision', 'draftJson', 'historyJson', 'publishedAt', 'timing', 'publisherId']) delete row[field];
  for (const row of legacyArchive.tables.automation_runs) delete row.ruleVersion;
  delete legacyArchive.tables.accounting_settings[0].statementPresets;
  delete legacyArchive.tables.accounting_settings[0].channelMap;
  delete legacyArchive.tables.accounting_period_decisions;
  delete legacyArchive.tables.accounting_budgets;
  delete legacyArchive.tables.accounting_asset_events;
  delete legacyArchive.tables.bank_statements;
  delete legacyArchive.tables.gateway_settlements;
  delete legacyArchive.tables.tax_review_versions;
  delete legacyArchive.tables.tax_policies;
  delete legacyArchive.tables.suppliers;
  delete legacyArchive.tables.purchase_orders;
  for (const row of legacyArchive.tables.expenses) delete row.purchase;
  delete legacyArchive.tables.expense_approval_policies;
  delete legacyArchive.tables.finance_approval_policies;
  for (const row of legacyArchive.tables.recurring_invoices) delete row.editedById;
  delete legacyArchive.tables.finance_approval_requests;
  for (const row of legacyArchive.tables.expenses) delete row.approval;
  legacyArchive.manifest.checksumSha256 = digest(JSON.stringify({ tables: legacyArchive.tables, files: legacyArchive.files }));
  await portable.backup.restoreArchive(Buffer.from(JSON.stringify(legacyArchive)), { targetWorkspaceId: workspaceId, migrationPassphrase });
  assert.equal((await new DrizzleAutomationStore(portable.db).getRule(workspaceId, legacyRule)).version, 1);
  assert.equal((await inboxFor(portable.db).list(session))[0].revision, 0);
  assert.deepEqual(await new BankStatementService(new DrizzleAccountingStore(portable.db)).list(workspaceId, 1), []);
  assert.deepEqual(await new BankStatementService(new DrizzleAccountingStore(portable.db)).presets(workspaceId), []);
  assert.deepEqual(await new DrizzleSettlementStore(portable.db).list(workspaceId, 1), []);
  assert.equal(await new DrizzleTaxReviewStore(portable.db).get(workspaceId), undefined);
  assert.equal((await new Planning(new DrizzlePlanningStore(portable.db)).review(workspace, planScope)).version, null);
  assert.deepEqual((await new AccountingService(new DrizzleAccountingStore(portable.db)).fixedAssets(workspace)).assets, []);
  pg('pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/drill.dump', 'source');
  pg('pg_restore', '-l', '/tmp/drill.dump');
  pg('pg_restore', '-U', 'postgres', '--single-transaction', '-d', 'dump', '/tmp/drill.dump');
  await cp(join(temp, 'source'), join(temp, 'dump'), { recursive: true });
  const dump = services('dump', key);
  await verify(dump, process.env.WORKFLOW_QUEUE_QA === '1');
  const ledger = new AccountingService(new DrizzleAccountingStore(dump.db));
  const restoredRules = new TaxReviews(new DrizzleTaxReviewStore(dump.db), ledger);
  await restoredRules.change(workspace, bob, { action: 'approve', version: 1, revision: 1, reason: 'Checked mapped accounts' });
  await restoredRules.change(workspace, session.user.id, { action: 'enable', version: 1, revision: 2, reason: 'Disposable test' });
  const testApp = createApp({ db: dump.db, env: { ...env, ENCRYPTION_KEY: key, GOTENBERG_URL: 'http://127.0.0.1:1', STORAGE_LOCAL_DIR: join(temp, 'dump') } });
  let cookie = '';
  async function submit(path, body, status = 200) {
    const res = await testApp.request('/api/v1/' + path, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data).slice(0, 300));
    if (path === 'auth/login') cookie = res.headers.get('set-cookie').split(';')[0];
    return data;
  }
  await submit('auth/login', { email: owner.adminEmail, password: owner.password });
  // Race independent HTTP requests in the restored database. Both must see the same link.
  const convert = () => submit('conversations/' + thread.id + '/convert', { kind: 'ticket', revision: 2, messageId: sent.id });
  const converted = await Promise.all([convert(), convert()]);
  assert.deepEqual(converted[0].link, converted[1].link);
  const linkedInbox = await inboxFor(dump.db).list(session);
  assert.equal(linkedInbox.filter(t => t.ticketId).length, 1);
  assert.equal(linkedInbox.find(t => t.id === thread.id).links.length, 2);
  assert.ok(!JSON.stringify(linkedInbox.find(t => t.ticketId)).includes('Internal review'));
  const snapshot = () => ledger.chart(workspace, '2099-12-31');
  const beforeTax = await snapshot();
  const { invoice: taxInvoice } = await submit(
    'billing/tax-invoices',
    {
      version: 1,
      customerId: customer.id,
      requestId: randomUUID(),
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      lines: [sampleTaxReview.lines[0]],
      notes: '',
    },
    201,
  );
  assert.deepEqual(taxInvoice.allowedPaymentMethods, []);
  const { payment: taxPayment, invoice: paidInvoice } = await submit(
    'payments/manual',
    { invoiceId: taxInvoice.id, method: 'bank_transfer', amountMinor: 10250000, withheldMinor: 500000, paymentDate: '2026-12-02', reference: 'REC-WHT' },
    201,
  );
  assert.equal(paidInvoice.balanceDueMinor, 0);
  await submit('payments/' + taxPayment.id + '/certificate', { number: 'DEMO-0001', date: '2026-12-03' });
  assert.deepEqual(await ledger.processEvents(workspace), { posted: 2, failed: 0 });
  const afterTax = await snapshot();
  for (const [account, delta] of Object.entries({ bank: 10250000, taxReceivable: 500000, taxPayable: -750000, receivable: 0 })) {
    assert.equal(balance(afterTax, account) - balance(beforeTax, account), delta, account);
  }
  await submit('payments/' + taxPayment.id + '/refund', { amountMinor: 10250000, requestId: randomUUID(), reason: 'Recovery reversal' });
  const adjustmentPayload = { requestId: randomUUID(), invoiceId: taxInvoice.id, creditBps: 2000, issueDate: '2026-12-04', reason: 'Tax adjustment' };
  const { creditNote: adjustment } = await submit('billing/tax-credits', adjustmentPayload, 201);
  assert.equal(adjustment.taxTotalMinor, 150000);
  await submit('invoices/' + taxInvoice.id + '/void', {}, 409);
  await submit('credit-notes/' + adjustment.id + '/void', {});
  assert.deepEqual(await ledger.processEvents(workspace), { posted: 3, failed: 0 });
  assert.ok((await new DrizzleAccountingStore(dump.db).taxAccountIds(workspaceId)).has(taxInvoice.liveTax.rules.whtAccountId));
  await submit('invoices/' + taxInvoice.id + '/void', {});
  assert.deepEqual(await ledger.processEvents(workspace), { posted: 1, failed: 0 });
  const undone = await snapshot();
  for (const account of ['bank', 'taxReceivable', 'taxPayable', 'receivable', 'revenue']) {
    assert.equal(balance(undone, account), balance(beforeTax, account), account);
  }

  // A poster racing an older preview must never slip into the stored snapshot.
  const february = '2026-02-28';
  const febReview = await ledger.previewPeriod(workspace, february, false);
  const draft = await ledger.draft(workspace, session.user.id, {
    requestId: randomUUID(),
    postingDate: february,
    memo: 'Racing close',
    lines: [
      { accountId: bank.id, debitMinor: 99, creditMinor: 0 },
      { accountId: accounts.find(a => a.systemKey === 'revenue').id, debitMinor: 0, creditMinor: 99 },
    ],
  });
  const closeFeb = review =>
    ledger.decidePeriod(workspace, session.user, {
      action: 'close',
      through: february,
      revision: review.revision,
      checkBank: false,
      token: review.snapshot.token,
      reason: 'February review',
      exceptionNote: 'Reviewed processor items',
    });
  const [posting, closing] = await Promise.allSettled([ledger.post(workspace, session.user.id, draft.id), closeFeb(febReview)]);
  assert.equal(posting.status, 'fulfilled');
  assert.equal(closing.status, 'rejected');
  assert.equal(closing.reason.status, 409);
  const fresh = await ledger.previewPeriod(workspace, february, false);
  const closeAttempts = await Promise.allSettled([closeFeb(fresh), closeFeb(fresh)]);
  assert.equal(closeAttempts.filter(a => a.status === 'fulfilled').length, 1);
  const frozen = await ledger.periodSnapshot(workspace, 2);
  assert.equal(frozen.debitMinor, frozen.creditMinor);
  assert.equal(frozen.after, input.to);
  assert.deepEqual(frozen, fresh.snapshot);
  const [lateInvoice] = await dump.db
    .insert(invoices)
    .values({
      workspaceId,
      customerId: customer.id,
      invoiceNumber: 'LATE-QA',
      publicToken: randomUUID(),
      status: 'sent',
      currency: 'NGN',
      issueDate: february,
      dueDate: '2026-03-10',
      totalMinor: 7800,
      balanceDueMinor: 7800,
    })
    .returning();
  const lateRepo = new DrizzlePaymentRepository(dump.db);
  const late = await lateRepo.createPayment({
    workspaceId,
    invoiceId: lateInvoice.id,
    customerId: customer.id,
    status: 'pending',
    provider: 'paystack',
    method: 'paystack',
    currency: 'NGN',
    amountMinor: 7800,
    paymentDate: february,
    reference: 'LATE-CAPTURE',
  });
  await lateRepo.applyPaymentMutation(workspaceId, late, { status: 'succeeded', providerTransactionId: randomUUID(), feeMinor: 50 }, { verifiedCapture: true });
  assert.deepEqual(await ledger.processEvents(workspace), { posted: 2, failed: 0 });
  const [adjustmentJournal] = await ledger.sourceJournals(workspace, 'payment', late.id);
  assert.equal(adjustmentJournal.postingDate, '2026-03-01');
  assert.match(adjustmentJournal.memo, /2026-02-28/);
  assert.deepEqual(await ledger.periodSnapshot(workspace, 2), frozen);
  await ledger.decidePeriod(workspace, session.user, { action: 'reopen', through: input.to, revision: 2, reason: 'Correct February accrual' });
  await ledger.reverse(workspace, session.user.id, draft.id, february, 'Adjusted after reopening');
  await closeFeb(await ledger.previewPeriod(workspace, february, false));
  const amended = await ledger.periodSnapshot(workspace, 4);
  assert.equal(amended.debitMinor, frozen.debitMinor + 99);
  assert.equal(amended.debitMinor, amended.creditMinor);
  assert.deepEqual(await ledger.periodSnapshot(workspace, 2), frozen);
  const finalTrial = await ledger.report(workspace, 'trial_balance', '2026-01-01', '2099-12-31');
  assert.equal(finalTrial.rows.at(-1).debitMinor, finalTrial.rows.at(-1).creditMinor);
  assert.ok(await dump.backup.getRunArchive(workspaceId, local.id));
  assert.ok(await dump.backup.getRunArchive(workspaceId, remote.id));
  assert.ok(await dump.backup.getRunArchive(workspaceId, deploymentRun.id));
  console.log(
    'Recovery verified',
    JSON.stringify({ recoveredThrough: remote.completedAt, elapsedMs: Date.now() - start, migrations: migrationCount('source') }),
  );
} finally {
  server.closeAllConnections();
  server.close();
  await Promise.allSettled(clients.map(client => client.end({ timeout: 2 })));
  await rm(temp, { recursive: true, force: true });
  if (container) docker('rm', '-f', container);
  console.log('Disposable recovery fixtures removed');
}
