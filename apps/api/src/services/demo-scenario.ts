import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  demoAccounts,
  type CommissionPreview,
  type TransferPreview,
  newBrokerageDraft,
  type DemoAccount,
  type PolicyRegister,
  type Reconciliation,
  type DemoSetup,
  type Permission,
} from '@crm-studio/shared';
import type { AppDependencies } from '../app.js';
import { loadEnv } from '../config/env.js';
import { generateOpaqueToken, sha256Hex } from '../lib/crypto.js';
import { demoCalendar, seedBusiness, type DemoCall, type DemoMember } from './demo-business.js';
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
  'accounting:post',
  'accounting:draft',
  'proposals:read',
  'contracts:read',
  'payments:read',
  'expenses:read',
  'expenses:write',
];

const unavailable = async (): Promise<never> => {
  throw new Error('Disabled in demo');
};
// Build an independent in-process application. Never pass the host dependencies,
// provider configuration, database, queues, files, or secrets into the sample.
export async function createScenario(build: (deps: AppDependencies) => Hono, scenario: DemoSetup['scenario']) {
  const calendar = demoCalendar(new Date(Date.now()));
  const auth = new MemoryAuthStore();
  const payments = new MemoryPaymentRepository();
  const ledger = new MemoryAccountingStore(payments);
  const env = loadEnv({ ENCRYPTION_KEY: generateOpaqueToken(32), SESSION_SECRET: generateOpaqueToken(32) });
  const app = build({
    env,
    authStore: auth,
    // Internal scenario creation and browsing share this limiter. The host limiter still guards every visitor request.
    rateLimitDefaultPerMin: 600,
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
  async function member(key: string, name: string, title: string, permissions: Permission[]) {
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
    const call: DemoCall = async <T>(path: string, body?: object, method?: 'PATCH' | 'PUT') => {
      const result = await app.request('/api/v1/' + path, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!result.ok) throw new Error('Sample ' + path + ' returned ' + result.status + ' ' + (await result.text()).slice(0, 120));
      return result.json() as Promise<T>;
    };
    return { userId, roleId, call, token, permissions };
  }
  const profiles = demoAccounts(scenario);
  const profile = (account: DemoAccount, rights: Permission[]) =>
    member(account === 'staff' ? 'member' : account, profiles[account].name, profiles[account].title, ['reminders:personal', ...rights]);
  const visitor = await profile('staff', [...permissions, 'reminders:team', ...(insurance ? ['accounting:reconcile' as const] : [])]);
  const colleague = await profile('operations', ['projects:read', 'tasks:read', 'tasks:write', 'expenses:read', 'expenses:write', 'customers:read']);
  const reviewer = await profile('finance', [
    'customers:read',
    'projects:read',
    'invoices:read',
    'estimates:read',
    'proposals:read',
    'contracts:read',
    'credit_notes:read',
    'payments:read',
    'expenses:read',
    'expenses:approve',
    'reports:read',
    'accounting:read',
  ]);
  const manager = await profile('admin', [
    ...permissions,
    'reminders:assign',
    'reminders:workspace',
    'members:manage',
    'expenses:approve',
    'credit_notes:write',
    'credit_notes:apply',
    'payments:write',
  ]);
  // Only the seeder uses an owner. Never include that session in the account switcher.
  const owner = await member('owner', 'Sample setup', 'Owner', []);
  const { customers, teamId } = await seedBusiness(insurance, visitor, owner.call, colleague, calendar, manager.call);
  await owner.call('record-access/teams/' + teamId, { memberIds: [visitor.userId, colleague.userId, manager.userId] }, 'PUT');
  const { price } = await owner.call<{ price: { id: string } }>('billing/plans', {
    name: insurance ? 'Monthly risk review' : 'Studio support',
    currency: 'NGN',
    amountMinor: 8500000,
    frequency: 'monthly',
    intervalCount: 1,
    trialDays: 0,
    renewal: 'automatic',
  });
  const input = { priceId: price.id, customerId: customers[0], startDate: calendar.day(12) };
  const { previewToken } = await owner.call<{ previewToken: string }>('billing/subscriptions/preview', input);
  const { scheduleId } = await owner.call<{ scheduleId: string }>('billing/subscriptions/activate', { ...input, previewToken });
  await visitor.call('reminders', {
    title: insurance ? 'Confirm risk review renewal' : 'Confirm studio support renewal',
    start: input.startDate + 'T09:00',
    timezone: 'Africa/Lagos',
    leads: [10080, 1440, 0],
    category: 'Renewals',
    webhook: true,
    subscriptionId: scheduleId,
  });
  await seedReminders(insurance, calendar.day, teamId, visitor, colleague, reviewer, manager);
  if (insurance) {
    const store = new MemoryBrokerageStore(auth, ledger, payments);
    await seedBrokerage(store, workspaceId, owner, visitor, reviewer, customers, calendar.day);
  }
  await auth.deleteAllUserSessions(owner.userId);
  const tokens: Record<DemoAccount, string> = { staff: visitor.token, operations: colleague.token, finance: reviewer.token, admin: manager.token };
  return {
    app,
    workspaceId,
    tokens,
    permissions: { staff: visitor.permissions, operations: colleague.permissions, finance: reviewer.permissions, admin: manager.permissions },
  };
}

async function seedReminders(
  insurance: boolean,
  day: (offset: number) => string,
  teamId: string,
  staff: DemoMember,
  operations: DemoMember,
  finance: DemoMember,
  admin: DemoMember,
) {
  const at = (offset: number, time: string) => ({ start: day(offset) + 'T' + time, timezone: 'Africa/Lagos' });
  await staff.call('reminders', {
    ...at(1, '09:30'),
    title: insurance ? 'Confirm the Coastline vehicle list' : 'Call Palm Court about the booking form',
    notes: insurance ? 'Check registration numbers with Chidi before requesting quotes.' : 'Ask Aisha which fields guests should complete on mobile.',
    category: 'Appointments',
    leads: [30, 0],
  });
  await staff.call('reminders', {
    ...at(2, '11:00'),
    title: insurance ? 'Fleet renewal review' : 'Booking portal design review',
    kind: 'meeting',
    category: 'Projects',
    audience: 'team',
    targetId: teamId,
    repeat: 'weekly',
    until: day(30),
    leads: [60, 15],
  });
  await operations.call('reminders', {
    ...at(1, '14:00'),
    title: insurance ? 'Pack the hotel survey kit' : 'Test checkout on a phone',
    category: 'Projects',
  });
  await finance.call('reminders', {
    ...at(3, '10:00'),
    title: 'Reconcile software subscriptions',
    category: 'Bills',
    repeat: 'monthly',
    leads: [1440, 0],
  });
  await admin.call('reminders', {
    ...at(1, '12:00'),
    title: 'Review the courier expense',
    category: 'Bills',
    audience: 'user',
    targetId: finance.userId,
    notes: 'Check the Harbour Dispatch receipt against the project before approval.',
  });
  await admin.call('reminders', {
    ...at(5, '16:00'),
    title: insurance ? 'Broker training session' : 'Studio planning session',
    kind: 'event',
    category: 'Training',
    audience: 'workspace',
    repeat: 'monthly',
    leads: [1440, 30],
  });
  await admin.call('reminders', {
    ...at(9, '17:00'),
    title: insurance ? 'Coastline fleet renewal deadline' : 'Palm Court booking portal launch',
    kind: 'countdown',
    category: insurance ? 'Renewals' : 'Projects',
    audience: 'workspace',
    leads: [10080, 1440, 60, 0],
  });
}

async function seedBrokerage(
  store: MemoryBrokerageStore,
  ws: string,
  admin: DemoMember,
  visitor: DemoMember,
  reviewer: DemoMember,
  customers: string[],
  date: (offset: number) => string,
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
      { userId: visitor.userId, roleId: visitor.roleId, permissions: ['read', 'place', 'documents', 'verify', 'renew', 'request', 'notify', 'reconcile'] },
      { userId: admin.userId, roleId: admin.roleId, permissions: ['read', 'recognise', 'approve', 'settle', 'reconcile'] },
      { userId: reviewer.userId, roleId: reviewer.roleId, permissions: ['read', 'approve', 'reviewRules'] },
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
  const today = date(0);
  const action = (name: string, revision: number) => ({ ...command(name, revision), setupRevision: 7 });
  const commissions = 'brokerage/commissions';
  const collections = 'brokerage/collections';
  await admin.call(commissions, {
    ...action('propose', 0),
    rule: {
      effectiveFrom: today,
      expiresOn: date(365),
      source: 'Sample fleet agreement',
      rounding: 'half-up',
      vat: 'none',
      vatBps: 0,
      withholdingBps: 0,
      levyBps: 0,
      levyBase: 'income',
    },
  });
  await reviewer.call(commissions, { ...action('approve', 1), reason: 'Checked sample agreement' });
  const register = await visitor.call<PolicyRegister>(path);
  const recipientId = register.insurers[0]!.recipients[0]!.id;
  const risks = [
    ['Twelve delivery vans', 100000000, -12, 18],
    ['Two airport shuttles', 38500000, 10, 374],
    ['Refrigerated truck', 24000000, 15, 379],
    ['Three clinic vehicles', 64000000, 1, 365],
  ] as const;
  for (const [i, [risk, premiumMinor, inception, expiry]] of risks.entries()) {
    const { id: policyId } = await visitor.call<{ id: string }>(path, {
      ...action('place', 0),
      placement: {
        customerId: customers[i],
        insurerId: insurer.id,
        agreementVersion: 1,
        commissionBps: 500,
        premiumMinor,
        risk,
        inception: date(inception),
        expiry: date(expiry),
        due: date(inception - 3),
      },
    });
    if (i === 2) continue;
    await visitor.call(path, { ...action('issue', 1), policyId });
    if (i === 1) continue;
    const settled = i === 0;
    if (settled)
      await visitor.call(path, {
        ...action('riskDelivery', 2),
        policyId,
        recipientId,
        deliveredAt: date(-14) + 'T10:00:00Z',
        evidence: 'Sample underwriting desk receipt',
      });
    const placement = { policyId, policyRevision: settled ? 3 : 2 };
    const valueDate = settled ? date(-13) : today;
    const { id: collectionId } = await visitor.call<{ id: string }>(collections, {
      ...action('recordProof', 0),
      placement,
      bank: {
        reference: settled ? 'FLEET-PREMIUM' : 'CLINIC-PREMIUM',
        amountMinor: premiumMinor,
        valueDate,
        proof: 'Simulated deposit',
        timing: { receivedAt: settled ? valueDate + 'T09:00:00Z' : new Date().toISOString(), coverEffectiveOn: null, coverDueOn: null, holidays: [] },
      },
    });
    await visitor.call(collections, { ...action('verify', 1), collectionId, verification: 'Simulated statement credit' });
    if (!settled) continue;
    const input = { ...placement, setupRevision: 7, revision: 0, placement: 'Fleet premium receipt', entitlement: 'Sample fleet agreement' };
    const quote = await admin.call<CommissionPreview>(commissions + '/preview', input);
    await admin.call(commissions, { ...action('recognise', 0), ...input, token: quote.token });
    await visitor.call(collections, { ...action('review', 2), collectionId, recipientId });
    const notice = { collectionId, at: new Date().toISOString(), evidence: 'Simulated hand delivery' };
    await visitor.call(collections, { ...action('dispatch', 3), ...notice, channel: 'hand' });
    await visitor.call(collections, { ...action('delivered', 4), ...notice, at: new Date().toISOString() });
    const transfers = 'brokerage/transfers';
    const fee = quote.amounts.deductionMinor;
    for (const [kind, amountMinor] of [
      ['remittance', premiumMinor - fee],
      ['transfer', fee],
    ] as const) {
      const allocation = { kind, setupRevision: 7, allocations: [{ policyId, amountMinor }] };
      const { fingerprint } = await visitor.call<TransferPreview>(transfers + '/preview', allocation);
      const { id: transferId } = await visitor.call<{ id: string }>(transfers, { ...action('request', 0), ...allocation, fingerprint });
      await admin.call(transfers, { ...action('approve', 1), transferId, fingerprint, reason: 'Checked synthetic recipient and amount' });
      await admin.call(transfers, {
        ...action('confirm', 2),
        transferId,
        fingerprint,
        bank: { amountMinor, valueDate: today, reference: kind === 'transfer' ? 'FLEET-OFFICE' : 'FLEET-INSURER', proof: 'Simulated Client Bank debit' },
        ...(kind === 'transfer' ? { officeEvidence: 'Simulated Office Bank credit' } : {}),
      });
    }
    await visitor.call(path, { ...action('renew', 3), policyId });
  }
  const book = (await store.book(ws))!;
  const prior = await admin.call<{ accounts: { id: string; balanceMinor: number }[] }>('accounting/accounts?asOf=' + date(-1));
  const opening = prior.accounts.find(a => a.id === book.officeAccountId)!.balanceMinor;
  await signStatement(admin.call, 'brokerage', book.clientBankId, 0, [
    [date(-13), 'FLEET-PREMIUM', 100000000],
    [today, 'FLEET-INSURER', -95000000],
    [today, 'FLEET-OFFICE', -5000000],
    [today, 'CLINIC-PREMIUM', 64000000],
  ]);
  await signStatement(admin.call, 'accounting', book.officeAccountId, opening, [[today, 'FLEET-OFFICE', 5000000]]);
}

// The import form accepts printed NGN amounts. Fixtures and all calculations use kobo.
async function signStatement(call: DemoCall, side: 'brokerage' | 'accounting', accountId: string, opening: number, rows: [string, string, number][]) {
  const path = side + '/statements';
  const amount = (minor: number) => String(BigInt(minor) / 100n) + '.' + String(Math.abs(minor % 100)).padStart(2, '0');
  const csv = [
    'date,reference,debit,credit,currency',
    ...rows.map(([date, reference, n]) => [date, reference, n < 0 ? amount(-n) : '', n > 0 ? amount(n) : '', 'NGN'].join(',')),
  ].join('\n');
  const input = {
    accountId,
    currency: 'NGN',
    from: rows[0]![0],
    to: rows.at(-1)![0],
    opening: amount(opening),
    closing: amount(rows.reduce((sum, row) => sum + row[2], opening)),
    csv,
    delimiter: ',',
    dateFormat: 'YYYY-MM-DD',
    columns: { date: 'date', reference: 'reference', debit: 'debit', credit: 'credit', currency: 'currency' },
  };
  const { fingerprint } = await call<{ fingerprint: string }>(path + '/preview', input);
  const { statement } = await call<{ statement: { id: string } }>(path, { ...input, fingerprint });
  const detail = path + '/' + statement.id;
  let review = await call<Reconciliation>(detail);
  for (const line of review.lines) {
    const movement = review.ledger.find(r => r.remainingMinor === line.amountMinor);
    if (!movement) throw new Error('Missing sample bank movement');
    review = await call<Reconciliation>(detail + '/review', {
      version: review.statement.version,
      action: { kind: 'match', lineId: line.id, ledgerId: movement.id, amountMinor: Math.abs(line.amountMinor) },
    });
  }
  await call(detail + '/review', { version: review.statement.version, action: { kind: 'sign' } });
}
