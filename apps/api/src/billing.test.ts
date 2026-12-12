import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('CRM Studio Phase 3 APIs (Numbering, Catalog/Taxes, Invoicing, Recurring, Estimates, Credit Notes, PDFs & Public URLs)', () => {
  it('verifies end-to-end Phase 3.1–3.6 workflows including concurrency, credit allocation, auto-conversion, and PDF caching', async () => {
    const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-studio-pdf-test-'));
    let pdfRenderCalls = 0;

    try {
      const env = loadEnv({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'phase-3-test-key-32bytes',
        STORAGE_LOCAL_DIR: tmpStorage,
        APP_URL: 'https://studio.kora.test',
      });

      const app = createApp({
        env,
        authStore: new MemoryAuthStore(),
        pdfRenderer: async ({ html }) => {
          pdfRenderCalls += 1;
          expect(html).toContain('<!doctype html>');
          return new TextEncoder().encode(`%PDF-1.4\n%mock-render-${pdfRenderCalls}\n`);
        },
      });

      // 0. Setup workspace + customer + project + billable time & expense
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

      const custRes = await app.request('/api/v1/customers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          companyName: 'Paybridge Africa Ltd',
          code: 'PAYB',
          email: 'finance@paybridge.africa',
          currency: 'NGN',
          taxId: 'TIN-992817',
        }),
      });
      expect(custRes.status).toBe(201);
      const { customer } = (await custRes.json()) as { customer: { id: string; code: string } };

      const projRes = await app.request('/api/v1/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Paybridge Core Portal',
          key: 'PBP',
          customerId: customer.id,
          billingType: 'project_hours',
          hourlyRateMinor: 6_000_000,
        }),
      });
      expect(projRes.status).toBe(201);
      const { project } = (await projRes.json()) as { project: { id: string } };

      const timeRes = await app.request('/api/v1/time-entries', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          projectId: project.id,
          description: 'API Architecture Consulting',
          startedAt: '2026-12-01T09:00:00Z',
          endedAt: '2026-12-01T11:00:00Z',
          durationMinutes: 120,
          isBillable: true,
          hourlyRateMinor: 6_000_000,
          currency: 'NGN',
        }),
      });
      expect(timeRes.status).toBe(201);
      const { entry: timeEntry } = (await timeRes.json()) as { entry: { id: string } };

      const expRes = await app.request('/api/v1/expenses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          projectId: project.id,
          customerId: customer.id,
          title: 'SSL & Cloud Provisioning',
          amountMinor: 5_000_000,
          currency: 'NGN',
          expenseDate: '2026-12-01',
          isBillable: true,
        }),
      });
      expect(expRes.status).toBe(201);
      const { expense } = (await expRes.json()) as { expense: { id: string } };

      const rolesResponse = await app.request('/api/v1/roles', { headers: { cookie } });
      const { roles } = (await rolesResponse.json()) as { roles: Array<{ id: string; key: string }> };
      const reviewerEmail = 'phase-three-reviewer@kora.test';
      const invitation = await app.request('/api/v1/members/invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: 'Expense Reviewer', email: reviewerEmail, roleId: roles.find(role => role.key === 'admin')!.id }),
      });
      expect(invitation.status).toBe(201);
      const { temporaryPassword } = (await invitation.json()) as { temporaryPassword: string };
      const reviewer = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: reviewerEmail, password: temporaryPassword }),
      });
      expect(reviewer.status).toBe(200);
      const approval = await app.request(`/api/v1/expenses/${expense.id}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieOf(reviewer) },
        body: JSON.stringify({ status: 'approved' }),
      });
      expect(approval.status).toBe(200);

      // 3.1 Configure Document Numbering & Branding + Verify Concurrent Creation Has Zero Collisions
      const numList = await app.request('/api/v1/billing/numbering', { headers: { cookie } });
      expect(numList.status).toBe(200);
      const numData = (await numList.json()) as { configs: Array<{ documentType: string }> };
      expect(numData.configs).toHaveLength(7);

      const updNum = await app.request('/api/v1/billing/numbering/invoice', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          mode: 'custom',
          prefix: 'KORA/',
          suffix: '',
          padding: 4,
          randomLength: 6,
          customPattern: '{PREFIX}{YYYY}/{CLIENT_CODE}-{SEQ:4}',
          resetCycle: 'yearly',
          nextSequence: 100,
        }),
      });
      expect(updNum.status).toBe(200);

      await app.request('/api/v1/billing/branding', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          defaultTemplate: 'bold_brand',
          bankDetails: 'GTBank · 0123456789 · Kora Digital Ltd',
          taxId: 'TIN-KORA-01',
        }),
      });

      // Concurrent creation of 5 invoices — must never collide
      const concurrent = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          app.request('/api/v1/invoices', {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie },
            body: JSON.stringify({
              customerId: customer.id,
              issueDate: '2026-12-08',
              dueDate: '2026-12-22',
              items: [{ name: `Batch Service #${idx + 1}`, quantity: 1, unitPriceMinor: 1_000_000 }],
            }),
          }),
        ),
      );
      const batchNumbers = new Set<string>();
      for (const r of concurrent) {
        expect(r.status).toBe(201);
        const body = (await r.json()) as { invoice: { invoiceNumber: string } };
        batchNumbers.add(body.invoice.invoiceNumber);
      }
      expect(batchNumbers.size).toBe(5);
      expect(batchNumbers.has('KORA/2026/PAYB-0100')).toBe(true);
      expect(batchNumbers.has('KORA/2026/PAYB-0104')).toBe(true);

      // 3.2 Multi-Tax (VAT + WHT), Multi-Currency & Catalog Item
      const taxesRes = await app.request('/api/v1/billing/taxes', { headers: { cookie } });
      const { taxes } = (await taxesRes.json()) as { taxes: Array<{ id: string; code: string; taxType: string }> };
      const vatTax = taxes.find(t => t.code === 'VAT')!;
      const whtTax = taxes.find(t => t.code === 'WHT')!;
      expect(vatTax).toBeTruthy();
      expect(whtTax).toBeTruthy();

      const catRes = await app.request('/api/v1/billing/catalog', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          sku: 'AUDIT-01',
          name: 'Security & Architecture Audit',
          unit: 'engagement',
          unitPriceMinor: 20_000_000,
          currency: 'NGN',
          defaultTaxRateIds: [vatTax.id],
          category: 'Consulting',
        }),
      });
      expect(catRes.status).toBe(201);

      const currRes = await app.request('/api/v1/billing/currencies', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          code: 'USD',
          name: 'US Dollar',
          symbol: '$',
          decimals: 2,
          exchangeRateMicros: 1_650_000_000,
          isBase: false,
          isActive: true,
        }),
      });
      expect(currRes.status).toBe(200);

      // 3.3 Invoice with Billable Time & Expense Import + Multi-Tax + Overdue Detection + Recurring Billing
      const mainInvRes = await app.request('/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          projectId: project.id,
          issueDate: '2026-11-01',
          dueDate: '2026-11-15',
          currency: 'NGN',
          status: 'sent',
          items: [
            {
              name: 'Platform Implementation',
              quantity: 1,
              unit: 'project',
              unitPriceMinor: 100_000_000, // ₦1,000,000
              taxRateIds: [vatTax.id, whtTax.id], // +7.5% VAT (+7.5M) -5% WHT (-5M) = net +2.5M
            },
          ],
          importTimeEntryIds: [timeEntry.id], // 2 hrs @ 6M = 12M
          importExpenseIds: [expense.id], // 5M
        }),
      });
      expect(mainInvRes.status).toBe(201);
      const { invoice: mainInv } = (await mainInvRes.json()) as {
        invoice: {
          id: string;
          invoiceNumber: string;
          publicToken: string;
          subtotalMinor: number;
          taxTotalMinor: number;
          totalMinor: number;
          balanceDueMinor: number;
          items: unknown[];
        };
      };
      expect(mainInv.items).toHaveLength(3);
      expect(mainInv.subtotalMinor).toBe(117_000_000); // 100M + 12M + 5M
      expect(mainInv.taxTotalMinor).toBe(2_500_000); // +7.5M VAT - 5M WHT
      expect(mainInv.totalMinor).toBe(119_500_000);

      // Verify project financials now show 0 unbilled time & expenses
      const finAfter = await app.request(`/api/v1/projects/${project.id}/financials`, { headers: { cookie } });
      const { summary: finSum } = (await finAfter.json()) as { summary: { unbilledTimeEntries: unknown[]; unbilledExpenses: unknown[] } };
      expect(finSum.unbilledTimeEntries).toHaveLength(0);
      expect(finSum.unbilledExpenses).toHaveLength(0);

      // Overdue check flags mainInv and queues reminder
      const overdueRes = await app.request('/api/v1/billing/invoices/check-overdue', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ asOfDate: '2026-12-08' }),
      });
      expect(overdueRes.status).toBe(200);
      const overdueData = (await overdueRes.json()) as { flagged: Array<{ id: string; status: string }>; reminders: Array<{ invoiceId: string }> };
      expect(overdueData.flagged.some(i => i.id === mainInv.id && i.status === 'overdue')).toBe(true);
      expect(overdueData.reminders.some(r => r.invoiceId === mainInv.id)).toBe(true);

      // Recurring invoice schedule -> run due -> generates numbered invoice & advances schedule
      const recRes = await app.request('/api/v1/billing/recurring', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          title: 'Monthly SLA Retainer',
          frequency: 'monthly',
          nextRunDate: '2026-12-01',
          maxOccurrences: 3,
          autoSend: true,
          currency: 'NGN',
          items: [{ name: 'Monthly Support Retainer', quantity: 1, unitPriceMinor: 25_000_000 }],
        }),
      });
      expect(recRes.status).toBe(201);

      const runRecRes = await app.request('/api/v1/billing/recurring/run-due', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ asOfDate: '2026-12-08' }),
      });
      expect(runRecRes.status).toBe(200);
      const { generated } = (await runRecRes.json()) as { generated: Array<{ status: string; recurringScheduleId: string }> };
      expect(generated).toHaveLength(1);
      expect(generated[0]!.status).toBe('sent');
      expect(generated[0]!.recurringScheduleId).toBeTruthy();

      // 3.4 Estimates with Optional Add-On + Public View + Client E-Signature Acceptance -> Auto-Convert to Invoice + Project
      const estRes = await app.request('/api/v1/estimates', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          issueDate: '2026-12-08',
          expiryDate: '2026-12-31',
          currency: 'NGN',
          status: 'sent',
          autoConvertToInvoice: true,
          autoCreateProject: true,
          items: [
            { name: 'Brand Refresh Package', quantity: 1, unitPriceMinor: 50_000_000, taxRateIds: [vatTax.id] },
            { name: 'Motion Graphics Add-On', quantity: 1, unitPriceMinor: 10_000_000, taxRateIds: [vatTax.id], isOptional: true, isSelected: false },
          ],
        }),
      });
      expect(estRes.status).toBe(201);
      const { estimate } = (await estRes.json()) as {
        estimate: { id: string; publicToken: string; totalMinor: number; items: Array<{ id: string; isOptional: boolean }> };
      };
      expect(estimate.totalMinor).toBe(53_750_000); // 50M + 7.5% VAT (optional excluded)
      const optItem = estimate.items.find(i => i.isOptional)!;

      // Client views public estimate -> increments view count & moves sent -> viewed
      const pubEst = await app.request(`/api/v1/public/estimate/${estimate.publicToken}`);
      expect(pubEst.status).toBe(200);
      const pubEstData = (await pubEst.json()) as { estimate: { status: string; viewCount: number } };
      expect(pubEstData.estimate.status).toBe('viewed');
      expect(pubEstData.estimate.viewCount).toBe(1);

      // Client selects optional add-on & signs estimate -> auto-converts to Invoice + Project!
      const acceptRes = await app.request(`/api/v1/public/estimate/${estimate.publicToken}/accept`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '41.58.12.9' },
        body: JSON.stringify({
          signerName: 'Chidi Okafor',
          signerEmail: 'chidi@paybridge.africa',
          signatureData: 'Chidi Okafor',
          selectedOptionalItemIds: [optItem.id],
        }),
      });
      expect(acceptRes.status).toBe(200);
      const accepted = (await acceptRes.json()) as {
        estimate: { status: string; acceptedIp: string; convertedInvoiceId: string; totalMinor: number };
        convertedInvoice: { id: string; sourceEstimateId: string; totalMinor: number };
        convertedProjectId: string;
      };
      expect(accepted.estimate.status).toBe('invoiced');
      expect(accepted.estimate.acceptedIp).toBe('41.58.12.9');
      expect(accepted.estimate.totalMinor).toBe(64_500_000); // (50M + 10M) * 1.075
      expect(accepted.convertedInvoice.sourceEstimateId).toBe(estimate.id);
      expect(accepted.convertedInvoice.totalMinor).toBe(64_500_000);
      expect(accepted.convertedProjectId).toBeTruthy();

      // 3.5 Credit Notes & Atomic Credit Allocation + Credit Refund
      const cnRes = await app.request('/api/v1/credit-notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          sourceInvoiceId: accepted.convertedInvoice.id,
          currency: 'NGN',
          reason: 'Loyalty credit adjustment',
          items: [{ name: 'Partner Loyalty Credit', quantity: 1, unitPriceMinor: 30_000_000 }],
        }),
      });
      expect(cnRes.status).toBe(201);
      const { creditNote } = (await cnRes.json()) as { creditNote: { id: string; publicToken: string; remainingMinor: number } };
      expect(creditNote.remainingMinor).toBe(30_000_000);

      // Apply 20M credit to convertedInvoice -> atomically updates both balances & statuses
      const applyRes = await app.request(`/api/v1/credit-notes/${creditNote.id}/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          invoiceId: accepted.convertedInvoice.id,
          amountMinor: 20_000_000,
          notes: 'Partial settlement from credit note',
        }),
      });
      expect(applyRes.status).toBe(201);
      const applied = (await applyRes.json()) as {
        creditNote: { status: string; remainingMinor: number; creditsAppliedMinor: number };
        invoice: { status: string; creditsAppliedMinor: number; balanceDueMinor: number };
      };
      expect(applied.creditNote.status).toBe('partially_applied');
      expect(applied.creditNote.remainingMinor).toBe(10_000_000);
      expect(applied.invoice.status).toBe('partially_paid');
      expect(applied.invoice.creditsAppliedMinor).toBe(20_000_000);
      expect(applied.invoice.balanceDueMinor).toBe(44_500_000);

      // Refund the remaining 10M credit -> credit note closes atomically
      const refundRes = await app.request(`/api/v1/credit-notes/${creditNote.id}/refund`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          amountMinor: 10_000_000,
          paymentMode: 'bank_transfer',
          reference: 'GTB-REF-991',
        }),
      });
      expect(refundRes.status).toBe(201);
      const refunded = (await refundRes.json()) as { creditNote: { status: string; remainingMinor: number; refundedMinor: number } };
      expect(refunded.creditNote.status).toBe('closed');
      expect(refunded.creditNote.remainingMinor).toBe(0);
      expect(refunded.creditNote.refundedMinor).toBe(10_000_000);

      // 3.6 Public Invoice URL, Client Comments, HTML Template & Cached PDF Generation/Invalidation
      const pubInvRes = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}`);
      expect(pubInvRes.status).toBe(200);
      const pubInv = (await pubInvRes.json()) as { invoice: { viewCount: number }; workspace: { bankDetails: string } };
      expect(pubInv.invoice.viewCount).toBe(1);
      expect(pubInv.workspace.bankDetails).toContain('GTBank');

      const commentRes = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          authorName: 'Chidi Okafor',
          authorEmail: 'chidi@paybridge.africa',
          body: 'Transfer scheduled for Friday morning.',
        }),
      });
      expect(commentRes.status).toBe(201);

      const htmlRes = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}/html`);
      expect(htmlRes.status).toBe(200);
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain('₦');
      expect(htmlText).toContain('OVERDUE');
      expect(htmlText).toContain('GTBank · 0123456789');
      expect(htmlText).toContain('<svg'); // QR code to public link

      // PDF cache MISS -> HIT -> edit invoice invalidates cache -> MISS
      const pdf1 = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}/pdf`);
      expect(pdf1.status).toBe(200);
      expect(pdf1.headers.get('content-type')).toBe('application/pdf');
      expect(pdf1.headers.get('x-pdf-cache')).toBe('MISS');
      expect(pdfRenderCalls).toBe(1);

      const pdf2 = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}/pdf`);
      expect(pdf2.status).toBe(200);
      expect(pdf2.headers.get('x-pdf-cache')).toBe('HIT');
      expect(pdfRenderCalls).toBe(1); // served from cache!

      // Edit invoice notes -> bumps pdfVersion -> cache invalidated!
      const editInv = await app.request(`/api/v1/invoices/${mainInv.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ notes: 'Updated payment narration note.' }),
      });
      expect(editInv.status).toBe(200);

      const pdf3 = await app.request(`/api/v1/public/invoice/${mainInv.publicToken}/pdf`);
      expect(pdf3.status).toBe(200);
      expect(pdf3.headers.get('x-pdf-cache')).toBe('MISS');
      expect(pdfRenderCalls).toBe(2);
    } finally {
      await fs.rm(tmpStorage, { recursive: true, force: true });
    }
  });
});
