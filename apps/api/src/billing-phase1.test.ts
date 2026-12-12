import { describe, expect, it } from 'vitest';
import { advanceRecurringRunDate, computeUpcomingRunDates, expandRecurringPlaceholders } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('Phase 1 Billing UX & Functionality Upgrades', () => {
  it('expands recurring placeholders and computes upcoming run dates accurately (including Feb month-end clamping and end boundaries)', () => {
    expect(expandRecurringPlaceholders('Retainer for {{month_name}} {{year}} ({{billing_period}}, {{quarter}})', '2026-02-15', 'monthly', 1)).toBe(
      'Retainer for February 2026 (February 2026, Q1 2026)',
    );

    expect(expandRecurringPlaceholders('Annual renewal {{billing_period}}', '2026-10-01', 'yearly', 1)).toBe('Annual renewal 2026');

    expect(advanceRecurringRunDate('2026-01-31', 'monthly', 1)).toBe('2026-02-28');
    expect(advanceRecurringRunDate('2024-01-31', 'monthly', 1)).toBe('2024-02-29');

    const dates = computeUpcomingRunDates('2026-01-31', 'monthly', 1, {
      count: 6,
      maxOccurrences: 4,
      occurrencesGenerated: 1,
    });
    // Only 3 remaining occurrences (max 4 - generated 1), advancing step-by-step matching DB nextRunDate
    expect(dates).toEqual(['2026-01-31', '2026-02-28', '2026-03-28']);

    const endBounded = computeUpcomingRunDates('2026-05-01', 'monthly', 1, {
      count: 6,
      endDate: '2026-07-01',
    });
    expect(endBounded).toEqual(['2026-05-01', '2026-06-01', '2026-07-01']);
  });

  it('supports recurring full edit + placeholder expansion + history, custom send options, unbilled customer lookup, credit note edit + guard, and available invoice credit lookup', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      ENCRYPTION_KEY: 'phase-1-billing-upgrade-key-32b',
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

    // Create customer + project + unbilled time & expense
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        companyName: 'Paybridge Africa Ltd',
        code: 'PAYB',
        email: 'finance@paybridge.africa',
        currency: 'NGN',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Paybridge Mobile App',
        key: 'PMA',
        customerId: customer.id,
        billingType: 'project_hours',
        hourlyRateMinor: 5_000_000,
      }),
    });
    expect(projRes.status).toBe(201);
    const { project } = (await projRes.json()) as { project: { id: string } };

    const timeRes = await app.request('/api/v1/time-entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        projectId: project.id,
        description: 'Mobile Checkout UX',
        startedAt: '2026-11-10T09:00:00Z',
        endedAt: '2026-11-10T12:00:00Z',
        durationMinutes: 180,
        isBillable: true,
        hourlyRateMinor: 5_000_000,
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
        title: 'Push Notification Gateway',
        amountMinor: 2_500_000,
        currency: 'NGN',
        expenseDate: '2026-11-10',
        isBillable: true,
      }),
    });
    expect(expRes.status).toBe(201);
    const { expense } = (await expRes.json()) as { expense: { id: string } };

    const rolesResponse = await app.request('/api/v1/roles', { headers: { cookie } });
    const { roles } = (await rolesResponse.json()) as { roles: Array<{ id: string; key: string }> };
    const reviewerEmail = 'expense-reviewer@kora.test';
    const invited = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Expense Reviewer', email: reviewerEmail, roleId: roles.find(role => role.key === 'admin')!.id }),
    });
    expect(invited.status).toBe(201);
    const { temporaryPassword } = (await invited.json()) as { temporaryPassword: string };
    const reviewer = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: reviewerEmail, password: temporaryPassword }),
    });
    expect(reviewer.status).toBe(200);
    const approved = await app.request(`/api/v1/expenses/${expense.id}/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieOf(reviewer) },
      body: JSON.stringify({ status: 'approved' }),
    });
    expect(approved.status).toBe(200);

    // 1. Customer-wide unbilled items endpoint lists billable time & expenses
    const unbilledRes = await app.request(`/api/v1/billing/unbilled?customerId=${customer.id}`, {
      headers: { cookie },
    });
    expect(unbilledRes.status).toBe(200);
    const unbilled = (await unbilledRes.json()) as {
      timeEntries: Array<{ id: string; amountMinor: number; projectName: string }>;
      expenses: Array<{ id: string; billableAmountMinor: number; title: string }>;
    };
    expect(unbilled.timeEntries).toHaveLength(1);
    expect(unbilled.timeEntries[0]!.id).toBe(timeEntry.id);
    expect(unbilled.timeEntries[0]!.amountMinor).toBe(15_000_000);
    expect(unbilled.timeEntries[0]!.projectName).toBe('Paybridge Mobile App');
    expect(unbilled.expenses).toHaveLength(1);
    expect(unbilled.expenses[0]!.id).toBe(expense.id);
    expect(unbilled.expenses[0]!.billableAmountMinor).toBe(2_500_000);

    // Import into invoice -> unbilled becomes empty
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        projectId: project.id,
        issueDate: '2026-11-15',
        dueDate: '2026-11-30',
        currency: 'NGN',
        status: 'draft',
        importTimeEntryIds: [timeEntry.id],
        importExpenseIds: [expense.id],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice } = (await invRes.json()) as { invoice: { id: string; totalMinor: number } };
    expect(invoice.totalMinor).toBe(17_500_000);

    const unbilledAfterRes = await app.request(`/api/v1/billing/unbilled?customerId=${customer.id}`, {
      headers: { cookie },
    });
    expect(unbilledAfterRes.status).toBe(200);
    const unbilledAfter = (await unbilledAfterRes.json()) as {
      timeEntries: unknown[];
      expenses: unknown[];
    };
    expect(unbilledAfter.timeEntries).toHaveLength(0);
    expect(unbilledAfter.expenses).toHaveLength(0);

    // 2. Send invoice with custom recipient, CC, BCC, subject, customMessage & attachPdf: false
    const sendInvRes = await app.request(`/api/v1/invoices/${invoice.id}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        recipientEmail: 'ap@paybridge.africa',
        ccEmails: ['cfo@paybridge.africa'],
        bccEmails: ['audit@kora.test'],
        subject: 'Your November Invoice from Kora',
        customMessage: 'Please find attached November services.',
        attachPdf: false,
        channels: ['email'],
      }),
    });
    expect(sendInvRes.status).toBe(200);
    const sendInvBody = (await sendInvRes.json()) as {
      invoice: { status: string };
      deliveries: unknown[];
    };
    expect(sendInvBody.invoice.status).toBe('sent');
    expect(Array.isArray(sendInvBody.deliveries)).toBe(true);

    // Also confirm backward-compatible empty send body still works on estimates
    const estRes = await app.request('/api/v1/estimates', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        issueDate: '2026-11-15',
        expiryDate: '2026-12-15',
        currency: 'NGN',
        items: [{ name: 'Discovery Sprint', quantity: 1, unitPriceMinor: 8_000_000 }],
      }),
    });
    expect(estRes.status).toBe(201);
    const { estimate } = (await estRes.json()) as { estimate: { id: string } };

    const sendEstEmptyRes = await app.request(`/api/v1/estimates/${estimate.id}/send`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(sendEstEmptyRes.status).toBe(200);

    const sendEstOptsRes = await app.request(`/api/v1/estimates/${estimate.id}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        recipientEmail: 'procurement@paybridge.africa',
        ccEmails: ['legal@paybridge.africa'],
        subject: 'Discovery Sprint Proposal & Estimate',
        attachPdf: false,
      }),
    });
    expect(sendEstOptsRes.status).toBe(200);

    // 3. Credit Note editing while unallocated + CREDIT_IN_USE guard after allocation + Invoice detail available credit lookup
    const cnRes = await app.request('/api/v1/credit-notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        reason: 'Initial goodwill credit',
        items: [{ name: 'Service Adjustment', quantity: 1, unitPriceMinor: 3_000_000 }],
      }),
    });
    expect(cnRes.status).toBe(201);
    const { creditNote } = (await cnRes.json()) as { creditNote: { id: string; creditNoteNumber: string } };

    // Edit credit note while open & unallocated
    const cnPatchRes = await app.request(`/api/v1/credit-notes/${creditNote.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        reason: 'Updated Q4 Loyalty Credit',
        notes: 'Valid toward any open invoice',
        items: [{ name: 'Q4 Loyalty Credit', quantity: 1, unitPriceMinor: 5_000_000 }],
      }),
    });
    expect(cnPatchRes.status).toBe(200);
    const cnPatched = (await cnPatchRes.json()) as {
      creditNote: { reason: string; totalMinor: number; remainingMinor: number };
    };
    expect(cnPatched.creditNote.reason).toBe('Updated Q4 Loyalty Credit');
    expect(cnPatched.creditNote.totalMinor).toBe(5_000_000);
    expect(cnPatched.creditNote.remainingMinor).toBe(5_000_000);

    // Check GET /invoices/:id shows available customer credit notes & total
    const invDetailRes = await app.request(`/api/v1/invoices/${invoice.id}`, { headers: { cookie } });
    expect(invDetailRes.status).toBe(200);
    const invDetail = (await invDetailRes.json()) as {
      customerAvailableCreditMinor: number;
      availableCreditNotes: Array<{ id: string; creditNoteNumber: string; remainingMinor: number }>;
    };
    expect(invDetail.customerAvailableCreditMinor).toBe(5_000_000);
    expect(invDetail.availableCreditNotes).toHaveLength(1);
    expect(invDetail.availableCreditNotes[0]!.id).toBe(creditNote.id);

    // Apply partial credit to invoice -> editing credit note afterward is rejected with 400 CREDIT_IN_USE
    const applyRes = await app.request(`/api/v1/credit-notes/${creditNote.id}/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        invoiceId: invoice.id,
        amountMinor: 2_000_000,
      }),
    });
    expect(applyRes.status).toBe(201);

    const cnPatchBlocked = await app.request(`/api/v1/credit-notes/${creditNote.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ reason: 'Should fail' }),
    });
    expect(cnPatchBlocked.status).toBe(400);
    const cnPatchErr = (await cnPatchBlocked.json()) as { code?: string };
    expect(cnPatchErr.code).toBe('CREDIT_IN_USE');

    // 4. Recurring schedule full edit + placeholder expansion + generated invoice history
    const recRes = await app.request('/api/v1/billing/recurring', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        title: 'Initial Retainer',
        frequency: 'monthly',
        nextRunDate: '2026-12-01',
        currency: 'NGN',
        items: [{ name: 'Support Fee', quantity: 1, unitPriceMinor: 10_000_000 }],
      }),
    });
    expect(recRes.status).toBe(201);
    const { schedule } = (await recRes.json()) as { schedule: { id: string } };

    const recEditRes = await app.request(`/api/v1/billing/recurring/${schedule.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Managed Cloud {{month_name}} {{year}}',
        notes: 'Coverage for {{billing_period}} ({{quarter}})',
        dueDays: 10,
        items: [
          {
            name: 'Managed Cloud Retainer — {{month_name}} {{year}}',
            description: 'Billed for {{billing_period}}',
            quantity: 1,
            unitPriceMinor: 12_000_000,
          },
        ],
      }),
    });
    expect(recEditRes.status).toBe(200);
    const recEdited = (await recEditRes.json()) as {
      schedule: { title: string; dueDays: number };
    };
    expect(recEdited.schedule.title).toBe('Managed Cloud {{month_name}} {{year}}');
    expect(recEdited.schedule.dueDays).toBe(10);

    const runDue = () =>
      app.request('/api/v1/billing/recurring/run-due', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ asOfDate: '2026-12-05' }),
      });
    const concurrentRuns = await Promise.all([runDue(), runDue()]);
    expect(concurrentRuns.map(response => response.status)).toEqual([200, 200]);
    const runs = (await Promise.all(concurrentRuns.map(response => response.json()))) as Array<{
      generated: Array<{
        id: string;
        dueDate: string;
        notes?: string;
        items: Array<{ name: string; description?: string }>;
        totalMinor: number;
      }>;
    }>;
    const generated = runs.flatMap(run => run.generated);
    expect(generated).toHaveLength(1);
    expect(generated[0]!.dueDate).toBe('2026-12-11');
    expect(generated[0]!.notes).toBe('Coverage for December 2026 (Q4 2026)');
    expect(generated[0]!.items[0]!.name).toBe('Managed Cloud Retainer — December 2026');
    expect(generated[0]!.items[0]!.description).toBe('Billed for December 2026');
    expect(generated[0]!.totalMinor).toBe(12_000_000);

    const histRes = await app.request(`/api/v1/billing/recurring/${schedule.id}/invoices`, {
      headers: { cookie },
    });
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as {
      invoices: Array<{ id: string }>;
      totalBilledMinor: number;
      totalCollectedMinor: number;
    };
    expect(hist.invoices).toHaveLength(1);
    expect(hist.invoices[0]!.id).toBe(generated[0]!.id);
    expect(hist.totalBilledMinor).toBe(12_000_000);
    expect(hist.totalCollectedMinor).toBe(0);
  });
});
