import type { ClientLine } from './brokerage.js';
export type ClientAccount = ClientLine['account'];
export interface ClientBalance {
  account: ClientAccount;
  openingMinor: number;
  debitMinor: number;
  creditMinor: number;
  closingMinor: number;
}
export interface ClientObligation {
  account: Exclude<ClientAccount, 'clientBank'>;
  policyId: string | null;
  insurerId: string | null;
  sourceId: string;
  ownerId: string;
  amountMinor: number;
  dueOn: string;
}
export interface ClientException {
  kind: 'bank' | 'office' | 'statement' | 'link' | 'balance' | 'uncertain' | 'unapplied';
  sourceId: string;
  ownerId: string;
  date: string;
  policyId?: string | null;
  side?: 'client' | 'office';
  statementId?: string;
  lineId?: string;
  amountMinor?: number;
  blocking: boolean;
}
export interface ClientSnapshot {
  trial: ClientBalance[];
  heldMinor: number;
  insurerMinor: number;
  officeMinor: number;
  unappliedMinor: number;
  returnMinor: number;
  differenceMinor: number;
  obligations: ClientObligation[];
  exceptions: ClientException[];
  signed: { id: string; version: number; side: 'client' | 'office'; actorId: string }[];
  links: { eventId: string; journalId: string; amountMinor: number; clientStatement?: string; officeStatement?: string }[];
}
export interface ClientReport extends ClientSnapshot {
  through: string;
  after: string | null;
  bank: { id: string; name: string };
  officeAccountId: string;
  owners: { id: string; name: string }[];
  insurers: {
    id: string;
    name: string;
    openingMinor: number;
    closingMinor: number;
    entries: { id: string; policyId: string; date: string; kind: string; debitMinor: number; creditMinor: number }[];
  }[];
}
