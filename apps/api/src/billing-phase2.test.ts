import { describe, expect, it } from 'vitest';
import { renderCustomerStatementHtml } from '@crm-studio/pdf-templates';
import { computeEstimateDepositMinor } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('Phase 2 Pro Billing Upgrades', () => {
  it('computes estimate deposit minor units cleanly for percent and fixed deposits', () => {
    expect(computeEstimateDepositMinor(10_000_000, 'percent', 2500)).toBe(2_500_000);
    expect(computeEstimateDepositMinor(10_000_000, 'fixed', 3_000_000)).toBe(3_000_000);
    expect(computeEstimateDepositMinor(10_000_000, 'fixed', 50_000_000)).toBe(10_000_000);
    expect(computeEstimateDepositMinor(10_000_000, 'none', 2500)).toBe(0);
  });

  it('supports section headers, estimate deposits + split/deposit conversion, lump-sum payments + overpayment credit, bulk actions, and staff/portal statements', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      ENCRYPTION_KEY: 'phase-2-billing-upgrade-key-32b',
      APP_URL: 'https://studio.kora.test',
    });

    const app = createApp({
      env,
      authStore: new MemoryAuthStore(),
    });

    const setup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Kora Digital Studio',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Tunde Dev',
        adminEmail: 'tunde@kora.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setup.status).toBe(201);
    const cookie = cookieOf(setup);

    // Create two customers to verify statement isolation & multi-customer lump-sum validation
    const custARes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Zeta Retail Ltd', code: 'ZETA', email: 'ap@zeta.test', currency: 'NGN' }),
    });
    expect(custARes.status).toBe(201);
    const { customer: custA } = (await custARes.json()) as { customer: { id: string } };

    const custBRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Omega Foods Ltd', code: 'OMGA', email: 'ap@omega.test', currency: 'NGN' }),
    });
    expect(custBRes.status).toBe(201);
    const { customer: custB } = (await custBRes.json()) as { customer: { id: string } };

    const contactARes = await app.request(`/api/v1/customers/${custA.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ firstName: 'Chidi', lastName: 'Okafor', email: 'chidi@zeta.test', isPrimary: true }),
    });
    const { contact: contactA } = (await contactARes.json()) as { contact: { id: string } };

    await app.request(`/api/v1/contacts/${contactA.id}/portal`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        portalEnabled: true,
        password: 'ClientPassword1!',
        permissions: { projects: false, invoices: true, proposals: false, estimates: true, contracts: false, tickets: false, credit_notes: true },
      }),
    });

    // 1. Line item sections zeroing subtotal & tax + HTML section-row rendering
    const secInvRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        issueDate: '2026-10-05',
        dueDate: '2026-10-20',
        currency: 'NGN',
        status: 'sent',
        items: [
          { itemType: 'section', name: 'Phase 1: Discovery', description: 'Research & wireframes', quantity: 1, unit: 'section', unitPriceMinor: 999999 },
          { itemType: 'item', name: 'UX Audit', quantity: 2, unit: 'day', unitPriceMinor: 5_000_000 },
          { itemType: 'section', name: 'Phase 2: Delivery', description: '', quantity: 1, unit: 'section', unitPriceMinor: 0 },
          { itemType: 'item', name: 'Build Out', quantity: 1, unit: 'sprint', unitPriceMinor: 10_000_000 },
        ],
      }),
    });
    expect(secInvRes.status).toBe(201);
    const { invoice: secInv } = (await secInvRes.json()) as {
      invoice: { id: string; subtotalMinor: number; totalMinor: number; items: Array<{ itemType: string; unitPriceMinor: number }> };
    };
    // Section price 999999 was ignored & forced to 0; subtotal = 2*5M + 10M = 20M
    expect(secInv.subtotalMinor).toBe(20_000_000);
    expect(secInv.totalMinor).toBe(20_000_000);
    expect(secInv.items[0]!.itemType).toBe('section');
    expect(secInv.items[0]!.unitPriceMinor).toBe(0);

    const htmlRes = await app.request(`/api/v1/billing/documents/invoice/${secInv.id}/html`, { headers: { cookie } });
    expect(htmlRes.status).toBe(200);
    const invHtml = await htmlRes.text();
    expect(invHtml).toContain('class="section-row"');
    expect(invHtml).toContain('Phase 1: Discovery');

    // Create a second invoice for Cust A and one for Cust B
    const inv2Res = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        issueDate: '2026-11-05',
        dueDate: '2026-11-15',
        currency: 'NGN',
        status: 'sent',
        items: [{ itemType: 'item', name: 'Monthly Support', quantity: 1, unitPriceMinor: 5_000_000 }],
      }),
    });
    expect(inv2Res.status).toBe(201);
    const { invoice: inv2 } = (await inv2Res.json()) as { invoice: { id: string; totalMinor: number } };

    await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custB.id,
        issueDate: '2026-11-10',
        dueDate: '2026-11-25',
        currency: 'NGN',
        status: 'sent',
        items: [{ itemType: 'item', name: 'Omega Secret Engagement', quantity: 1, unitPriceMinor: 9_000_000 }],
      }),
    });

    // 2. Lump-Sum Payment: guard on unallocated excess + multi-invoice allocation + overpayment Credit Note
    const rejectExcessRes = await app.request('/api/v1/payments/lump-sum', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        method: 'bank_transfer',
        totalAmountMinor: 30_000_000,
        currency: 'NGN',
        paymentDate: '2026-11-20',
        allocations: [{ invoiceId: secInv.id, amountMinor: 20_000_000 }],
        createCreditForOverpayment: false,
      }),
    });
    expect(rejectExcessRes.status).toBe(400);
    const excessErr = (await rejectExcessRes.json()) as { code: string };
    expect(excessErr.code).toBe('UNALLOCATED_EXCESS');

    const lumpRes = await app.request('/api/v1/payments/lump-sum', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        method: 'bank_transfer',
        totalAmountMinor: 27_000_000,
        currency: 'NGN',
        paymentDate: '2026-11-20',
        reference: 'WIRE-LUMP-01',
        allocations: [
          { invoiceId: secInv.id, amountMinor: 20_000_000 },
          { invoiceId: inv2.id, amountMinor: 3_000_000 },
        ],
        createCreditForOverpayment: true,
      }),
    });
    expect(lumpRes.status).toBe(201);
    const lump = (await lumpRes.json()) as {
      payments: Array<{ id: string }>;
      invoices: Array<{ id: string; status: string; balanceDueMinor: number }>;
      overpaymentCreditNote: { id: string; totalMinor: number; remainingMinor: number; status: string } | null;
      totalAllocatedMinor: number;
      excessMinor: number;
    };
    expect(lump.payments).toHaveLength(2);
    expect(lump.totalAllocatedMinor).toBe(23_000_000);
    expect(lump.excessMinor).toBe(4_000_000);
    expect(lump.invoices[0]!.status).toBe('paid');
    expect(lump.invoices[0]!.balanceDueMinor).toBe(0);
    expect(lump.invoices[1]!.status).toBe('partially_paid');
    expect(lump.invoices[1]!.balanceDueMinor).toBe(2_000_000);
    expect(lump.overpaymentCreditNote).toBeTruthy();
    expect(lump.overpaymentCreditNote!.totalMinor).toBe(4_000_000);
    expect(lump.overpaymentCreditNote!.status).toBe('open');

    // 3. Customer Statement: opening balance, ledger, aging, HTML & strict Portal isolation
    // secInv was 2026-10-05 (20M). Querying 2026-11-01..2026-12-31 must have openingBalanceMinor = 20_000_000!
    const stmtRes = await app.request(`/api/v1/customers/${custA.id}/statement?from=2026-11-01&to=2026-12-31&currency=NGN`, { headers: { cookie } });
    expect(stmtRes.status).toBe(200);
    const { statement } = (await stmtRes.json()) as {
      statement: {
        openingBalanceMinor: number;
        invoicedMinor: number;
        paymentsMinor: number;
        creditsIssuedMinor: number;
        closingBalanceMinor: number;
        aging: { days31To60Minor: number; totalOutstandingMinor: number };
        entries: Array<{ kind: string; runningBalanceMinor: number }>;
      };
    };
    expect(statement.openingBalanceMinor).toBe(20_000_000);
    expect(statement.invoicedMinor).toBe(5_000_000);
    expect(statement.paymentsMinor).toBe(23_000_000);
    expect(statement.creditsIssuedMinor).toBe(4_000_000);
    // Closing: 20M opening + 5M invoiced - 23M payments - 4M credit = -2_000_000 net credit on account
    expect(statement.closingBalanceMinor).toBe(-2_000_000);
    // Open invoice inv2 (due 2026-11-15) as of 2026-12-31 is 46 days past due -> in days31To60Minor bucket (2_000_000)
    expect(statement.aging.days31To60Minor).toBe(2_000_000);
    expect(statement.aging.totalOutstandingMinor).toBe(2_000_000);

    const stmtHtmlRes = await app.request(`/api/v1/customers/${custA.id}/statement/html?from=2026-11-01&to=2026-12-31&currency=NGN`, { headers: { cookie } });
    expect(stmtHtmlRes.status).toBe(200);
    const stmtHtml = await stmtHtmlRes.text();
    expect(stmtHtml).toContain('STATEMENT OF ACCOUNT');
    expect(stmtHtml).toContain('Zeta Retail Ltd');

    // Portal isolation check
    const portalLoginRes = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@zeta.test', password: 'ClientPassword1!' }),
    });
    expect(portalLoginRes.status).toBe(200);
    const portalCookie = cookieOf(portalLoginRes);

    const portalStmtRes = await app.request('/api/v1/portal/statement?from=2026-11-01&to=2026-12-31', {
      headers: { cookie: portalCookie },
    });
    expect(portalStmtRes.status).toBe(200);
    const portalHtml = await app.request('/api/v1/portal/statement/html', { headers: { cookie: portalCookie } });
    expect(portalHtml.status).toBe(200);
    expect(portalHtml.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(portalHtml.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const portalStmt = (await portalStmtRes.json()) as {
      statement: { customerId: string; invoicedMinor: number };
    };
    expect(portalStmt.statement.customerId).toBe(custA.id);
    expect(portalStmt.statement.invoicedMinor).toBe(5_000_000); // Zero leakage of Cust B's 9M invoice!

    // 4. Estimate Deposits + Public Acceptance Deposit Schedule + Explicit Split Conversion + Duplicate
    const estDepRes = await app.request('/api/v1/estimates', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        currency: 'NGN',
        depositType: 'percent',
        depositValue: 3000, // 30%
        autoConvertToInvoice: false,
        items: [
          { itemType: 'section', name: 'Platform Scope', quantity: 1, unit: 'section', unitPriceMinor: 0 },
          { itemType: 'item', name: 'Core Portal Build', quantity: 1, unitPriceMinor: 20_000_000 },
        ],
      }),
    });
    expect(estDepRes.status).toBe(201);
    const { estimate: estDep } = (await estDepRes.json()) as {
      estimate: { id: string; publicToken: string; totalMinor: number; depositMinor: number };
    };
    expect(estDep.totalMinor).toBe(20_000_000);
    expect(estDep.depositMinor).toBe(6_000_000);

    // Public acceptance with deposit > 0 auto-converts and populates 2-stage paymentSchedule
    const acceptDepRes = await app.request(`/api/v1/public/estimate/${estDep.publicToken}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signerName: 'Chidi Okafor', signerEmail: 'chidi@zeta.test', signatureData: 'Chidi Okafor' }),
    });
    expect(acceptDepRes.status).toBe(200);
    const acceptDep = (await acceptDepRes.json()) as {
      convertedInvoice: { id: string; paymentSchedule: Array<{ label: string; amountMinor: number }> } | null;
    };
    expect(acceptDep.convertedInvoice).toBeTruthy();
    expect(acceptDep.convertedInvoice!.paymentSchedule).toHaveLength(2);
    expect(acceptDep.convertedInvoice!.paymentSchedule[0]!.amountMinor).toBe(6_000_000);
    expect(acceptDep.convertedInvoice!.paymentSchedule[1]!.amountMinor).toBe(14_000_000);

    // Explicit Split Conversion on another fixed-deposit estimate creates 2 invoices (Deposit + Final Balance)
    const estSplitRes = await app.request('/api/v1/estimates', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        currency: 'NGN',
        depositType: 'fixed',
        depositValue: 4_000_000,
        items: [{ itemType: 'item', name: 'Brand Kit', quantity: 1, unitPriceMinor: 10_000_000 }],
      }),
    });
    const { estimate: estSplit } = (await estSplitRes.json()) as { estimate: { id: string } };
    const splitConvRes = await app.request(`/api/v1/estimates/${estSplit.id}/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ mode: 'split', dueDays: 30 }),
    });
    expect(splitConvRes.status).toBe(201);
    const splitConv = (await splitConvRes.json()) as {
      invoice: { totalMinor: number };
      secondaryInvoice: { totalMinor: number } | null;
    };
    expect(splitConv.invoice.totalMinor).toBe(4_000_000);
    expect(splitConv.secondaryInvoice).toBeTruthy();
    expect(splitConv.secondaryInvoice!.totalMinor).toBe(6_000_000);

    // 5. Bulk Actions (Invoices + Estimates) with Partial Failure Reporting
    const bulkEstRes = await app.request('/api/v1/estimates/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        ids: [estSplit.id, '00000000-0000-4000-8000-000000000000'],
        action: 'duplicate',
      }),
    });
    expect(bulkEstRes.status).toBe(200);
    const bulkEst = (await bulkEstRes.json()) as { succeededIds: string[]; failed: Array<{ id: string }> };
    expect(bulkEst.succeededIds).toHaveLength(1);
    expect(bulkEst.failed).toHaveLength(1);

    const dupEstId = bulkEst.succeededIds[0]!;
    const bulkExpRes = await app.request('/api/v1/estimates/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ ids: [dupEstId], action: 'mark_expired' }),
    });
    expect(bulkExpRes.status).toBe(200);
    const dupEstGet = await app.request(`/api/v1/estimates/${dupEstId}`, { headers: { cookie } });
    expect(((await dupEstGet.json()) as { estimate: { status: string } }).estimate.status).toBe('expired');

    // Create a fresh draft invoice to bulk send & bulk void alongside already-paid secInv (should fail to void!)
    const draftInvRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        currency: 'NGN',
        status: 'draft',
        items: [{ itemType: 'item', name: 'Ad-hoc Audit', quantity: 1, unitPriceMinor: 1_000_000 }],
      }),
    });
    const { invoice: draftInv } = (await draftInvRes.json()) as { invoice: { id: string } };

    const bulkVoidRes = await app.request('/api/v1/invoices/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ ids: [draftInv.id, secInv.id], action: 'void' }),
    });
    expect(bulkVoidRes.status).toBe(200);
    const bulkVoid = (await bulkVoidRes.json()) as { succeededIds: string[]; failed: Array<{ id: string }> };
    expect(bulkVoid.succeededIds).toEqual([draftInv.id]);
    expect(bulkVoid.failed.map(f => f.id)).toEqual([secInv.id]);

    // 6. Security regressions: CSS injection defense, UUID/date/currency validation, security headers, portal permission & lump-sum bounds
    const injectedStmtHtml = renderCustomerStatementHtml({
      workspace: {
        name: 'Kora Digital Studio',
        brandColor: '#000; } body { background: url(https://evil.test); }',
      },
      customer: { companyName: 'Zeta Retail Ltd' },
      statement: {
        customerId: custA.id,
        customerName: 'Zeta Retail Ltd',
        customerEmail: 'ap@zeta.test',
        currency: 'NGN',
        availableCurrencies: ['NGN'],
        fromDate: '2026-10-01',
        toDate: '2026-10-31',
        openingBalanceMinor: 0,
        invoicedMinor: 0,
        paymentsMinor: 0,
        creditsIssuedMinor: 0,
        refundsMinor: 0,
        closingBalanceMinor: 0,
        aging: {
          currentMinor: 0,
          days1To30Minor: 0,
          days31To60Minor: 0,
          days61To90Minor: 0,
          over90DaysMinor: 0,
          totalOutstandingMinor: 0,
        },
        entries: [],
        generatedAt: '2026-10-31T00:00:00.000Z',
      },
    });
    expect(injectedStmtHtml).not.toContain('evil.test');
    expect(injectedStmtHtml).toContain('#4b5bd6');

    const badUnbilledRes = await app.request('/api/v1/billing/unbilled?customerId=not-a-uuid', { headers: { cookie } });
    expect(badUnbilledRes.status).toBe(400);

    const badStmtUuidRes = await app.request('/api/v1/customers/not-a-uuid/statement', { headers: { cookie } });
    expect(badStmtUuidRes.status).toBe(400);

    const badQueryStmtRes = await app.request(`/api/v1/customers/${custA.id}/statement?from=invalid-date&to=9999-99-99&currency=USD%3B`, {
      headers: { cookie },
    });
    expect(badQueryStmtRes.status).toBe(200);
    const sanitizedStmt = (await badQueryStmtRes.json()) as {
      statement: { fromDate: string; toDate: string; currency: string };
    };
    expect(sanitizedStmt.statement.fromDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sanitizedStmt.statement.toDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sanitizedStmt.statement.currency).toBe('NGN');

    const staffStmtHtmlRes = await app.request(`/api/v1/customers/${custA.id}/statement/html`, { headers: { cookie } });
    expect(staffStmtHtmlRes.status).toBe(200);
    expect(staffStmtHtmlRes.headers.get('cache-control')).toBe('no-store');
    expect(staffStmtHtmlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(staffStmtHtmlRes.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(staffStmtHtmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(staffStmtHtmlRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(staffStmtHtmlRes.headers.get('content-security-policy')).toContain("default-src 'self'");

    const badLumpAllocRes = await app.request('/api/v1/payments/lump-sum', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: custA.id,
        method: 'bank_transfer',
        totalAmountMinor: 100_000,
        currency: 'NGN',
        allocations: Array.from({ length: 201 }, () => ({ invoiceId: draftInv.id, amountMinor: 100 })),
      }),
    });
    expect(badLumpAllocRes.status).toBe(400);

    // Portal contact with invoices=false must get 403 on all statement endpoints
    await app.request(`/api/v1/contacts/${contactA.id}/portal`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        portalEnabled: true,
        permissions: { projects: true, invoices: false, proposals: false, estimates: false, contracts: false, tickets: false, credit_notes: false },
      }),
    });
    const portalRelogin = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@zeta.test', password: 'ClientPassword1!' }),
    });
    const limitedPortalCookie = cookieOf(portalRelogin);
    expect((await app.request('/api/v1/portal/statement', { headers: { cookie: limitedPortalCookie } })).status).toBe(403);
    expect((await app.request('/api/v1/portal/statement/html', { headers: { cookie: limitedPortalCookie } })).status).toBe(403);
    expect((await app.request('/api/v1/portal/statement/pdf', { headers: { cookie: limitedPortalCookie } })).status).toBe(403);
  }, 20_000);
});
