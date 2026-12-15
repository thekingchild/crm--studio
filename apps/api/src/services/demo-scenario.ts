import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { newBrokerageDraft, type DemoSetup, type Permission } from '@crm-studio/shared';
import type { AppDependencies } from '../app.js';
import { loadEnv } from '../config/env.js';
import { generateOpaqueToken, sha256Hex } from '../lib/crypto.js';
import { MemoryAccountingStore } from './accounting-store.js';
import { MemoryAuthStore } from './auth-store.js';
import { MemoryBrokerageStore } from './brokerage-store.js';
import { MemoryPaymentRepository } from './payment-repo.js';

const permissions: Permission[] = [
  'projects:read',
  'projects:write',
  'tasks:read',
  'tasks:write',
  'customers:read',
  'customers:write',
  'leads:read',
  'leads:write',
  'invoices:read',
  'invoices:write',
  'estimates:read',
  'credit_notes:read',
  'estimates:write',
  'reports:read',
  'accounting:read',
  'payments:read',
];

const unavailable = async (): Promise<never> => {
  throw new Error('Disabled in demo');
};
type Call = <T = unknown>(path: string, body?: object) => Promise<T>;
const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// Build an independent in-process application. Never pass the host dependencies,
// provider configuration, database, queues, files, or secrets into the sample.
export async function createScenario(build: (deps: AppDependencies) => Hono, scenario: DemoSetup['scenario']) {
  const auth = new MemoryAuthStore();
  const payments = new MemoryPaymentRepository();
  const ledger = new MemoryAccountingStore(payments);
  const env = loadEnv({ ENCRYPTION_KEY: generateOpaqueToken(32), SESSION_SECRET: generateOpaqueToken(32) });
  const app = build({
    env,
    authStore: auth,
    paymentRepo: payments,
    memoryAccounting: ledger,
    pdfRenderer: unavailable,
    storageService: { driver: 'local', putObject: unavailable, getObject: unavailable, deleteObject: unavailable, checkHealth: unavailable },
  });
  const insurance = scenario === 'insurance';
  const { id: workspaceId } = await auth.createWorkspace({
    name: insurance ? 'Marina Risk Partners' : 'Cedar & Ink Studio',
    slug: 'sample',
    defaultCurrency: 'NGN',
    timezone: 'Africa/Lagos',
  });
  async function member(key: string, name: string, title: string) {
    const { id: roleId } = await auth.createRole({ workspaceId, key, name: title, permissions, description: '', isSystem: true });
    const { id: userId } = await auth.createUser({
      workspaceId,
      roleId,
      name,
      title,
      email: key + '@sample.invalid',
      passwordHash: '',
      timezone: 'Africa/Lagos',
    });
    const token = generateOpaqueToken(32);
    await auth.createSession({ userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 2 * 86400000) });
    const call: Call = async <T>(path: string, body?: object) => {
      const result = await app.request('/api/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!result.ok) throw new Error('Sample ' + path + ' returned ' + result.status + ' ' + (await result.text()).slice(0, 120));
      return result.json() as Promise<T>;
    };
    return { userId, roleId, call, token };
  }
  const visitor = await member('member', 'Tomi Bello', insurance ? 'Insurance broker' : 'Account manager');
  const { userId, roleId, call } = visitor;
  const customers: string[] = [];
  for (const [companyName, firstName, lastName, domain] of [
    ['Coastline Logistics', 'Chidi', 'Okafor', 'coastline'],
    ['Palm Court Hotels', 'Aisha', 'Musa', 'palmcourt'],
    ['Koru Food Markets', 'Kemi', 'Ajayi', 'koru'],
  ] as const) {
    const { customer } = await call<{ customer: { id: string } }>('customers', {
      companyName,
      currency: 'NGN',
      email: 'accounts@' + domain + '.example',
      joinedDate: date(-70),
    });
    customers.push(customer.id);
    await call('customers/' + customer.id + '/contacts', {
      firstName,
      lastName,
      title: 'Operations lead',
      isPrimary: true,
      email: firstName.toLowerCase() + '@' + domain + '.example',
    });
  }
  const { stages } = await call<{ stages: { id: string }[] }>('leads/pipeline');
  for (const [index, company] of ['Lantern Health', 'Arbor Energy', 'Kite & Co'].entries()) {
    await call('leads', {
      stageId: stages[index]!.id,
      assignedToId: userId,
      name: ['Ife Udo', 'David Eze', 'Lola Cole'][index],
      company,
      valueMinor: [18500000, 64000000, 32000000][index],
      nextFollowUpAt: date(index) + 'T12:00:00Z',
      notes: insurance ? 'Discuss commercial vehicle cover and expiry dates.' : 'Prepare a proposal for the new branch launch.',
    });
  }
  const projects = insurance
    ? [
        ['Fleet renewal', 'FLEET', 'Confirm vehicle list', 'Compare renewal quotes', 'Review cover dates'],
        ['Hotel risk survey', 'RISK', 'Book site visit', 'Gather valuation schedule', 'Prepare risk summary'],
      ]
    : [
        ['Customer booking portal', 'BOOK', 'Complete user interviews', 'Build the booking form', 'Review checkout on mobile'],
        ['Koru brand refresh', 'KORU', 'Agree on creative brief', 'Design market signage', 'Deliver brand guidelines'],
      ];
  for (const [i, [name, key, ...tasks]] of projects.entries()) {
    const customerId = customers[insurance ? i : i + 1];
    const { project } = await call<{ project: { id: string } }>('projects', {
      name,
      key,
      customerId,
      leadId: userId,
      color: i ? 'teal' : 'violet',
      startDate: date(-12),
      dueDate: date(9 + i * 7),
    });
    for (const [j, title] of tasks.entries()) {
      await call('tasks', {
        projectId: project.id,
        title,
        assigneeId: userId,
        status: ['done', i ? 'review' : 'progress', 'todo'][j],
        priority: j === 1 ? 'high' : 'medium',
        dueDate: date([-4, i ? -1 : 0, 6][j]!),
      });
    }
    if (!insurance)
      await call('invoices', {
        customerId,
        currency: 'NGN',
        issueDate: date(-20),
        dueDate: date(i ? 8 : -3),
        status: 'sent',
        items: [{ name: i ? 'Identity design and signage' : 'Booking portal discovery', quantity: 1, unitPriceMinor: i ? 42500000 : 25000000 }],
      });
  }
  if (insurance) {
    const admin = await member('owner', 'Sample administrator', 'Owner');
    const store = new MemoryBrokerageStore(auth, ledger, payments);
    await seedBrokerage(store, workspaceId, admin, { userId, roleId, call }, customers);
    await auth.deleteAllUserSessions(admin.userId);
  }
  return { app, token: visitor.token };
}

