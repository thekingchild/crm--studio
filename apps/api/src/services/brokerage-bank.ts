import type { brokerageBooks } from '@crm-studio/db';
import { sha256Hex } from '../lib/crypto.js';

export type Book = typeof brokerageBooks.$inferSelect;
export type Channel = { bankName: string; accountNumber: string };
export class RestrictedBankError extends Error {}
export function fingerprint(salt: string, name: string, digits: string) {
  const bank = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  const suffix = digits.replace(/\D/g, '').slice(-4);
  return bank && suffix.length === 4 ? sha256Hex(JSON.stringify([salt, bank, suffix])) : '';
}
export function guardChannel(book: Book | undefined, channel: Channel) {
  if (book && fingerprint(book.clientBankId, channel.bankName, channel.accountNumber) === book.clientFingerprint)
    throw new RestrictedBankError('This account is reserved for client money.');
}
