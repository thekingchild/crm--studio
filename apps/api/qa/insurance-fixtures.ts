// INS01 • Synthetic development preview only. Never seed, post or send these examples.
export const asOf = '2026-12-15T10:00:00.000Z';
export const customerName = 'INS01 Design Studio';
export const serviceMinor = 20_000_000;
export const premiumMinor = 100_000_000;
export const commissionMinor = 5_000_000;
export const remittanceMinor = 95_000_000;

export function placementFor(customerId: string) {
  return {
    label: 'Synthetic development preview • no live posting',
    customerId,
    insurer: 'INS01 Example Insurer',
    policy: 'P-001',
    currency: 'NGN',
    premiumMinor,
    commissionBps: 500,
    requires: ['full_receipt', 'placement_evidence'],
    effectiveOn: '2026-12-01',
  } as const;
}

// Each book uses signed entries (debit positive). Expected balances use each
// account's normal side. An omitted entry is no posting, an omitted balance is zero.
export const zero = {
  clientBank: 0,
  insurerPayable: 0,
  dueToOffice: 0,
  unapplied: 0,
  refundDue: 0,
  officeBank: 0,
  receivable: 0,
  income: 0,
  inTransit: 0,
};
type Client = 'clientBank' | 'insurerPayable' | 'dueToOffice' | 'unapplied' | 'refundDue';
type Office = Exclude<keyof typeof zero, Client>;
export type Step = {
  action: string;
  client?: Partial<Pick<typeof zero, Client>>;
  office?: Partial<Pick<typeof zero, Office>>;
  after: Partial<typeof zero>;
  receipt?: { number: string; at: string; bankRef: string; notice: string; outstanding: number };
  placementEvidence?: string;
  correction?: { date: string; original: string; bankRef: string };
  attemptedRemittance?: number;
  rejected?: string;
};

const issue: Step = { action: 'Issue DN-0001', after: {} };
const held = { clientBank: premiumMinor, insurerPayable: premiumMinor };
const received: Step = {
  action: 'Verify PR-0001',
  receipt: { number: 'PR-0001', at: '2026-12-02T09:00:00Z', bankRef: 'BANK-01', notice: 'ICN-0001', outstanding: 0 },
  client: { clientBank: premiumMinor, insurerPayable: -premiumMinor },
  after: held,
};
const notice: Step = { action: 'Issue ICN-0001 with conditional deduction', after: held };
const earned = {
  clientBank: premiumMinor,
  insurerPayable: remittanceMinor,
  dueToOffice: commissionMinor,
  receivable: commissionMinor,
  income: commissionMinor,
};
const earn: Step = {
  action: 'Confirm placement evidence and earn commission',
  placementEvidence: 'PLACED-001',
  client: { insurerPayable: commissionMinor, dueToOffice: -commissionMinor },
  office: { receivable: commissionMinor, income: -commissionMinor },
  after: earned,
};
const beforeSettlement = [issue, received, notice, earn];
const transferred = { officeBank: commissionMinor, income: commissionMinor };
const awaitingOffice = { clientBank: commissionMinor, dueToOffice: commissionMinor, receivable: commissionMinor, income: commissionMinor };
const awaitingInsurer = { clientBank: remittanceMinor, insurerPayable: remittanceMinor, ...transferred };
const remit: Step = {
  action: 'Remit to insurer',
  client: { insurerPayable: remittanceMinor, clientBank: -remittanceMinor },
  after: awaitingOffice,
};
const transfer: Step = {
  action: 'Transfer to Office Bank',
  client: { dueToOffice: commissionMinor, clientBank: -commissionMinor },
  office: { officeBank: commissionMinor, receivable: -commissionMinor },
  after: transferred,
};
const insurerFirst = [...beforeSettlement, remit, transfer];
const partlyRemitted = { ...earned, clientBank: 60_000_000, insurerPayable: 55_000_000 };
const pendingRefund = { clientBank: remittanceMinor, refundDue: remittanceMinor, ...transferred };
const suspense = { clientBank: 1_000_000, unapplied: 1_000_000 };
const corrected = { clientBank: premiumMinor, unapplied: premiumMinor };