async function seedBrokerage(
  store: MemoryBrokerageStore,
  ws: string,
  admin: { call: Call; userId: string; roleId: string },
  visitor: { call: Call; userId: string; roleId: string },
  customers: string[],
) {
  const command = (action: string, revision: number) => ({ action, revision, requestId: randomUUID() });
  const setup = (action: string, revision: number, data?: object) => admin.call('brokerage/setup', { ...command(action, revision), ...data });
  const path = 'brokerage/policies';
  await setup('start', 0);
  const insurer = await admin.call<{ id: string }>(path, {
    ...command('insurer', 0),
    setupRevision: 1,
    name: 'Crescent Mutual (sample)',
    recipient: { name: 'Underwriting desk', email: 'motor@crescent.example' },
    beneficiary: { bank: 'Example Bank', accountNumber: '0000000001', accountName: 'Sample insurer' },
  });
  await admin.call(path, {
    ...command('agreement', 1),
    setupRevision: 1,
    insurerId: insurer.id,
    agreement: { insuranceClass: 'Motor', effectiveFrom: date(-365), terms: 'Synthetic fleet agreement', commissionBps: 500, limitBps: 600 },
  });
  const { accounts } = await admin.call<{ accounts: { systemKey: string; id: string }[] }>('accounting/accounts');
  const draft = {
    ...newBrokerageDraft(),
    firm: 'Marina Risk Partners',
    licence: 'DEMO ONLY',
    expiresOn: date(500),
    officeAccountId: accounts.find(a => a.systemKey === 'bank')!.id,
    clientBank: { name: 'Sample Client Bank', last4: '0123' },
    officeBank: { name: 'Sample Office Bank', last4: '0456' },
    commissionBps: 500,
    vat: 'none',
    withholdingBps: 0,
    levyBps: 0,
  };
  await setup('save', 1, {
    draft,
    grants: [
      { userId: visitor.userId, roleId: visitor.roleId, permissions: ['read', 'place', 'documents', 'verify', 'renew', 'request', 'notify'] },
      { userId: admin.userId, roleId: admin.roleId, permissions: ['read', 'approve'] },
    ],
  });
  const numbers = { commissionReceivable: '1310', commissionIncome: '4300', vatPayable: '2150', withholdingRecoverable: '1520' };
  const { token } = await admin.call<{ token: string }>('brokerage/books/preview', numbers);
  await setup('provision', 2, { numbers, token });
  await setup('verifyBank', 3, { bank: 'client', evidence: 'Simulated client mandate' });
  await setup('verifyBank', 4, { bank: 'office', evidence: 'Simulated office mandate' });
  await setup('instructions', 5, { instructions: { accountName: 'Example only', accountNumber: '0000000123' } });
  // This synthetic revision exists only in this private MemoryBrokerageStore.
  // No change to the activation gate or any persistent ledger.
  await store.transaction(ws, {}, tx => {
    if (tx.head?.status !== 'setup' || tx.head.revision !== 6) throw new Error('Demo setup incomplete');
    tx.append = { ...tx.head, revision: 7, action: 'activate', status: 'active', requestId: randomUUID() };
  });
  for (const [i, risk] of ['Twelve delivery vans', 'Two airport shuttles', 'Refrigerated truck'].entries()) {
    const premiumMinor = [100000000, 38500000, 24000000][i]!;
    const { id: policyId } = await visitor.call<{ id: string }>(path, {
      ...command('place', 0),
      setupRevision: 7,
      placement: {
        customerId: customers[i],
        insurerId: insurer.id,
        agreementVersion: 1,
        commissionBps: 500,
        premiumMinor,
        risk,
        inception: date(i ? 10 : -12),
        expiry: date(i ? 374 : 352),
        due: date(i ? 6 : -15),
      },
    });
    if (i === 2) continue;
    await visitor.call(path, { ...command('issue', 1), setupRevision: 7, policyId });
    if (i === 0) {
      const { id: collectionId } = await visitor.call<{ id: string }>('brokerage/collections', {
        ...command('recordProof', 0),
        setupRevision: 7,
        placement: { policyId, policyRevision: 2 },
        bank: {
          reference: 'SAMPLE-TRF-01',
          amountMinor: premiumMinor,
          valueDate: date(-13),
          proof: 'Simulated deposit',
          timing: { receivedAt: date(-13) + 'T09:00:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: [] },
        },
      });
      await visitor.call('brokerage/collections', { ...command('verify', 1), setupRevision: 7, collectionId, verification: 'Simulated statement line 1' });
    }
  }
}
