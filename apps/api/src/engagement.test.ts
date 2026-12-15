import { contractIntegrity } from './services/engagement-store.js';
import type { ContractDto } from '@crm-studio/shared';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('CRM Studio Phase 5 APIs (Visual Proposals, Contracts & E-Signatures, Authenticated Client Portal)', () => {
  it('executes full Phase 5.1, 5.2, and 5.3 workflows end-to-end with strict portal isolation & permissions', async () => {
    const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-studio-p5-test-'));
    const renderedHtmlDocs: string[] = [];
    const capturedEmails: EmailSendRequest[] = [];

    const env = loadEnv({
      NODE_ENV: 'test',
      APP_URL: 'http://localhost:5173',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: tmpStorage,
      ENCRYPTION_KEY: 'phase5_test_encryption_key_32_bytes_ok',
    });

    const app = createApp({
      env,
      authStore: new MemoryAuthStore(),
      emailTransports: new EmailTransportRegistry({
        resend: {
          provider: 'resend',
          async send(_config, request) {
            capturedEmails.push(request);
            return { provider: 'resend', messageId: `fixture-email-${capturedEmails.length}` };
          },
        },
      }),
      pdfRenderer: async ({ html }) => {
        renderedHtmlDocs.push(html);
        return new Uint8Array(Buffer.from('%PDF-1.4\n%Phase5MockPDF\n%%EOF'));
      },
    });

    // 0. Setup workspace & admin session
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Kora Digital Agency',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Tunde Adeyemi',
        adminEmail: 'tunde@kora.agency',
        password: 'Password123!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const staffCookie = cookieOf(setupRes);
    const configureEmail = await app.request('/api/v1/notifications/email-config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        provider: 'resend',
        enabled: true,
        fromName: 'Fixture Studio',
        fromEmail: 'sender@fixture.test',
        apiKey: 'fixture-not-a-real-key',
      }),
    });
    expect(configureEmail.status).toBe(200);

    // Create Customer A & Customer B (to verify strict portal tenant isolation)
    const custARes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        companyName: 'Paybridge Africa Ltd',
        code: 'PAYB',
        email: 'finance@paybridge.africa',
        currency: 'NGN',
      }),
    });
    expect(custARes.status).toBe(201);
    const custA = ((await custARes.json()) as { customer: { id: string } }).customer;

    const custBRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        companyName: 'Rival Corp Ltd',
        code: 'RIVL',
        email: 'ops@rival.example',
        currency: 'NGN',
      }),
    });
    expect(custBRes.status).toBe(201);
    const custB = ((await custBRes.json()) as { customer: { id: string } }).customer;

    // Create a contact for Customer A
    const contactARes = await app.request(`/api/v1/customers/${custA.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        firstName: 'Adaeze',
        lastName: 'Okafor',
        email: 'adaeze@paybridge.africa',
        title: 'CTO',
        isPrimary: true,
      }),
    });
    expect(contactARes.status).toBe(201);
    const contactA = ((await contactARes.json()) as { contact: { id: string } }).contact;

    // =========================================================================
    // 5.1 BLOCK-BASED PROPOSAL DESIGNER, TEMPLATES, PUBLIC E-SIGN & CONVERSION
    // =========================================================================

    const tplListRes = await app.request('/api/v1/proposal-templates', { headers: { cookie: staffCookie } });
    expect(tplListRes.status).toBe(200);
    const tplList = (await tplListRes.json()) as { templates: Array<{ id: string; blocks: unknown[] }> };
    expect(tplList.templates.length).toBeGreaterThanOrEqual(1);

    const createPropRes = await app.request('/api/v1/proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        customerId: custA.id,
        templateId: tplList.templates[0]!.id,
        title: 'Core Banking Portal Redesign',
        currency: 'NGN',
        status: 'draft',
        blocks: [
          {
            id: 'b_cov',
            type: 'cover',
            title: '{{document.title}}',
            subtitle: 'Prepared exclusively for {{customer.company_name}}',
            preparedFor: '{{customer.company_name}}',
            preparedBy: '{{workspace.name}}',
            badgeText: 'PROPOSAL',
          },
          {
            id: 'b_txt',
            type: 'rich_text',
            heading: 'Executive Summary',
            html: '<p>Hello {{contact.name}}, we are excited to partner with {{customer.company_name}}.</p>',
          },
          {
            id: 'b_price',
            type: 'pricing_table',
            heading: 'Investment',
            allowQuantityEdit: true,
            items: [
              {
                id: 'i_core',
                name: 'Platform Build',
                description: 'Design & engineering',
                quantity: 1,
                unit: 'project',
                unitPriceMinor: 100_000_000,
                isOptional: false,
                isSelected: true,
                allowQuantityChange: false,
              },
              {
                id: 'i_opt',
                name: 'Monthly Care Plan',
                description: 'SLA support',
                quantity: 1,
                minQuantity: 1,
                maxQuantity: 12,
                unit: 'month',
                unitPriceMinor: 25_000_000,
                isOptional: true,
                isSelected: false,
                allowQuantityChange: true,
              },
            ],
          },
          {
            id: 'b_ms',
            type: 'milestones',
            heading: 'Milestones',
            items: [
              { id: 'm1', title: 'Discovery Workshop', durationLabel: 'Week 1', deliverable: 'Architecture Spec' },
              { id: 'm2', title: 'Production Launch', durationLabel: 'Week 4', deliverable: 'Live App' },
            ],
          },
          { id: 'b_terms', type: 'terms', heading: 'Terms', html: '<p>50% deposit upon acceptance.</p>' },
          { id: 'b_sig', type: 'signature', heading: 'Sign', prompt: 'Accept scope' },
        ],
      }),
    });
    expect(createPropRes.status).toBe(201);
    const prop = ((await createPropRes.json()) as { proposal: { id: string; proposalNumber: string; publicToken: string; totalMinor: number } }).proposal;
    expect(prop.proposalNumber).toContain('PROP-');
    expect(prop.totalMinor).toBe(100_000_000); // Optional item initially unchecked
    const proposalSend = await app.request(`/api/v1/proposals/${prop.id}/send`, { method: 'POST', headers: { cookie: staffCookie } });
    expect(proposalSend.status).toBe(200);
    expect(await proposalSend.json()).toMatchObject({
      proposal: { status: 'sent' },
      deliveries: [{ channel: 'email', status: 'sent', providerMessageId: 'fixture-email-1' }],
    });

    // Public view resolves merge fields & tracks view count
    const pubPropRes = await app.request(`/api/v1/public/proposal/${prop.publicToken}`);
    expect(pubPropRes.status).toBe(200);
    const pubProp = (await pubPropRes.json()) as {
      proposal: { status: string; viewCount: number; pdfVersion: number };
      resolvedBlocks: Array<{ type: string; html?: string }>;
    };
    expect(pubProp.proposal.status).toBe('viewed');
    expect(pubProp.proposal.viewCount).toBe(1);
    const richBlock = pubProp.resolvedBlocks.find(b => b.type === 'rich_text');
    expect(richBlock?.html).toContain('Adaeze Okafor');
    expect(richBlock?.html).toContain('Paybridge Africa Ltd');

    // Client accepts proposal, enables optional Care Plan with quantity = 2 => 100M + 50M = 150M
    const acceptPropRes = await app.request(`/api/v1/public/proposal/${prop.publicToken}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '102.89.44.10' },
      body: JSON.stringify({
        documentVersion: pubProp.proposal.pdfVersion,
        signerName: 'Adaeze Okafor',
        signerEmail: 'adaeze@paybridge.africa',
        signerTitle: 'CTO',
        signatureType: 'typed',
        signatureData: 'Adaeze Okafor',
        selectedPricingSelections: [{ blockId: 'b_price', itemId: 'i_opt', isSelected: true, quantity: 2 }],
      }),
    });
    expect(acceptPropRes.status).toBe(200);
    const acceptedProp = ((await acceptPropRes.json()) as { proposal: { status: string; totalMinor: number; acceptedIp: string; documentHash: string } })
      .proposal;
    expect(acceptedProp.status).toBe('accepted');
    expect(acceptedProp.totalMinor).toBe(150_000_000);
    expect(acceptedProp.acceptedIp).toBe('102.89.44.10');
    expect(acceptedProp.documentHash).toHaveLength(64);

    // Public Proposal PDF download works & caches cleanly
    const propPdf1 = await app.request(`/api/v1/public/proposal/${prop.publicToken}/pdf`);
    expect(propPdf1.status).toBe(200);
    expect(propPdf1.headers.get('content-type')).toBe('application/pdf');
    expect(propPdf1.headers.get('x-pdf-cache')).toBe('miss');
    const propPdf2 = await app.request(`/api/v1/public/proposal/${prop.publicToken}/pdf`);
    expect(propPdf2.headers.get('x-pdf-cache')).toBe('hit');

    // 1-Click Conversion: Estimate + Invoice + Contract + Project (with milestones)
    const convertRes = await app.request(`/api/v1/proposals/${prop.id}/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        createEstimate: true,
        createInvoice: true,
        createContract: true,
        createProject: true,
        projectName: 'Paybridge Portal Build',
        projectKey: 'PBP',
      }),
    });
    expect(convertRes.status).toBe(201);
    const converted = (await convertRes.json()) as {
      proposal: { status: string; convertedInvoiceId: string; convertedContractId: string; convertedProjectId: string };
      estimate: { id: string; totalMinor: number } | null;
      invoice: { id: string; totalMinor: number; publicToken: string } | null;
      contract: { id: string; publicToken: string; contractNumber: string } | null;
      projectId: string | null;
    };
    expect(converted.proposal.status).toBe('converted');
    expect(converted.estimate?.totalMinor).toBe(150_000_000);
    expect(converted.invoice?.totalMinor).toBe(150_000_000);
    expect(converted.contract?.contractNumber).toContain('CTR-');
    expect(converted.projectId).toBeTruthy();

    // =========================================================================
    // 5.2 CONTRACTS, LEGAL E-SIGNATURES, AUDIT CERTIFICATES & RENEWAL ALERTS
    // =========================================================================

    const createCtrRes = await app.request('/api/v1/contracts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        customerId: custA.id,
        projectId: converted.projectId,
        title: 'Annual Retainer MSA',
        contractType: 'Master Services Agreement',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        autoRenew: true,
        renewalNoticeDays: 30,
        valueMinor: 240_000_000,
        currency: 'NGN',
        bodyHtml: '<p>Services by {{workspace.name}} for {{customer.company_name}} valued at {{contract.value}}.</p>',
        notes: 'Internal negotiation notes',
        terms: '30-day written renewal notice.',
        status: 'draft',
      }),
    });
    expect(createCtrRes.status).toBe(201);
    const ctr = ((await createCtrRes.json()) as { contract: { id: string; publicToken: string; resolvedBodyHtml: string; documentHash: string } }).contract;
    expect(ctr.resolvedBodyHtml).toContain('Kora Digital Agency');
    expect(ctr.resolvedBodyHtml).toContain('Paybridge Africa Ltd');
    expect(ctr.documentHash).toHaveLength(64);
    const contractSend = await app.request(`/api/v1/contracts/${ctr.id}/send`, { method: 'POST', headers: { cookie: staffCookie } });
    expect(contractSend.status).toBe(200);
    const sentContract = (await contractSend.json()) as { contract: { pdfVersion: number } };
    expect(sentContract).toMatchObject({
      contract: { status: 'sent' },
      deliveries: [{ channel: 'email', status: 'sent', providerMessageId: 'fixture-email-2' }],
    });
    expect(capturedEmails).toHaveLength(2);

    // Public signing with drawn signature
    const publicPath = '/api/v1/public/contract/' + ctr.publicToken;
    const unsigned = await (await app.request(publicPath + '?track=0')).json();
    expect(unsigned).toMatchObject({ integrity: 'unsigned', certificatePdfUrl: null, contract: { notes: '' } });
    expect((await app.request(publicPath + '/certificate-pdf')).status).toBe(409);
    const signRes = await app.request(`/api/v1/public/contract/${ctr.publicToken}/sign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '41.58.12.99', 'user-agent': 'CRMStudioTestBrowser/1.0' },
      body: JSON.stringify({
        documentVersion: sentContract.contract.pdfVersion,
        signerName: 'Adaeze Okafor',
        signerEmail: 'adaeze@paybridge.africa',
        signerTitle: 'CTO',
        signatureType: 'drawn',
        signatureData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        agreedToTerms: true,
      }),
    });
    expect(signRes.status).toBe(200);
    const signedCtr = ((await signRes.json()) as { contract: { status: string; certificateHash: string; signedIp: string } }).contract;
    const verified = (await (await app.request(publicPath + '?track=0')).json()) as { contract: ContractDto };
    expect(verified).toMatchObject({ integrity: 'verified', contract: { notes: '', signedUserAgent: null } });
    expect(contractIntegrity({ ...verified.contract, resolvedBodyHtml: '<p>Changed terms</p>' })).toBe('mismatch');
    expect(contractIntegrity({ ...verified.contract, signedByName: 'Another signer' })).toBe('mismatch');
    expect(signedCtr.status).toBe('signed');
    expect(signedCtr.certificateHash).toHaveLength(64);
    expect(signedCtr.signedIp).toBe('41.58.12.99');

    // Editing a signed contract is blocked (409 immutability)
    const editSignedRes = await app.request(`/api/v1/contracts/${ctr.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ title: 'Tampered Title' }),
    });
    expect(editSignedRes.status).toBe(409);

    // Provider countersigns -> active
    const csRes = await app.request(`/api/v1/contracts/${ctr.id}/countersign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ signerName: 'Tunde Adeyemi', signerTitle: 'Managing Partner', signatureType: 'typed', signatureData: 'Tunde Adeyemi' }),
    });
    expect(csRes.status).toBe(200);
    expect(((await csRes.json()) as { contract: { status: string } }).contract.status).toBe('active');

    // Download Contract PDF + Audit Certificate PDF
    const ctrPdfRes = await app.request(`/api/v1/public/contract/${ctr.publicToken}/pdf`);
    expect(ctrPdfRes.status).toBe(200);
    expect(ctrPdfRes.headers.get('content-type')).toBe('application/pdf');

    const certPdfRes = await app.request(`/api/v1/public/contract/${ctr.publicToken}/certificate-pdf`);
    expect(certPdfRes.status).toBe(200);
    expect(certPdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(renderedHtmlDocs.some(h => h.includes('Certificate of Electronic Execution') && h.includes('41.58.12.99'))).toBe(true);

    // Renewal alert check within 30 days of 2026-12-31
    const renewRes = await app.request('/api/v1/contracts/check-renewals', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ asOfDate: '2026-12-10' }),
    });
    expect(renewRes.status).toBe(200);
    const renewData = (await renewRes.json()) as { expiring: Array<{ id: string; status: string }>; alerts: Array<{ contractId: string }> };
    expect(renewData.expiring.some(x => x.id === ctr.id && x.status === 'expiring_soon')).toBe(true);
    expect(renewData.alerts.some(a => a.contractId === ctr.id)).toBe(true);

    // =========================================================================
    // 5.3 AUTHENTICATED CLIENT PORTAL (/portal), PERMISSIONS & TENANT ISOLATION
    // =========================================================================

    // Create an invoice belonging to Rival Corp (Customer B) to verify Customer A NEVER sees it
    const rivalInvRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        customerId: custB.id,
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Secret Rival Work', quantity: 1, unitPriceMinor: 99_000_000 }],
      }),
    });
    expect(rivalInvRes.status).toBe(201);

    // Enable portal access for Adaeze (Customer A) with password + custom permissions
    const portalCfgRes = await app.request(`/api/v1/contacts/${contactA.id}/portal`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        portalEnabled: true,
        password: 'ClientPass123!',
        permissions: {
          projects: true,
          proposals: true,
          estimates: true,
          invoices: true,
          credit_notes: true,
          contracts: true,
          tickets: true,
        },
      }),
    });
    expect(portalCfgRes.status).toBe(200);

    // Test Portal Password Login
    const portalLoginRes = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'adaeze@paybridge.africa', password: 'ClientPass123!' }),
    });
    expect(portalLoginRes.status).toBe(200);
    const portalCookie = cookieOf(portalLoginRes);
    expect(portalCookie).toContain('crm_studio_portal_session=');

    // Test Magic Link Flow & Single-Use Guarantee
    const magicReqRes = await app.request('/api/v1/portal/auth/magic-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'adaeze@paybridge.africa' }),
    });
    expect(magicReqRes.status).toBe(200);
    const magicReqData = (await magicReqRes.json()) as { devMagicToken?: string };
    expect(magicReqData.devMagicToken).toBeTruthy();

    const magicVerify1 = await app.request('/api/v1/portal/auth/magic-link/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: magicReqData.devMagicToken }),
    });
    expect(magicVerify1.status).toBe(200);

    // Replay of used magic link must fail (401)
    const magicReplay = await app.request('/api/v1/portal/auth/magic-link/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: magicReqData.devMagicToken }),
    });
    expect(magicReplay.status).toBe(401);

    // Portal Dashboard & Invoices Isolation check
    const dashRes = await app.request('/api/v1/portal/dashboard', { headers: { cookie: portalCookie } });
    expect(dashRes.status).toBe(200);
    const dash = (await dashRes.json()) as { summary: { activeProjects: number; unpaidInvoicesCount: number; activeContracts: number } };
    expect(dash.summary.activeProjects).toBe(1);
    expect(dash.summary.unpaidInvoicesCount).toBe(1);

    const portalInvRes = await app.request('/api/v1/portal/invoices', { headers: { cookie: portalCookie } });
    expect(portalInvRes.status).toBe(200);
    const portalInvs = (await portalInvRes.json()) as { invoices: Array<{ customerId: string }> };
    expect(portalInvs.invoices).toHaveLength(1);
    expect(portalInvs.invoices.every(i => i.customerId === custA.id)).toBe(true); // Rival Corp isolated!

    // Project Visibility Rules: create a task, verify visible -> hide tasks -> verify hidden
    await app.request('/api/v1/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ projectId: converted.projectId, title: 'Design Login Screen', status: 'progress' }),
    });

    const portalProj1 = await app.request('/api/v1/portal/projects', { headers: { cookie: portalCookie } });
    const projList1 = (await portalProj1.json()) as { projects: Array<{ id: string; tasks: unknown[]; milestones: unknown[] }> };
    expect(projList1.projects[0]?.tasks).toHaveLength(1);
    expect(projList1.projects[0]?.milestones).toHaveLength(2);

    // Staff posts discussion & Client replies
    const discRes = await app.request(`/api/v1/portal/projects/${converted.projectId}/discussions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({ body: 'Looking forward to the Discovery Workshop!' }),
    });
    expect(discRes.status).toBe(201);

    // Staff hides tasks and disables client comments on this project
    await app.request(`/api/v1/projects/${converted.projectId}/portal-visibility`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ showTasks: false, allowClientComments: false }),
    });

    const portalProj2 = await app.request(`/api/v1/portal/projects/${converted.projectId}`, { headers: { cookie: portalCookie } });
    const projDetail2 = (await portalProj2.json()) as { project: { tasks: unknown[]; discussions: unknown[] } };
    expect(projDetail2.project.tasks).toHaveLength(0);
    expect(projDetail2.project.discussions).toHaveLength(1);

    const blockedDisc = await app.request(`/api/v1/portal/projects/${converted.projectId}/discussions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({ body: 'Should be blocked' }),
    });
    expect(blockedDisc.status).toBe(403);

    // Support Tickets in Portal + Staff Reply
    const createTicketRes = await app.request('/api/v1/portal/tickets', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({
        subject: 'Domain SSL Question',
        department: 'Technical Delivery',
        priority: 'high',
        description: 'Can we use our existing wildcard SSL cert?',
        descriptionHtml: '<p>Can we use our existing <strong>wildcard SSL</strong> cert?</p><script>removed</script>',
      }),
    });
    expect(createTicketRes.status).toBe(201);
    const ticket = ((await createTicketRes.json()) as { ticket: { id: string; ticketNumber: string } }).ticket;

    const staffReplyRes = await app.request(`/api/v1/tickets/${ticket.id}/replies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ body: 'Yes! Upload it in your secure Customer Vault.' }),
    });
    expect(staffReplyRes.status).toBe(201);

    const portalTicketsRes = await app.request('/api/v1/portal/tickets', { headers: { cookie: portalCookie } });
    const portalTickets = (await portalTicketsRes.json()) as { tickets: Array<{ status: string; replies: unknown[] }> };
    expect(portalTickets.tickets[0]?.status).toBe('answered');
    expect(portalTickets.tickets[0]?.replies).toHaveLength(1);

    expect(portalTickets.tickets[0]).toMatchObject({ descriptionHtml: expect.stringContaining('<strong>wildcard SSL</strong>') });
    expect(JSON.stringify(portalTickets)).not.toContain('<script>');
    const customerReply = await app.request('/api/v1/portal/tickets/' + ticket.id + '/replies', {
      method: 'POST',
      headers: { cookie: portalCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'Thank you', bodyHtml: '<p><em>Thank you</em></p>' }),
    });
    expect(customerReply.status).toBe(201);
    expect(await customerReply.text()).toContain('<em>Thank you</em>');
    // Per-Contact Permission Revocation Enforcement
    await app.request(`/api/v1/contacts/${contactA.id}/portal`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        portalEnabled: true,
        permissions: { projects: true, proposals: true, estimates: true, invoices: true, credit_notes: true, contracts: false, tickets: true },
      }),
    });

    const deniedContractsRes = await app.request('/api/v1/portal/contracts', { headers: { cookie: portalCookie } });
    expect(deniedContractsRes.status).toBe(403);
    const linked = '/api/v1/invoices/' + converted.proposal.convertedInvoiceId;
    expect(
      (await app.request(linked + '/void', { method: 'POST', headers: { cookie: staffCookie, 'content-type': 'application/json' }, body: '{}' })).status,
    ).toBe(200);
    expect((await app.request(linked, { method: 'DELETE', headers: { cookie: staffCookie } })).status).toBe(409);
  });
});
