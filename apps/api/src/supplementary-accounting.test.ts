import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  accountingEvents,
  createDb,
  creditAllocations,
  creditNotes,
  customers,
  eq,
  expenses,
  files,
  invoices,
  migrationJobs,
  payments,
  workspaceCurrencies,
  workspaces,
} from '@crm-studio/db';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { hashPassword } from './lib/crypto.js';
import { AuthService } from './services/auth-service.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { BackupService } from './services/backup-service.js';
import { DrizzlePaymentRepository } from './services/payment-repo.js';
import { DrizzleBillingStore } from './services/billing-store-drizzle.js';
import { DrizzleCrmStore } from './services/crm-store.js';
import { DrizzlePmStore } from './services/pm-store.js';
import { LocalStorageService } from './services/storage-service.js';
import { AccountingService } from './services/accounting-service.js';
import { DrizzleAccountingStore, MemoryAccountingStore } from './services/accounting-store.js';
import { DrizzleMigrationRepository } from './services/perfex-migration-service.js';

async function closeReviewed(service: AccountingService, workspace: { id: string; defaultCurrency: string }, through: string) {
  const { revision, snapshot } = await service.previewPeriod(workspace, through, false);
  return service.decidePeriod(
    workspace,
    { id: randomUUID(), name: 'Fixture reviewer' },
    {
      action: 'close',
      through,
      revision,
      token: snapshot.token,
      checkBank: false,
      reason: 'Fixture cutover',
      exceptionNote: 'Test unsettled receipts carried forward',
    },
  );
}

