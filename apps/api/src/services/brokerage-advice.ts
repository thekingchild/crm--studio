import { formatMoney, type TransferPlan } from '@crm-studio/shared';
import { escapeHtmlText as esc } from '../lib/sanitize.js';

export function adviceHtml(
  number: string,
  brand: { firm: string; licence: string; color: string },
  plan: TransferPlan,
  bank: { valueDate: string; reference: string },
) {
  const money = (n: number) => esc(formatMoney(n, 'NGN'));
  const color = /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : '#4b5bd6';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
 body{border-top:7px solid ${color};font:15px/1.55 sans-serif;color:#18253b;overflow-wrap:anywhere}
 h1{font-size:25px}h2{font-size:18px}section{padding:10px 0;border-bottom:1px solid #dde2eb;break-inside:avoid}
 header{background:#f3f5f9;padding:15px}strong{font-size:17px}
 </style></head><body><h2>${esc(brand.firm)}</h2>Licence ${esc(brand.licence)}
 <h1>Remittance advice ${esc(number)}</h1>
 <header>Insurer · ${esc(plan.insurer)}<br>Bank value date · ${esc(bank.valueDate)}<br>Bank reference · ${esc(bank.reference)}<br>
 <strong>Total remitted · ${money(plan.amountMinor)}</strong></header>
 ${plan.allocations
   .map(
     a => `<section><h2>${esc(a.reference)}</h2>
 Gross premium allocated · ${money(a.receivedMinor)}<br>
 Commission to date · ${money(a.feeMinor)} · VAT ${money(a.vatMinor)} (separate ${money(a.separateVatMinor)})<br>
 Withholding · ${money(a.withholdingMinor)} · Recorded deduction · ${money(a.deductionMinor)}<br>
 ${a.held ? 'Commission disputed · Included in this payment ' + money(a.disputedMinor) + '<br>' : ''}
 Previously remitted · ${money(a.previousMinor)}<br>
 <strong>Remitted now · ${money(a.amountMinor)}</strong><br>Remaining payable · ${money(a.remainingMinor)}</section>`,
   )
   .join('')}
 </body></html>`;
}
