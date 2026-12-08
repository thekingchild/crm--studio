import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('CRM Studio Phase 2 APIs (Customers, Vault, Leads, Web-to-Lead, Timesheets & Expenses)', () => {
  it('supports Customer 360, encrypted Vault, Lead conversion -> Customer + Project, Web-to-Lead, and Project Financials', async () => {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'phase-2-test-key-32bytes' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });

    const setup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Kora Digital',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Tunde Dev',
        adminEmail: 'tunde@kora.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setup.status).toBe(201);
    const cookie = cookieOf(setup);

    // 1. Create customer + primary contact + encrypted vault credential
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        companyName: 'Paybridge Africa Ltd',
        email: 'billing@paybridge.africa',
        whatsappPhone: '+2348012345678',
        currency: 'NGN',
        taxId: 'TIN-992817',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string; code: string } };
    expect(customer.code).toBe('PAYB');

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        firstName: 'Chidi',
        lastName: 'Okafor',
        email: 'chidi@paybridge.africa',
        whatsappPhone: '+2348012345678',
        isPrimary: true,
      }),
    });
    expect(contactRes.status).toBe(201);

    const vaultRes = await app.request(`/api/v1/customers/${customer.id}/vault`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        label: 'Production cPanel',
        serverAddress: 'cpanel.paybridge.africa',
        username: 'pb_admin',
        secret: 'SuperSecret!2026',
      }),
    });
    expect(vaultRes.status).toBe(201);
    const { item } = (await vaultRes.json()) as { item: { id: string } };

    const revealRes = await app.request(`/api/v1/vault/${item.id}/reveal`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(revealRes.status).toBe(200);
    expect(await revealRes.json()).toEqual({ secret: 'SuperSecret!2026' });

    // 2. Pipeline bootstrap + Web-to-Lead public submission + Lead conversion to Customer + Project
    const pipeRes = await app.request('/api/v1/leads/pipeline', { headers: { cookie } });
    expect(pipeRes.status).toBe(200);
    const pipe = (await pipeRes.json()) as {
      pipeline: { id: string };
      stages: Array<{ id: string; name: string }>;
    };
    expect(pipe.stages.length).toBeGreaterThanOrEqual(5);
    const firstStageId = pipe.stages[0]!.id;

    const formRes = await app.request('/api/v1/web-to-lead-forms', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Website Contact Form',
        pipelineId: pipe.pipeline.id,
        defaultStageId: firstStageId,
      }),
    });
    expect(formRes.status).toBe(201);
    const { form } = (await formRes.json()) as { form: { publicToken: string } };

    // Public unauthenticated submission
    const pubSubmit = await app.request(`/api/v1/public/forms/${form.publicToken}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Amaka Bello',
        company: 'Lagos Retail Hub',
        email: 'amaka@lagosretail.ng',
        phone: '+2348099988877',
        notes: 'Need full e-commerce + CRM integration.',
      }),
    });
    expect(pubSubmit.status).toBe(201);
    const { lead: webLead } = (await pubSubmit.json()) as { lead: { id: string } };

    // Set deal value and convert lead -> Customer + Project
    await app.request(`/api/v1/leads/${webLead.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ valueMinor: 150_000_000 }), // ₦1,500,000.00
    });

    const convRes = await app.request(`/api/v1/leads/${webLead.id}/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ createProject: true, projectName: 'Lagos Retail Portal', projectKey: 'LRP' }),
    });
    expect(convRes.status).toBe(201);
    const conv = (await convRes.json()) as { lead: { status: string }; customer: { id: string }; projectId: string };
    expect(conv.lead.status).toBe('won');
    expect(conv.projectId).toBeTruthy();

    // 3. Log billable time (live timer + manual) & billable/internal expenses -> verify Project Financials
    const timerStart = await app.request('/api/v1/time-entries/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        projectId: conv.projectId,
        description: 'Architecture discovery',
        isBillable: true,
        hourlyRateMinor: 6_000_000, // ₦60,000/hr
      }),
    });
    expect(timerStart.status).toBe(201);
    const { entry: running } = (await timerStart.json()) as { entry: { id: string } };

    const timerStop = await app.request(`/api/v1/time-entries/${running.id}/stop`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(timerStop.status).toBe(200);

    const manualTime = await app.request('/api/v1/time-entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        projectId: conv.projectId,
        description: 'UI Design Sprint',
        startedAt: '2026-12-08T09:00:00Z',
        endedAt: '2026-12-08T11:00:00Z',
        durationMinutes: 120,
        isBillable: true,
        hourlyRateMinor: 6_000_000,
        currency: 'NGN',
      }),
    });
    expect(manualTime.status).toBe(201);

    const billableExp = await app.request('/api/v1/expenses', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        projectId: conv.projectId,
        customerId: conv.customer.id,
        title: 'Domain & Cloud Hosting Setup',
        amountMinor: 12_000_000, // ₦120,000
        currency: 'NGN',
        expenseDate: '2026-12-08',
        isBillable: true,
      }),
    });
    expect(billableExp.status).toBe(201);

    const finRes = await app.request(`/api/v1/projects/${conv.projectId}/financials`, { headers: { cookie } });
    expect(finRes.status).toBe(200);
    const { summary } = (await finRes.json()) as {
      summary: {
        billableMinutes: number;
        unbilledTimeAmountMinor: number;
        unbilledExpensesMinor: number;
        estimatedRevenueMinor: number;
        unbilledTimeEntries: unknown[];
        unbilledExpenses: unknown[];
      };
    };
    expect(summary.billableMinutes).toBeGreaterThanOrEqual(121);
    expect(summary.unbilledTimeAmountMinor).toBeGreaterThanOrEqual(12_000_000);
    expect(summary.unbilledExpensesMinor).toBe(12_000_000);
    expect(summary.estimatedRevenueMinor).toBe(162_000_000); // 1.5M fixed + 120k billable expense
    expect(summary.unbilledTimeEntries.length).toBe(2);
    expect(summary.unbilledExpenses.length).toBe(1);

    // Customer 360 links the converted project & expense cleanly
    const c360Res = await app.request(`/api/v1/customers/${conv.customer.id}`, { headers: { cookie } });
    expect(c360Res.status).toBe(200);
    const c360 = (await c360Res.json()) as { projects: unknown[]; contacts: unknown[]; expenses: unknown[] };
    expect(c360.projects).toHaveLength(1);
    expect(c360.contacts).toHaveLength(1);
    expect(c360.expenses).toHaveLength(1);
  });
});