describe('Supplementary accounting', () => {
  it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('rolls back a failed receipt batch and posts funded credit as a cash receipt', async () => {
    const { db, queryClient } = createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!);
    const workspaceId = randomUUID();
    const store = new DrizzleAuthStore(db);
    const env = loadEnv({ NODE_ENV: 'test' });
    const auth = new AuthService(store, env.ENCRYPTION_KEY);
    try {
      await db.insert(workspaces).values({ id: workspaceId, name: 'Batch posting fixture', slug: workspaceId, defaultCurrency: 'NGN' });
      const role = await store.createRole({
        workspaceId,
        key: 'owner',
        name: 'Owner',
        description: 'Finance fixture',
        permissions: [],
        isSystem: true,
      });
      const email = `${workspaceId}@example.test`;
      const password = 'Batch-Payment-Fixture42!';
      await store.createUser({ workspaceId, roleId: role.id, name: 'Batch Tester', email, passwordHash: await hashPassword(password) });
      const { sessionToken } = await auth.login({ email, password });
      const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'Batch posting customer' }).returning();
      const allocatedInvoices = await db
        .insert(invoices)
        .values(
          ['BATCH-A', 'BATCH-B'].map(invoiceNumber => ({
            workspaceId,
            customerId: customer!.id,
            publicToken: randomUUID(),
            invoiceNumber,
            status: 'sent',
            currency: 'CHF',
            exchangeRateMicros: 2_000_000,
            issueDate: '2026-12-01',
            dueDate: '2026-12-31',
            totalMinor: 100,
            balanceDueMinor: 100,
          })),
        )
        .returning();
      const app = createApp({ db, env, authStore: store });
      const recordBatch = () =>
        app.request('/api/v1/payments/lump-sum', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionToken}` },
          body: JSON.stringify({
            customerId: customer!.id,
            method: 'cash',
            currency: 'CHF',
            paymentDate: '2026-12-12',
            totalAmountMinor: 220,
            allocations: allocatedInvoices.map(invoice => ({ invoiceId: invoice.id, amountMinor: 100 })),
          }),
        });
      const rejected = await recordBatch();
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ code: 'EXCHANGE_RATE_REQUIRED' });
      expect(await db.select().from(payments).where(eq(payments.workspaceId, workspaceId))).toHaveLength(0);
      expect((await db.select().from(invoices).where(eq(invoices.workspaceId, workspaceId))).map(invoice => invoice.balanceDueMinor)).toEqual([100, 100]);

      await db.insert(workspaceCurrencies).values({ workspaceId, code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', exchangeRateMicros: 2_000_000 });
      const settled = await recordBatch();
      expect(settled.status, await settled.clone().text()).toBe(201);
      expect(await settled.json()).toMatchObject({
        payments: [{ status: 'succeeded' }, { status: 'succeeded' }],
        overpaymentCreditNote: { totalMinor: 20, fundingAccount: 'cash' },
      });
      const [credit] = await db.select().from(creditNotes).where(eq(creditNotes.workspaceId, workspaceId));
      const [event] = await db.select().from(accountingEvents).where(eq(accountingEvents.sourceId, credit!.id));
      expect(event?.effects).toContainEqual({ account: 'cash', amount: '20' });
      expect(event?.effects.some(effect => effect.account === 'return')).toBe(false);
    } finally {
      await queryClient.end();
    }
  });

  it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('clears foreign-currency obligations across rounded installments and later rate changes', async () => {
    const { db, queryClient } = createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!);
    const workspace = { id: randomUUID(), defaultCurrency: 'NGN' };
    const workspaceId = workspace.id;
    const service = new AccountingService(new DrizzleAccountingStore(db));
    try {
      await db.insert(workspaces).values({ id: workspaceId, name: 'FX fixture', slug: workspaceId, defaultCurrency: 'NGN' });
      await db.insert(workspaceCurrencies).values({ workspaceId, code: 'USD', name: 'US dollar', symbol: '$', exchangeRateMicros: 500000 });
      const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'FX fixture' }).returning();
      const [unknownRate] = await db
        .insert(expenses)
        .values({
          workspaceId,
          title: 'Unsupported currency',
          amountMinor: 3,
          currency: 'CHF',
          status: 'submitted',
          expenseDate: '2026-12-01',
        })
        .returning();
      await expect(db.update(expenses).set({ status: 'approved' }).where(eq(expenses.id, unknownRate!.id))).rejects.toMatchObject({
        cause: { constraint_name: 'expense_booked_exchange_rate_required' },
      });
      const [invoice] = await db
        .insert(invoices)
        .values({
          workspaceId,
          customerId: customer!.id,
          publicToken: randomUUID(),
          invoiceNumber: 'FX-INVOICE',
          currency: 'USD',
          exchangeRateMicros: 500000,
          totalMinor: 3,
          balanceDueMinor: 3,
          issueDate: '2026-12-01',
          dueDate: '2026-12-31',
          status: 'sent',
        })
        .returning();
      const repository = new DrizzlePaymentRepository(db);
      for (let index = 0; index < 3; index++) {
        const payment = await repository.createPayment({
          workspaceId,
          customerId: customer!.id,
          invoiceId: invoice!.id,
          reference: 'FX-INVOICE-' + index,
          provider: 'manual',
          method: 'cash',
          status: 'pending',
          amountMinor: 1,
          currency: 'USD',
          paymentDate: '2026-12-02',
        });
        await repository.applyPaymentMutation(workspaceId, payment, { status: 'succeeded' });
      }
      const [bill] = await db
        .insert(expenses)
        .values({
          workspaceId,
          title: 'Foreign supplier',
          vendor: 'FX fixture',
          amountMinor: 3,
          currency: 'USD',
          status: 'approved',
          paymentMode: 'accounts_payable',
          expenseDate: '2026-12-01',
          dueOn: '2026-12-31',
        })
        .returning();
      const [staff] = await db
        .insert(expenses)
        .values({
          workspaceId,
          title: 'Staff expense',
          amountMinor: 3,
          currency: 'USD',
          status: 'approved',
          reimbursable: true,
          expenseDate: '2026-12-01',
        })
        .returning();
      await db.update(workspaceCurrencies).set({ exchangeRateMicros: 2000000 }).where(eq(workspaceCurrencies.workspaceId, workspaceId));
      const pm = new DrizzlePmStore(db);
      const crm = new DrizzleCrmStore(db, pm, 'synthetic-finance-fixture');
      for (let index = 0; index < 3; index++) {
        await crm.recordExpenseVendorPayment(workspaceId, bill!.id, randomUUID(), {
          requestId: randomUUID(),
          reference: 'FX-BILL-' + index,
          amountMinor: 1,
          method: 'bank_transfer',
          postingDate: '2026-12-02',
        });
      }
      await db.update(expenses).set({ status: 'reimbursed' }).where(eq(expenses.id, staff!.id));
      expect(await service.processEvents(workspace)).toEqual({ posted: 10, failed: 0 });
      const chart = await service.chart(workspace, '2026-12-31');
      for (const systemKey of ['receivable', 'payable', 'reimbursement']) {
        expect(chart.accounts.find(row => row.systemKey === systemKey)?.balanceMinor).toBe(0);
      }
      await closeReviewed(service, workspace, '2026-12-31');
      await db.insert(expenses).values({
        workspaceId,
        title: 'Late supplier bill',
        vendor: 'Late supplier',
        amountMinor: 1000,
        currency: 'NGN',
        status: 'approved',
        paymentMode: 'accounts_payable',
        expenseDate: '2026-12-09',
        dueOn: '2026-12-31',
      });
      const openingBill = await new DrizzleMigrationRepository(db).withImportTransaction(workspaceId, async tx => {
        const [row] = await tx
          .insert(expenses)
          .values({
            workspaceId,
            title: 'Opening payable',
            vendor: 'Opening supplier',
            amountMinor: 800,
            currency: 'NGN',
            status: 'approved',
            paymentMode: 'accounts_payable',
            expenseDate: '2026-12-08',
            dueOn: '2026-12-31',
            historicalImport: true,
          })
          .returning();
        return row!;
      });
      await crm.recordExpenseVendorPayment(workspaceId, openingBill!.id, randomUUID(), {
        requestId: randomUUID(),
        reference: 'OPENING-VENDOR-PAID',
        amountMinor: 800,
        method: 'bank_transfer',
        postingDate: '2026-12-10',
      });
      await service.processEvents(workspace);
      expect((await service.report(workspace, 'payables_aging', '2026-12-01', '2026-12-31')).rows).toEqual([
        expect.objectContaining({ label: 'Opening supplier · Opening payable', amountMinor: 800 }),
      ]);
      expect((await service.report(workspace, 'payables_aging', '2027-01-01', '2027-01-01')).rows).toEqual([
        expect.objectContaining({ label: 'Late supplier · Late supplier bill', amountMinor: 1000 }),
      ]);
    } finally {
      await db.delete(payments).where(eq(payments.workspaceId, workspaceId));
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await queryClient.end();
    }
  });

  it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('keeps competing payments, invoice voids and public views consistent', async () => {
    const { db, queryClient } = createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!);
    const workspaceId = randomUUID();
    const pm = new DrizzlePmStore(db);
    const billing = new DrizzleBillingStore(db, new DrizzleCrmStore(db, pm, 'synthetic-finance-fixture'), pm);
    const repository = new DrizzlePaymentRepository(db);
    try {
      await db.insert(workspaces).values({ id: workspaceId, name: 'Concurrent finance fixture', slug: workspaceId, defaultCurrency: 'NGN' });
      const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'Fixture customer' }).returning();
      const newInvoice = () =>
        billing.createInvoice(workspaceId, null, {
          customerId: customer!.id,
          status: 'sent',
          currency: 'NGN',
          issueDate: '2026-12-01',
          dueDate: '2026-12-31',
          items: [{ name: 'Fixture line item', quantity: 1, unitPriceMinor: 10000, taxRateIds: [] }],
        });
      const newPayment = (invoiceId: string, amountMinor: number) =>
        repository.createPayment({
          workspaceId,
          invoiceId,
          customerId: customer!.id,
          status: 'pending',
          provider: 'manual',
          method: 'bank_transfer',
          currency: 'NGN',
          amountMinor,
          paymentDate: '2026-12-02',
          reference: randomUUID(),
        });
      const first = await newInvoice();
      const contenders = await Promise.all([newPayment(first.id, 6500), newPayment(first.id, 6500)]);
      const settlements = await Promise.allSettled(contenders.map(payment => repository.applyPaymentMutation(workspaceId, payment, { status: 'succeeded' })));
      expect(settlements.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(await billing.getInvoice(workspaceId, first.id)).toMatchObject({ amountPaidMinor: 6500, balanceDueMinor: 3500 });

      const captureRef = randomUUID();
      const captureInput = {
        workspaceId,
        invoiceId: first.id,
        customerId: customer!.id,
        status: 'pending',
        provider: 'paystack',
        method: 'paystack',
        currency: 'NGN',
        amountMinor: 7000,
        paymentDate: '2026-12-02',
        reference: captureRef,
      } as const;
      const [capture, retry] = await Promise.all([repository.findOrCreateGatewayPayment(captureInput), repository.findOrCreateGatewayPayment(captureInput)]);
      expect(retry.id).toBe(capture.id);
      const verified = await repository.applyPaymentMutation(
        workspaceId,
        capture,
        { status: 'succeeded', providerTransactionId: captureRef, feeMinor: 100 },
        { verifiedCapture: true },
      );
      expect(verified.payment).toMatchObject({ status: 'succeeded', receiptNumber: null, metadata: { unappliedCapture: true } });
      expect(await billing.getInvoice(workspaceId, first.id)).toMatchObject({ amountPaidMinor: 6500, balanceDueMinor: 3500 });
      const service = new AccountingService(new DrizzleAccountingStore(db));
      const summary = { id: workspaceId, defaultCurrency: 'NGN' };
      await expect(closeReviewed(service, summary, '2026-12-02')).rejects.toThrow('Post pending source transactions');
      expect(await service.processEvents(summary)).toMatchObject({ failed: 0 });
      await closeReviewed(service, summary, '2026-12-02');
      await repository.applyPaymentMutation(workspaceId, verified.payment, {
        status: 'partially_refunded',
        refundedMinor: 2000,
        refundedAt: '2026-12-02T12:00:00.000Z',
      });
      const captureJournals = await service.sourceJournals(summary, 'payment', capture.id);
      expect(captureJournals.map(j => j.postingDate).sort()).toEqual(['2026-12-02', '2026-12-03']);
      const chart = (await service.chart(summary, '2026-12-03')).accounts;
      expect(chart.find(account => account.systemKey === 'customerCredit')?.balanceMinor).toBe(-5000);
      expect(chart.find(account => account.systemKey === 'clearing')?.balanceMinor).toBe(4900);
      expect(await billing.getInvoice(workspaceId, first.id)).toMatchObject({ amountPaidMinor: 6500, balanceDueMinor: 3500 });

      const second = await newInvoice();
      const payment = await newPayment(second.id, 10000);
      await Promise.allSettled([
        billing.voidInvoice(workspaceId, second.id, null),
        billing.getPublicInvoice(second.publicToken, 'https://fixture.example.test'),
        repository.applyPaymentMutation(workspaceId, payment, { status: 'succeeded' }),
      ]);
      const invoice = (await billing.getInvoice(workspaceId, second.id))!;
      const bookedPayment = (await repository.getPayment(workspaceId, payment.id))!;
      expect(['void', 'paid']).toContain(invoice.status);
      expect(invoice.status === 'paid' ? invoice.amountPaidMinor : 0).toBe(bookedPayment.status === 'succeeded' ? payment.amountMinor : 0);
      expect(invoice.balanceDueMinor).toBe(0);
    } finally {
      await db.delete(payments).where(eq(payments.workspaceId, workspaceId));
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await queryClient.end();
    }
  });

  it('balances postings, keeps group and filtered ledger totals consistent, and reverses immutably', async () => {
    const service = new AccountingService(new MemoryAccountingStore());
    const workspace = { id: randomUUID(), defaultCurrency: 'NGN' };
    const actor = randomUUID();
    const chart = await service.chart(workspace, '2026-12-31');
    const parentId = chart.accounts.find(account => account.number === '1200')!.id;
    const revenueId = chart.accounts.find(account => account.systemKey === 'revenue')!.id;
    const bank = await service.saveAccount(workspace, {
      number: '1202',
      name: 'Test EUR bank',
      accountClass: 'asset',
      isGroup: false,
      parentId,
      currency: 'EUR',
      archived: false,
    });
    const input = {
      requestId: randomUUID(),
      postingDate: '2026-11-30',
      memo: 'Opening test',
      lines: [
        { accountId: bank.id, debitMinor: 19000, creditMinor: 0, transactionCurrency: 'EUR', transactionMinor: 1000 },
        { accountId: revenueId, debitMinor: 0, creditMinor: 19000 },
      ],
    };
    const first = await service.draft(workspace, actor, input);
    expect((await service.draft(workspace, actor, input)).id).toBe(first.id);
    expect((await service.chart(workspace, input.postingDate)).accounts.find(row => row.id === parentId)?.balanceMinor).toBe(0);
    await service.post(workspace, actor, first.id);
    await closeReviewed(service, workspace, input.postingDate);
    await expect(service.reverse(workspace, actor, first.id, input.postingDate, 'Wrong period')).rejects.toThrow('closed period');
    await service.reverse(workspace, actor, first.id, '2026-12-01', 'Corrected');
    const balance = await service.ledger(workspace, { accountId: parentId, from: '2026-12-01', to: '2026-12-31', voucher: 'REV-', page: 1 });
    expect(balance).toMatchObject({ openingMinor: 19000, debitMinor: 0, creditMinor: 19000, closingMinor: 0, totalRows: 1 });
    expect(balance.rows[0]?.balanceMinor).toBe(0);
    expect((await service.chart(workspace, '2026-11-30')).accounts.find(row => row.id === bank.id)).toMatchObject({
      balanceMinor: 19000,
      currencyBalanceMinor: 1000,
    });
    await expect(service.deleteAccount(workspace, bank.id)).rejects.toThrow('Only unused accounts');
    await expect(service.journal({ ...workspace, id: randomUUID() }, first.id)).rejects.toThrow('Journal not found');
  });

  it('rejects invalid balances and cyclic or cross-workspace parentage', async () => {
    const service = new AccountingService(new MemoryAccountingStore());
    const workspace = { id: randomUUID(), defaultCurrency: 'NGN' };
    const first = await service.chart(workspace, '2026-12-31');
    const [assets, cash] = ['1000', '1110'].map(number => first.accounts.find(row => row.number === number)!);
    const bankGroup = first.accounts.find(row => row.number === '1200')!;
    await expect(service.saveAccount(workspace, { ...assets!, parentId: bankGroup.id }, assets!.id)).rejects.toThrow('own group');
    await expect(service.saveAccount({ ...workspace, id: randomUUID() }, { ...cash!, parentId: bankGroup.id })).rejects.toThrow('same account class');
    await expect(
      service.draft(workspace, randomUUID(), {
        requestId: randomUUID(),
        postingDate: '2026-12-01',
        memo: '',
        lines: [
          { accountId: cash!.id, debitMinor: 100, creditMinor: 0 },
          { accountId: first.accounts.find(row => row.systemKey === 'openingEquity')!.id, debitMinor: 0, creditMinor: 99 },
        ],
      }),
    ).rejects.toThrow('must equal');
  });

  it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('posts real PostgreSQL invoice, payment, credit and expense events exactly once', async () => {
    const { db, queryClient } = createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!);
    const directory = await mkdtemp(join(tmpdir(), 'crm-pg-supplement-'));
    const workspaceId = randomUUID();
    const workspace = { id: workspaceId, defaultCurrency: 'NGN' };
    const service = new AccountingService(new DrizzleAccountingStore(db));
    try {
      await db.insert(workspaces).values({ id: workspaceId, name: 'Integration only', slug: workspaceId, defaultCurrency: 'NGN' });
      const [customer] = await db.insert(customers).values({ workspaceId, companyName: 'Test customer' }).returning();
      const [invoice] = await db
        .insert(invoices)
        .values({
          workspaceId,
          customerId: customer!.id,
          publicToken: randomUUID(),
          invoiceNumber: 'GL-INVOICE',
          status: 'draft',
          currency: 'NGN',
          issueDate: '2026-12-01',
          dueDate: '2026-12-31',
          totalMinor: 10000,
          taxTotalMinor: 500,
          balanceDueMinor: 10000,
        })
        .returning();
      expect(await db.select().from(accountingEvents).where(eq(accountingEvents.workspaceId, workspaceId))).toHaveLength(0);
      await db.update(invoices).set({ status: 'sent' }).where(eq(invoices.id, invoice!.id));
      await db.update(invoices).set({ status: 'viewed' }).where(eq(invoices.id, invoice!.id));
      const [payment] = await db
        .insert(payments)
        .values({
          workspaceId,
          invoiceId: invoice!.id,
          customerId: customer!.id,
          status: 'pending',
          provider: 'manual',
          method: 'bank_transfer',
          currency: 'NGN',
          amountMinor: 4000,
          paymentDate: '2026-12-01',
          reference: 'GL-PAYMENT',
        })
        .returning();
      const paymentRepo = new DrizzlePaymentRepository(db);
      const unsettled = (await paymentRepo.getPayment(workspaceId, payment!.id))!;
      const settlement = await Promise.all([
        paymentRepo.applyPaymentMutation(workspaceId, unsettled, { status: 'succeeded' }),
        paymentRepo.applyPaymentMutation(workspaceId, unsettled, { status: 'succeeded' }),
      ]);
      expect(settlement.map(result => result.changed).sort()).toEqual([false, true]);
      const [afterPayment] = await db.select().from(invoices).where(eq(invoices.id, invoice!.id));
      expect(afterPayment).toMatchObject({ status: 'partially_paid', amountPaidMinor: 4000, balanceDueMinor: 6000 });
      const [credit] = await db
        .insert(creditNotes)
        .values({
          workspaceId,
          customerId: customer!.id,
          sourceInvoiceId: invoice!.id,
          creditNoteNumber: 'GL-CREDIT',
          publicToken: randomUUID(),
          status: 'open',
          currency: 'NGN',
          totalMinor: 1500,
          remainingMinor: 1500,
          issueDate: '2026-12-01',
        })
        .returning();
      await db
        .insert(creditAllocations)
        .values({ workspaceId, creditNoteId: credit!.id, invoiceId: invoice!.id, amountMinor: 1500, createdAt: new Date('2026-12-02T12:00:00Z') });
      const [expense] = await db
        .insert(expenses)
        .values({
          workspaceId,
          title: 'Test expense',
          amountMinor: 5000,
          taxAmountMinor: 1000,
          currency: 'NGN',
          expenseDate: '2026-12-02',
          status: 'submitted',
        })
        .returning();
      await db.update(expenses).set({ status: 'approved' }).where(eq(expenses.id, expense!.id));
      const migrationRepo = new DrizzleMigrationRepository(db);
      const [abandoned] = await db
        .insert(migrationJobs)
        .values({
          workspaceId,
          sourceType: 'sql_dump',
          status: 'pending',
          dryRun: false,
          updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
        })
        .returning();
      expect(await migrationRepo.getJob(workspaceId, abandoned!.id)).toMatchObject({ status: 'failed' });
      const imported = await migrationRepo.withImportTransaction(workspaceId, async tx => {
        expect(await migrationRepo.withImportTransaction(workspaceId, async () => true)).toBeNull();
        const [row] = await tx
          .insert(expenses)
          .values({
            workspaceId,
            title: 'Imported expense',
            amountMinor: 10,
            currency: 'NGN',
            expenseDate: '2026-11-02',
            status: 'approved',
            reimbursable: true,
            historicalImport: true,
          })
          .returning();
        return row!;
      });
      const [bill] = await db
        .insert(expenses)
        .values({
          workspaceId,
          title: 'Supplier bill',
          vendor: 'Fixture supplier',
          amountMinor: 2000,
          currency: 'NGN',
          expenseDate: '2026-12-02',
          dueOn: '2026-12-23',
          paymentMode: 'accounts_payable',
          status: 'approved',
        })
        .returning();
      await db
        .update(expenses)
        .set({
          vendorPayments: [
            {
              requestId: randomUUID(),
              amountMinor: 1000,
              postingDate: '2026-12-03',
              method: 'bank_transfer',
              reference: 'GL-SUPPLIER-PAYMENT',
              actorId: randomUUID(),
              recordedAt: new Date().toISOString(),
            },
          ],
        })
        .where(eq(expenses.id, bill!.id));
      expect(await service.processEvents(workspace)).toEqual({ posted: 7, failed: 0 });
      expect(await service.processEvents(workspace)).toEqual({ posted: 0, failed: 0 });
      const chart = await service.chart(workspace, '2026-12-31');
      const account = (systemKey: string) => chart.accounts.find(row => row.systemKey === systemKey)!;
      expect(account('receivable').balanceMinor).toBe(4500);
      expect(account('bank').balanceMinor).toBe(-2000);
      expect(account('payable').balanceMinor).toBe(-1000);
      expect(account('customerCredit').balanceMinor).toBe(0);
      expect(account('taxReceivable').balanceMinor).toBe(1000);
      expect(account('expense').balanceMinor).toBe(6000);
      const ledger = await service.ledger(workspace, { accountId: account('receivable').id, from: '2026-12-01', to: '2026-12-31', page: 1 });
      expect(ledger).toMatchObject({ totalRows: 3, closingMinor: 4500 });
      expect(ledger.rows.map(row => row.balanceMinor)).toEqual([10000, 6000, 4500]);
      const allocation = await service.ledger(workspace, {
        accountId: account('receivable').id,
        from: '2026-12-02',
        to: '2026-12-31',
        voucher: 'allocation',
        page: 1,
      });
      expect(allocation).toMatchObject({ openingMinor: 6000, totalRows: 1, filteredCreditMinor: 1500, closingMinor: 4500 });
      expect(allocation.rows[0]).toMatchObject({ balanceMinor: 4500, offsetAccounts: [account('customerCredit').number] });
      expect(await service.journals(workspace, 2)).toMatchObject({ journals: [], total: 7 });
      const receiptJournal = await service.journal(workspace, ledger.rows[1]!.journalId);
      expect(receiptJournal).toMatchObject({ sourceType: 'payment', sourceId: payment!.id });
      expect(await service.sourceJournals(workspace, 'payment', payment!.id)).toEqual([receiptJournal]);
      expect((await service.report(workspace, 'trial_balance', '2026-12-01', '2026-12-31')).rows).toContainEqual(
        expect.objectContaining({ accountId: account('receivable').id, amountMinor: 4500 }),
      );
      expect((await service.report(workspace, 'payables_aging', '2026-12-01', '2026-12-31')).rows).toContainEqual(
        expect.objectContaining({ label: 'Fixture supplier · Supplier bill', amountMinor: 1000 }),
      );
      await db.update(expenses).set({ status: 'reimbursed' }).where(eq(expenses.id, imported!.id));
      const importedPostings = (await db.select().from(accountingEvents).where(eq(accountingEvents.sourceId, imported!.id)))!;
      expect(importedPostings).toHaveLength(1);
      expect(importedPostings[0]!.effects).toContainEqual({ account: 'reimbursement', amount: '10' });

      const authStore = new DrizzleAuthStore(db);
      const encryptionKey = 'supplementary-postgresql-test-key';
      const storage = new LocalStorageService(directory);
      const receiptKey = `expense-receipts/${workspaceId}/sample-receipt`;
      await storage.putObject(receiptKey, Buffer.from('test receipt'), 'application/pdf');
      await db.update(expenses).set({ receiptStorageKey: receiptKey, receiptMimeType: 'application/pdf' }).where(eq(expenses.id, expense!.id));
      const backup = new BackupService(db, authStore, new AuthService(authStore, encryptionKey), storage, encryptionKey);
      const fileProofPrefix = `workspaces/${workspaceId}/payment-proofs/${invoice!.id}/`;
      const proofKey = `${fileProofPrefix}fixture.pdf`;
      await storage.putObject(proofKey, Buffer.from('test payment proof'), 'application/pdf');
      const [proof] = await db.insert(files).values({ workspaceId, name: 'Payment proof.pdf', storageKey: proofKey }).returning();
      await db
        .insert(files)
        .values({ workspaceId, name: 'Unavailable after metadata restore.pdf', storageKey: `workspaces/${workspaceId}/missing/${randomUUID()}` });
      const run = await backup.createBackup(workspaceId, { trigger: 'manual', includeFiles: true });
      const archive = await backup.getRunArchive(workspaceId, run.id);
      expect(archive?.run.filesCount).toBe(2);
      expect(await backup.restoreArchive(archive!.bytes, { targetWorkspaceId: workspaceId })).toMatchObject({ filesRestored: 2, workspaceId });
      const [restoredProof] = await db.select().from(files).where(eq(files.id, proof!.id));
      expect(restoredProof?.storageKey.startsWith(fileProofPrefix)).toBe(true);
      expect(restoredProof?.storageKey).not.toBe(proofKey);
      expect(Buffer.from((await storage.getObject(restoredProof!.storageKey))!).toString()).toBe('test payment proof');
      const restored = await service.ledger(workspace, { accountId: account('receivable').id, from: '2026-12-01', to: '2026-12-31', page: 1 });
      expect(restored).toMatchObject({ totalRows: 3, closingMinor: 4500 });
      expect(await backup.getRunArchive(workspaceId, run.id)).not.toBeNull();
      const nextRun = await backup.createBackup(workspaceId, { trigger: 'manual', includeFiles: true });
      expect(nextRun.filesCount).toBe(2);
      await db.insert(files).values({ workspaceId, name: 'Actual missing upload.pdf', storageKey: `workspaces/${workspaceId}/files/${randomUUID()}` });
      await expect(backup.createBackup(workspaceId, { trigger: 'manual', includeFiles: true })).rejects.toThrow(/unavailable|could not be read|missing/i);
    } finally {
      await queryClient.end();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
