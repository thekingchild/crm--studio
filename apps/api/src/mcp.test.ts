import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from 'vitest';
import type { AuditLogDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

describe('Phase 7.3 — Native MCP Server (/mcp Streamable HTTP, Tools, Resources, RBAC & Audit Logs)', () => {
  it('connects an official MCP SDK client, queries overdue invoices, creates a draft estimate, fetches its public URL, enforces scopes, and logs mcp_agent audits', async () => {
    const app = createApp({
      env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.studio.test' }),
    });

    // 1. Setup workspace + seed a customer & overdue invoice
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'MCP Studio',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Ada Owner',
        adminEmail: 'ada@mcp.test',
        password: 'Password123!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Atlas Holdings', email: 'finance@atlas.test', currency: 'NGN' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    // Create an overdue sent invoice (due date in the past)
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customer.id,
        currency: 'NGN',
        issueDate: '2026-01-01',
        dueDate: '2026-01-15',
        status: 'sent',
        items: [{ name: 'Q1 Advisory Retainer', quantity: 1, unitPriceMinor: 500_000 }],
      }),
    });
    expect(invRes.status).toBe(201);

    // 2. Reject unauthenticated /mcp requests
    const unauthRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauthRes.status).toBe(401);

    // 3. Create a full MCP API key and a restricted read-only key
    const fullKeyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Claude Billing Copilot',
        scopes: [
          'customers:read',
          'invoices:read',
          'estimates:read',
          'estimates:write',
          'credit_notes:write',
          'reports:read',
          'accounting:read',
          'accounting:draft',
          'accounting:post',
        ],
      }),
    });
    const { plainTextKey: mcpKey } = (await fullKeyRes.json()) as { plainTextKey: string };

    const roKeyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Read Only Observer',
        scopes: ['customers:read', 'invoices:read', 'accounting:read'],
      }),
    });
    const { plainTextKey: roKey } = (await roKeyRes.json()) as { plainTextKey: string };

    // Bridge fetch directly into Hono app.fetch (zero network sockets needed)
    const appFetch: typeof fetch = (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.fetch(req));
    };

    // 4. Connect MCP Client with full scoped key
    const client = new Client({ name: 'test-mcp-client', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL('https://crm.studio.test/mcp'), {
      fetch: appFetch,
      requestInit: {
        headers: {
          Authorization: `Bearer ${mcpKey}`,
        },
      },
    });
    await client.connect(transport);

    // List tools & resources
    const toolsList = await client.listTools();
    const toolNames = toolsList.tools.map(t => t.name);
    expect(toolNames).toContain('search_customers');
    expect(toolNames).toContain('list_invoices');
    expect(toolNames).toContain('create_estimate');
    expect(toolNames).toContain('get_public_url');
    expect(toolNames).toContain('get_aging_report');

    const resourcesList = await client.listResources();
    expect(resourcesList.resources.map(r => r.uri)).toContain('crm://invoices/overdue');

    // Query overdue invoices via tool AND crm:// resource
    const overdueToolRes = await client.callTool({
      name: 'list_invoices',
      arguments: { overdueOnly: true },
    });
    const overdueData = JSON.parse((overdueToolRes.content as Array<{ text: string }>)[0]!.text) as {
      count: number;
      invoices: Array<{ customerName: string; publicUrl: string }>;
    };
    expect(overdueData.count).toBe(1);
    expect(overdueData.invoices[0]!.customerName).toBe('Atlas Holdings');

    const overdueRes = await client.readResource({ uri: 'crm://invoices/overdue' });
    const overdueResourceJson = JSON.parse((overdueRes.contents[0] as { text: string }).text) as { count: number };
    expect(overdueResourceJson.count).toBe(1);

    const ownerRoles = (await (await app.request('/api/v1/roles', { headers: { cookie } })).json()) as { roles: { id: string; key: string }[] };
    const adminRole = ownerRoles.roles.find(r => r.key === 'admin')!;
    const reviewEmail = 'mcp-review@example.test';
    const { temporaryPassword, member } = (await (
      await app.request('/api/v1/members/invite', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'MCP reviewer', roleId: adminRole.id, email: reviewEmail }),
      })
    ).json()) as { temporaryPassword: string; member: { id: string } };
    const login = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: reviewEmail, password: temporaryPassword }),
    });
    const reviewerCookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const approvalPath = '/api/v1/finance-approvals';
    const policyResult = await app.request(approvalPath + '/policies/credit', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 0, bands: [{ currency: 'NGN', fromMinor: 0, reviewHours: 24, steps: [{ kind: 'user', id: member.id }] }] }),
    });
    expect(policyResult.status).toBe(200);
    const issueCredit = () =>
      client.callTool({
        name: 'create_credit_note',
        arguments: { customerId: customer.id, currency: 'NGN', items: [{ name: 'Credit', quantity: 1, unitPriceMinor: 3500 }] },
      });
    expect((await issueCredit()).isError).toBe(true);
    const { requests } = (await (await app.request(approvalPath, { headers: { cookie: reviewerCookie } })).json()) as {
      requests: { id: string; approval: { token: string } }[];
    };
    expect(requests).toHaveLength(1);
    const detail = await app.request(approvalPath + '/' + requests[0]!.id + '/details', { headers: { cookie: reviewerCookie } });
    expect(await detail.json()).toMatchObject({ details: { pricing: { lines: [{ name: 'Credit', netMinor: 3500 }] } } });
    const approval = await app.request(approvalPath + '/' + requests[0]!.id + '/decision', {
      method: 'POST',
      headers: { cookie: reviewerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', token: requests[0]!.approval.token }),
    });
    expect(approval.status).toBe(200);
    expect((await issueCredit()).isError).not.toBe(true);
    // Create a draft estimate via MCP tool
    const estToolRes = await client.callTool({
      name: 'create_estimate',
      arguments: {
        customerId: customer.id,
        currency: 'NGN',
        status: 'draft',
        items: [{ name: 'AI Workflow Integration', quantity: 1, unitPriceMinor: 750_000 }],
      },
    });
    const estPayload = JSON.parse((estToolRes.content as Array<{ text: string }>)[0]!.text) as {
      estimate: { id: string; estimateNumber: string; status: string };
      publicUrl: string;
    };
    expect(estPayload.estimate.status).toBe('draft');
    expect(estPayload.publicUrl).toContain('https://crm.studio.test/p/estimate/');

    // Fetch public URL via get_public_url tool
    const urlToolRes = await client.callTool({
      name: 'get_public_url',
      arguments: {
        documentType: 'estimate',
        documentId: estPayload.estimate.id,
      },
    });
    const urlPayload = JSON.parse((urlToolRes.content as Array<{ text: string }>)[0]!.text) as {
      publicUrl: string;
      pdfUrl: string;
    };
    expect(urlPayload.publicUrl).toBe(estPayload.publicUrl);
    expect(urlPayload.pdfUrl).toContain('/api/v1/public/estimate/');

    const postingDate = '2026-12-11';
    const chartResult = await client.callTool({ name: 'list_accounts', arguments: { asOf: postingDate } });
    const { accounts } = JSON.parse((chartResult.content as Array<{ text: string }>)[0]!.text) as {
      accounts: Array<{ id: string; number: string }>;
    };
    const bank = accounts.find(account => account.number === '1201')!;
    const equity = accounts.find(account => account.number === '3100')!;
    const draftArguments = {
      postingDate,
      requestId: randomUUID(),
      lines: [
        { accountId: bank.id, debitMinor: 12500 },
        { accountId: equity.id, creditMinor: 12500 },
      ],
    };
    const draft = await client.callTool({ name: 'draft_journal_entry', arguments: draftArguments });
    const journal = JSON.parse((draft.content as Array<{ text: string }>)[0]!.text) as { id: string; status: string };
    expect(journal.status).toBe('draft');
    const retry = await client.callTool({ name: 'draft_journal_entry', arguments: draftArguments });
    expect(JSON.parse((retry.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ id: journal.id });
    const posted = await client.callTool({ name: 'post_journal_entry', arguments: { id: journal.id, confirm: true } });
    expect(JSON.parse((posted.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ id: journal.id, status: 'posted' });

    await client.close();

    // 5. Verify RBAC denial when read-only API key tries to create_estimate
    const roClient = new Client({ name: 'ro-mcp-client', version: '1.0.0' }, { capabilities: {} });
    const roTransport = new StreamableHTTPClientTransport(new URL('https://crm.studio.test/mcp'), {
      fetch: appFetch,
      requestInit: { headers: { Authorization: `Bearer ${roKey}` } },
    });
    await roClient.connect(roTransport);
    const deniedRes = await roClient.callTool({
      name: 'create_estimate',
      arguments: {
        customerId: customer.id,
        items: [{ name: 'Unauthorized Item', quantity: 1, unitPriceMinor: 1000 }],
      },
    });
    expect(deniedRes.isError).toBe(true);
    expect((deniedRes.content as Array<{ text: string }>)[0]!.text).toContain('Permission denied');
    const ledger = await roClient.callTool({ name: 'get_general_ledger', arguments: { from: postingDate, to: postingDate, accountId: bank.id } });
    expect(JSON.parse((ledger.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      openingMinor: 0,
      debitMinor: 12500,
      closingMinor: 12500,
      rows: [{ journalId: journal.id }],
    });
    const deniedPosting = await roClient.callTool({ name: 'post_journal_entry', arguments: { id: journal.id, confirm: true } });
    expect(deniedPosting.isError).toBe(true);
    expect((deniedPosting.content as Array<{ text: string }>)[0]!.text).toContain('accounting:post');
    await roClient.close();

    // 6. Verify audit logs recorded actorType = 'mcp_agent'
    const auditRes = await app.request('/api/v1/audit-logs?actorType=mcp_agent', {
      headers: { cookie },
    });
    expect(auditRes.status).toBe(200);
    const { logs } = (await auditRes.json()) as { logs: AuditLogDto[] };
    expect(logs.length).toBeGreaterThanOrEqual(4);
    expect(logs.every(l => l.actorType === 'mcp_agent')).toBe(true);
    const verbs = logs.map(l => l.verb);
    expect(verbs).toContain('mcp:list_invoices');
    expect(verbs).toContain('mcp:create_estimate');
    expect(verbs).toContain('mcp:get_public_url');
    expect(verbs).toContain('mcp:post_journal_entry');
  });
});
