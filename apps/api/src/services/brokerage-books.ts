import { randomUUID } from 'node:crypto';
import {
  brokerageControls,
  controlKeys,
  type BookPreview,
  type BookSelection,
  type BrokerageControl,
  type BrokerageDraft,
  type BrokerageSnapshot,
} from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';
import type { BookTransaction } from './brokerage-store.js';
import { fingerprint } from './brokerage-bank.js';
import { bankAccount } from './payment-mapping.js';
import { BrokerageError } from './brokerage-error.js';

function identities(id: string, d: BrokerageDraft) {
  return {
    clientFingerprint: fingerprint(id, d.clientBank.name, d.clientBank.last4),
    officeFingerprint: fingerprint(id, d.officeBank.name, d.officeBank.last4),
  };
}
export function previewBooks(tx: BookTransaction, d: BrokerageDraft, numbers: BookSelection): BookPreview {
  const { ledger, head, channels } = tx;
  const conflicts: string[] = [];
  const office = d.officeAccountId && ledger.accounts.get(d.officeAccountId);
  if (!office || !bankAccount(ledger, office.id)) conflicts.push('office');
  if (ledger.settings?.currency !== 'NGN' || tx.directory.currency !== 'NGN') conflicts.push('currency');
  const { clientFingerprint: client, officeFingerprint: other } = identities(head!.workspaceId, d);
  if (!client || !other || client === other) conflicts.push('identity');
  if (client && channels.some(c => fingerprint(head!.workspaceId, c.bankName, c.accountNumber) === client)) conflicts.push('channel');
  const accounts = [...ledger.accounts.values()];
  const controls = controlKeys.map(key => {
    const spec = brokerageControls[key];
    const row = accounts.find(a => a.systemKey === 'brokerage:' + key);
    const number = row?.number ?? numbers[key];
    if (
      (row && (row.archived || row.isGroup || row.accountClass !== spec.accountClass || row.currency !== 'NGN')) ||
      accounts.some(a => a.id !== row?.id && a.number.toUpperCase() === number)
    )
      conflicts.push(key);
    return { key, number, name: row?.name ?? spec.name, existing: !!row };
  });
  if (new Set(controls.map(c => c.number)).size !== controls.length) conflicts.push('duplicate');
  const selection = { revision: head!.revision, office: office ? office.number + ' · ' + office.name : '', controls, conflicts };
  return { ...selection, token: sha256Hex(JSON.stringify([head!.workspaceId, selection, d.officeAccountId, ledger.settings?.channelMap?.revision])) };
}

export function provision(tx: BookTransaction, d: BrokerageDraft, numbers: BookSelection, token: string) {
  const plan = previewBooks(tx, d, numbers);
  if (tx.book || plan.token !== token || plan.conflicts.length)
    throw new BrokerageError(409, 'The account preview changed or contains conflicts. Preview again.');
  const controls = {} as Record<BrokerageControl, string>;
  const workspaceId = tx.head!.workspaceId;
  for (const { key, number, name } of plan.controls) {
    const systemKey = 'brokerage:' + key;
    const existing = [...tx.ledger.accounts.values()].find(a => a.systemKey === systemKey);
    const id = existing?.id ?? randomUUID();
    if (!existing)
      tx.ledger.accounts.set(id, {
        workspaceId,
        id,
        systemKey,
        name,
        number,
        accountClass: brokerageControls[key].accountClass,
        currency: 'NGN',
        archived: false,
        isGroup: false,
        parentId: null,
      });
    controls[key] = id;
  }
  const clientBankId = randomUUID();
  tx.book = {
    workspaceId,
    clientBankId,
    officeAccountId: d.officeAccountId!,
    controls,
    currency: 'NGN',
    setupRevision: plan.revision + 1,
    ...identities(clientBankId, d),
  };
}

export function checkBooks(tx: BookTransaction, snapshot: BrokerageSnapshot) {
  const { book, ledger, channels } = tx;
  const { draft: d } = snapshot;
  if (!book) throw new BrokerageError(409, 'Provision the separate books first.');
  const ids = identities(book.clientBankId, d);
  if (
    ledger.settings?.currency !== 'NGN' ||
    book.currency !== 'NGN' ||
    !bankAccount(ledger, book.officeAccountId) ||
    book.officeAccountId !== d.officeAccountId ||
    !ids.clientFingerprint ||
    !ids.officeFingerprint ||
    ids.clientFingerprint === ids.officeFingerprint ||
    ids.clientFingerprint !== book.clientFingerprint ||
    ids.officeFingerprint !== book.officeFingerprint ||
    channels.some(c => fingerprint(book.clientBankId, c.bankName, c.accountNumber) === book.clientFingerprint)
  )
    throw new BrokerageError(409, 'Check the separate bank identities, payment channels and office currency.');
  for (const key of controlKeys) {
    const row = ledger.accounts.get(book.controls[key]);
    if (
      !row ||
      row.isGroup ||
      row.archived ||
      row.systemKey !== 'brokerage:' + key ||
      row.accountClass !== brokerageControls[key].accountClass ||
      row.currency !== 'NGN'
    )
      throw new BrokerageError(409, 'The brokerage control accounts have changed.');
  }
  return book;
}
