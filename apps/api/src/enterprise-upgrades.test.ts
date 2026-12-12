import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

describe('Enterprise Upgrades: Expenses, Helpdesk SLA & Numbering, Branded Emails, Custom Fields, Custom Code, Automations & MCP', () => {
  async function bootstrapWorkspace() {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-enterprise-upgrades-key-32b' });
    const app = createApp({ env });
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Apex Digital Studio',
        defaultCurrency: 'NGN',
        timezone: 'UTC',
        adminName: 'Ada Admin',
        adminEmail: 'ada@apex.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookieHeader(setupRes);
    const headers = { 'content-type': 'application/json', cookie };

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        companyName: 'Zenith Bank PLC',
        email: 'ops@zenith.test',
        currency: 'NGN',
      }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string; companyName: string } };

    const contactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        firstName: 'Chidi',
        lastName: 'CTO',
        email: 'chidi@zenith.test',
        isPrimary: true,
      }),
    });
    expect(contactRes.status).toBe(201);
    const { contact } = (await contactRes.json()) as { contact: { id: string; email: string } };

    return { app, cookie, headers, customer, contact };
  }

  it('supports professional expenses with tax calculation, receipt upload, approval workflow, and 1-click convert to invoice with markup', async () => {
    const { app, cookie, headers, customer } = await bootstrapWorkspace();

    // Create tax-exclusive billable reimbursable expense: 100,000 + 7.5% VAT = 107,500 minor units
    const createRes = await app.request('/api/v1/expenses', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        vendor: 'Amazon Web Services',
        title: 'Production Cloud Infrastructure',
        amountMinor: 100_000,
        taxName: 'VAT',
        taxRateBps: 750,
        taxInclusive: false,
        currency: 'NGN',
        expenseDate: '2026-04-10',
        paymentMode: 'corporate_card',
        reference: 'AWS-2026-04',
        status: 'draft',
        isBillable: true,
        reimbursable: true,
        markupBps: 1000, // +10% markup
        recurringFrequency: 'monthly',
        customFields: { cost_center: 'INFRA-01' },
      }),
    });
    expect(createRes.status).toBe(201);
    const { expense } = (await createRes.json()) as {
      expense: {
        id: string;
        amountMinor: number;
        taxAmountMinor: number;
        status: string;
        vendor: string;
        markupBps: number;
      };
    };
    expect(expense.vendor).toBe('Amazon Web Services');
    expect(expense.taxAmountMinor).toBe(7500);
    expect(expense.amountMinor).toBe(107_500);
    expect(expense.status).toBe('draft');

    // Submit -> Approve -> Reimburse
    const submitRes = await app.request(`/api/v1/expenses/${expense.id}/status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ status: 'submitted' }),
    });
    expect(submitRes.status).toBe(200);
    expect(((await submitRes.json()) as { expense: { status: string } }).expense.status).toBe('submitted');

    const selfApproval = await app.request(`/api/v1/expenses/${expense.id}/status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ status: 'approved' }),
    });
    expect(selfApproval.status).toBe(403);

    const roles = await app.request('/api/v1/roles', { headers });
    const { roles: allRoles } = (await roles.json()) as { roles: Array<{ id: string; key: string }> };
    const email = 'reviewer@apex.test';
    const invitation = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, name: 'Expense reviewer', roleId: allRoles.find(role => role.key === 'admin')!.id }),
    });
    expect(invitation.status).toBe(201);
    const { temporaryPassword } = (await invitation.json()) as { temporaryPassword: string };
    const login = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: temporaryPassword }),
    });
    expect(login.status).toBe(200);
    const approveRes = await app.request(`/api/v1/expenses/${expense.id}/status`, {
      method: 'POST',
      headers: { ...headers, cookie: extractCookieHeader(login) },
      body: JSON.stringify({ status: 'approved' }),
    });
    expect(approveRes.status).toBe(200);
    const approvedExp = ((await approveRes.json()) as { expense: { status: string; approvedAt: string | null } }).expense;
    expect(approvedExp.status).toBe('approved');
    expect(approvedExp.approvedAt).toBeTruthy();

    // Upload receipt file and retrieve it
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'aws-receipt.pdf', { type: 'application/pdf' }));
    const uploadRes = await app.request(`/api/v1/expenses/${expense.id}/receipt`, {
      method: 'POST',
      headers: { cookie },
      body: fd,
    });
    expect(uploadRes.status).toBe(200);
    const dlRes = await app.request(`/api/v1/expenses/${expense.id}/receipt`, {
      headers: { cookie },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toContain('application/pdf');

    // Convert billable expense to draft invoice (+10% markup on 107,500 => 118,250)
    const convRes = await app.request(`/api/v1/expenses/${expense.id}/convert-to-invoice`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(convRes.status).toBe(201);
    const converted = (await convRes.json()) as {
      invoice: { id: string; totalMinor: number };
      expense: { billedInvoiceId: string | null };
    };
    expect(converted.invoice.totalMinor).toBe(118_250);
    expect(converted.expense.billedInvoiceId).toBe(converted.invoice.id);
  });

  it('allocates configurable ticket numbers, resolves contact/customer SLA contracts with period validity, and pauses SLA clock on hold', async () => {
    const { app, headers, customer, contact } = await bootstrapWorkspace();

    // 1. Configure custom ticket numbering format
    const numRes = await app.request('/api/v1/billing/numbering/ticket', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        mode: 'custom',
        prefix: 'SUP-',
        suffix: '',
        padding: 4,
        randomLength: 6,
        customPattern: '{PREFIX}{CLIENT_CODE}-{SEQ:4}',
        resetCycle: 'never',
        nextSequence: 42,
      }),
    });
    expect(numRes.status).toBe(200);

    // 2. Verify default SLA policies are auto-seeded
    const polRes = await app.request('/api/v1/tickets/sla-policies', { headers });
    expect(polRes.status).toBe(200);
    const { policies } = (await polRes.json()) as { policies: Array<{ id: string; code: string; name: string }> };
    expect(policies.length).toBeGreaterThanOrEqual(3);
    const enterprisePolicy = policies.find(p => p.code === 'ENT-247')!;
    const businessPolicy = policies.find(p => p.code === 'BIZ')!;

    // 3. Assign customer-wide Business Priority contract AND contact-specific Enterprise 24x7 contract
    const today = new Date().toISOString().slice(0, 10);
    const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

    const custConRes = await app.request('/api/v1/tickets/sla-contracts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        slaPolicyId: businessPolicy.id,
        customerId: customer.id,
        name: 'Zenith Standard Retainer SLA',
        contactIds: [],
        startsAt: today,
        endsAt: nextYear,
      }),
    });
    expect(custConRes.status).toBe(201);

    const vipConRes = await app.request('/api/v1/tickets/sla-contracts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        slaPolicyId: enterprisePolicy.id,
        customerId: customer.id,
        name: 'CTO Executive 24x7 SLA',
        contactIds: [contact.id],
        startsAt: today,
        endsAt: nextYear,
        includedTicketsPerMonth: 50,
      }),
    });
    expect(vipConRes.status).toBe(201);

    // 4. Create ticket for VIP contact -> inherits Enterprise 24x7 + custom ticket number SUP-ZENI-0042
    const vipTicketRes = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        contactId: contact.id,
        priority: 'urgent',
        subject: 'Core gateway latency spike',
        description: 'Investigate latency immediately.',
      }),
    });
    expect(vipTicketRes.status).toBe(201);
    const { ticket: vipTicket } = (await vipTicketRes.json()) as {
      ticket: {
        id: string;
        ticketNumber: string;
        slaTierName: string;
        slaCoverage: string;
        slaPausedAt: string | null;
        sla: { resolutionStatus: string; isPaused?: boolean };
      };
    };
    expect(vipTicket.ticketNumber).toBe('SUP-ZENI-0042');
    expect(vipTicket.slaTierName).toContain('Enterprise 24');
    expect(vipTicket.slaCoverage).toBe('contact_contract');

    // 5. Create customer-wide ticket (no contactId) -> inherits Business Priority
    const custTicketRes = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        priority: 'high',
        subject: 'Invoice portal question',
        description: 'Need billing access.',
      }),
    });
    expect(custTicketRes.status).toBe(201);
    const { ticket: custTicket } = (await custTicketRes.json()) as {
      ticket: { ticketNumber: string; slaTierName: string; slaCoverage: string };
    };
    expect(custTicket.ticketNumber).toBe('SUP-ZENI-0043');
    expect(custTicket.slaTierName).toContain('Business Priority');
    expect(custTicket.slaCoverage).toBe('customer_contract');

    // 6. Pause SLA clock on_hold and resume on in_progress
    const holdRes = await app.request(`/api/v1/tickets/${vipTicket.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'on_hold' }),
    });
    expect(holdRes.status).toBe(200);
    const held = ((await holdRes.json()) as { ticket: { slaPausedAt: string | null; sla: { resolutionStatus: string } } }).ticket;
    expect(held.slaPausedAt).toBeTruthy();
    expect(held.sla.resolutionStatus).toBe('paused');

    const resumeRes = await app.request(`/api/v1/tickets/${vipTicket.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'in_progress' }),
    });
    expect(resumeRes.status).toBe(200);
    const resumed = ((await resumeRes.json()) as { ticket: { slaPausedAt: string | null } }).ticket;
    expect(resumed.slaPausedAt).toBeNull();
  });

  it('renders branded styled HTML emails, supports custom CSS/JS scoping, custom fields across areas, automations, and new MCP tools', async () => {
    const { app, headers, customer } = await bootstrapWorkspace();

    // 1. Branded Email Template Preview & Reset
    const previewRes = await app.request('/api/v1/notifications/templates/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventType: 'invoice.sent', channel: 'email' }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { subject: string; bodyHtml: string };
    expect(preview.bodyHtml).toContain('<!DOCTYPE html>');
    expect(preview.bodyHtml).toContain('Apex Digital Studio');

    const resetRes = await app.request('/api/v1/notifications/templates/reset', {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventType: 'invoice.sent', channel: 'email' }),
    });
    expect(resetRes.status).toBe(200);

    // 2. Scoped Custom CSS & JS (JS stays hidden when scope JS toggle is off!)
    const saveCodeRes = await app.request('/api/v1/settings/custom-code', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        enabled: true,
        publicCss: '.pub-sheet { border-radius: 16px; }',
        publicJs: 'console.log("should stay blocked");',
        publicJsEnabled: false,
        workspaceCss: '.sidebar { opacity: 0.99; }',
        workspaceJs: 'window.__wsReady = true;',
        workspaceJsEnabled: true,
      }),
    });
    expect(saveCodeRes.status).toBe(200);

    const pubCodeRes = await app.request('/api/v1/public/custom-code?scope=public');
    expect(pubCodeRes.status).toBe(200);
    const pubCode = (await pubCodeRes.json()) as { enabled: boolean; css: string; js: string };
    expect(pubCode.enabled).toBe(true);
    expect(pubCode.css).toContain('border-radius: 16px');
    expect(pubCode.js).toBe(''); // JS toggle is false!

    const wsCodeRes = await app.request('/api/v1/public/custom-code?scope=workspace', { headers });
    expect(wsCodeRes.status).toBe(200);
    const wsCode = (await wsCodeRes.json()) as { js: string };
    expect(wsCode.js).toContain('window.__wsReady = true');

    // 3. Custom Fields across new entity types (ticket, expense) and rich field types
    const cfRes = await app.request('/api/v1/custom-fields', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        entityType: 'ticket',
        key: 'environment',
        label: 'Affected Environment',
        fieldType: 'select',
        options: ['Production', 'Staging', 'Sandbox'],
        isRequired: true,
        showInTable: true,
        showInPortal: true,
      }),
    });
    expect(cfRes.status).toBe(201);
    const { field } = (await cfRes.json()) as { field: { id: string; entityType: string; showInPortal: boolean } };
    expect(field.entityType).toBe('ticket');
    expect(field.showInPortal).toBe(true);

    const cfPatchRes = await app.request(`/api/v1/custom-fields/${field.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ helpText: 'Select deployment environment' }),
    });
    expect(cfPatchRes.status).toBe(200);

    // 4. Workflow Automation Rule + Automatic Trigger + Manual Test Run
    const ruleRes = await app.request('/api/v1/automations', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Escalate Urgent Support Tickets',
        trigger: 'ticket.created',
        conditions: [{ field: 'priority', operator: 'equals', value: 'urgent' }],
        actions: [
          {
            type: 'notify_staff',
            config: {
              roleKeys: ['owner', 'admin'],
              title: 'Urgent {{ticketNumber}}',
              body: '{{customerName}} reported {{subject}}',
            },
          },
        ],
      }),
    });
    expect(ruleRes.status).toBe(201);
    const { rule } = (await ruleRes.json()) as { rule: { id: string } };

    // Fire trigger via real urgent ticket creation
    const urgentTicketRes = await app.request('/api/v1/tickets', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customerId: customer.id,
        priority: 'urgent',
        subject: 'Payment outage',
        description: 'Checkout down',
      }),
    });
    expect(urgentTicketRes.status).toBe(201);

    // Also run manual test
    const testRunRes = await app.request(`/api/v1/automations/${rule.id}/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(testRunRes.status).toBe(200);
    const testRun = (await testRunRes.json()) as { run: { status: string; actionsExecuted: number } };
    expect(testRun.run.status).toBe('succeeded');
    expect(testRun.run.actionsExecuted).toBe(1);

    const runsRes = await app.request('/api/v1/automations/runs', { headers });
    expect(runsRes.status).toBe(200);
    const { runs } = (await runsRes.json()) as { runs: Array<{ ruleId: string; status: string }> };
    expect(runs.filter(r => r.ruleId === rule.id && r.status === 'succeeded').length).toBeGreaterThanOrEqual(2);

    // 5. Verify new MCP tools via /mcp with scoped API key
    const keyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Ops Agent Key',
        scopes: ['expenses:read', 'expenses:write', 'tickets:read', 'tickets:write', 'customers:read', 'workspace:manage'],
      }),
    });
    expect(keyRes.status).toBe(201);
    const { plainTextKey } = (await keyRes.json()) as { plainTextKey: string };

    const mcpListRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${plainTextKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    expect(mcpListRes.status).toBe(200);
    const mcpList = (await mcpListRes.json()) as { result: { tools: Array<{ name: string }> } };
    const toolNames = mcpList.result.tools.map(t => t.name);
    expect(toolNames).toContain('list_expenses');
    expect(toolNames).toContain('create_expense');
    expect(toolNames).toContain('list_tickets');
    expect(toolNames).toContain('create_ticket');
    expect(toolNames).toContain('list_sla_policies');
    expect(toolNames).toContain('list_sla_contracts');
    expect(toolNames).toContain('list_custom_fields');
    expect(toolNames).toContain('list_automations');

    // Call list_sla_policies over MCP
    const mcpCallRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${plainTextKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_sla_policies', arguments: {} },
      }),
    });
    expect(mcpCallRes.status).toBe(200);
    const mcpCall = (await mcpCallRes.json()) as { result: { content: Array<{ text: string }> } };
    const parsedPolicies = JSON.parse(mcpCall.result.content[0]!.text) as { count: number };
    expect(parsedPolicies.count).toBeGreaterThanOrEqual(3);
  });
});