export const examples: Record<string, Step[]> = {
  insurerFirst,
  officeFirst: [...beforeSettlement, { ...transfer, after: awaitingInsurer }, { ...remit, after: transferred }],
  transferInTransit: [
    ...beforeSettlement,
    remit,
    {
      ...transfer,
      action: 'Client Bank confirms outgoing transfer only',
      office: { inTransit: commissionMinor, receivable: -commissionMinor },
      after: { inTransit: commissionMinor, income: commissionMinor },
    },
    { action: 'Office Bank confirms receipt', office: { officeBank: commissionMinor, inTransit: -commissionMinor }, after: transferred },
  ],
  splitReceipt: [
    issue,
    {
      action: 'Verify first receipt',
      receipt: { number: 'PR-0001', at: '2026-12-02T09:00:00Z', bankRef: 'BANK-01', notice: 'ICN-0001', outstanding: 60_000_000 },
      client: { clientBank: 40_000_000, insurerPayable: -40_000_000 },
      after: { clientBank: 40_000_000, insurerPayable: 40_000_000 },
    },
    {
      ...received,
      action: 'Verify second receipt',
      receipt: { number: 'PR-0002', at: '2026-12-03T11:00:00Z', bankRef: 'BANK-02', notice: 'ICN-0002', outstanding: 0 },
      client: { clientBank: 60_000_000, insurerPayable: -60_000_000 },
    },
    earn,
  ],
  splitRemittance: [
    issue,
    received,
    { action: 'New request for BANK-01', rejected: 'duplicate evidence', after: held },
    notice,
    earn,
    { action: 'Remit first part', client: { insurerPayable: 40_000_000, clientBank: -40_000_000 }, after: partlyRemitted },
    { action: 'Attempt excessive remittance', attemptedRemittance: 55_000_001, rejected: 'above payable by one kobo', after: partlyRemitted },
    { action: 'Remit exact remainder', client: { insurerPayable: 55_000_000, clientBank: -55_000_000 }, after: awaitingOffice },
    transfer,
  ],
  unmatched: [
    issue,
    { action: 'Hold BANK-03 and alert INS01 reviewer immediately', client: { clientBank: 1_000_000, unapplied: -1_000_000 }, after: suspense },
    {
      action: 'Identify insurer and allocate BANK-03 to P-001',
      client: { unapplied: 1_000_000, insurerPayable: -1_000_000 },
      after: { clientBank: 1_000_000, insurerPayable: 1_000_000 },
    },
  ],
  fullReturn: [
    ...insurerFirst,
    { action: 'Recover from insurer', client: { clientBank: remittanceMinor, refundDue: -remittanceMinor }, after: pendingRefund },
    { action: 'Refund full premium before office recovery', rejected: 'insufficient cleared funds', after: pendingRefund },
    {
      action: 'Recover from office and reverse commission',
      client: { clientBank: commissionMinor, refundDue: -commissionMinor },
      office: { income: commissionMinor, officeBank: -commissionMinor },
      after: { clientBank: premiumMinor, refundDue: premiumMinor },
    },
    { action: 'Confirm approved client refund', client: { refundDue: premiumMinor, clientBank: -premiumMinor }, after: {} },
    { action: 'Repeat refund', rejected: 'already refunded', after: {} },
  ],
  allocationCorrection: [
    issue,
    received,
    ...['reconciled leg', 'closed date', 'unavailable approver'].map(rejected => ({ action: 'Reverse PR-0001 allocation', rejected, after: held })),
    {
      action: 'Reverse allocation with COR-01',
      correction: { date: '2026-12-04', original: 'PR-0001', bankRef: 'BANK-01' },
      client: { insurerPayable: premiumMinor, unapplied: -premiumMinor },
      after: corrected,
    },
    { action: 'Repeat COR-01', rejected: 'already reversed', after: corrected },
  ],
};

// Independent checkpoints for the office after the ordinary service has been paid.
export const mixed = [
  { event: issue, income: 20_000_000, cash: 20_000_000 },
  { event: received, income: 20_000_000, cash: 20_000_000 },
  { event: notice, income: 20_000_000, cash: 20_000_000 },
  { event: earn, income: 25_000_000, cash: 20_000_000 },
  { event: remit, income: 25_000_000, cash: 20_000_000 },
  { event: transfer, income: 25_000_000, cash: 25_000_000 },
] as const;

export const vatExamples = [
  { terms: 'inclusive', income: 4_651_163, vat: 348_837, receivable: 5_000_000, separateVat: 0, insurerPayable: 95_000_000 },
  { terms: 'exclusive, billed separately', income: 5_000_000, vat: 375_000, receivable: 5_000_000, separateVat: 375_000, insurerPayable: 95_000_000 },
  { terms: 'exclusive, full deduction approved', income: 5_000_000, vat: 375_000, receivable: 5_375_000, separateVat: 0, insurerPayable: 94_625_000 },
] as const;
export const withholdingExamples = [
  { bps: 0, recoverable: 0, cash: 5_000_000, certificate: null },
  { bps: 500, recoverable: 250_000, cash: 4_750_000, certificate: 'INS01-WHT-01' },
] as const;
export const levy = { period: '2026', effectiveOn: '2026-01-01', bps: 100, base: 5_000_000, amount: 50_000 };
