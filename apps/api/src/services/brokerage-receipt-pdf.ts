import { formatMoney } from '@crm-studio/shared';
import { escapeHtmlText as esc } from '../lib/sanitize.js';
import type { Collection } from './brokerage-collection-data.js';

export function collectionHtml(data: Collection, kind: 'receipt' | 'notice') {
  const { bank, document: d, allocatedMinor, reviewMinor } = data;
  if (!d) throw new Error('Missing receipt');
  const money = (n: number) => esc(formatMoney(n, 'NGN'));
  const color = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#4b5bd6';
  const last = data.log.at(-1);
  const notice = kind === 'notice';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
 body{border-top:7px solid ${color};font:15px/1.55 sans-serif;color:#18253b;overflow-wrap:anywhere}
 h1{font-size:25px;margin:24px 0 8px}h2{font-size:19px}section{padding:14px 0;border-block:1px solid #dde2eb}
 footer{background:#f3f5f9;padding:15px;margin-top:20px}strong{font-size:17px}
 </style></head><body><h2>${esc(d.firm)}</h2>Licence ${esc(d.licence)} · ${esc(d.issuedAt)}
 <h1>${notice ? 'Broker credit note ' + esc(d.credit!) + ' · Written notice' : 'Premium receipt ' + esc(d.receipt)}</h1>
 ${notice ? `<p>${last ? 'Reviewed for ' + esc(last.recipient) : 'Draft · Review before dispatch'}</p>` : ''}
 <p>Insured · ${esc(d.customer)}<br>Insurer · ${esc(d.insurer)}<br>Placement · ${esc(d.reference)} ${d.policyNumber ? esc(d.policyNumber) : ''}<br>Debit note · ${esc(d.debit)}</p>
 <section>Received · ${esc(bank.timing.receivedAt)}<br>Value date · ${esc(bank.valueDate)}<br>
 ${
   notice
     ? `<strong>Gross premium received · ${money(allocatedMinor)}</strong><br>Receipt · ${esc(d.receipt)}`
     : `<strong>Amount received · ${money(bank.amountMinor)}</strong><br>Applied premium · ${money(allocatedMinor)}<br>Held for review · ${money(reviewMinor)}<br>Premium outstanding · ${money(d.remainingMinor)}`
 }</section>
 ${
   notice
     ? `<p>We give written notice of receipt and acknowledge the allocated premium debt to ${esc(d.insurer)} of ${money(allocatedMinor)}.</p>
 <p>Proposed deduction (${d.commissionBps / 100}%) · ${money(d.proposedMinor)}<br>Expected net if approved · ${money(allocatedMinor - d.proposedMinor)}</p>
 <footer>Settlement pending. Any deduction depends on confirmed entitlement, approved tax treatment and settlement review. This notice does not confirm payment to the insurer.</footer>`
     : '<footer>This receipt acknowledges funds received. It does not confirm insurance cover.</footer>'
 }
 </body></html>`;
}
