import { z } from 'zod';
import { clientInstructionsSchema, formatMoney, type InsurancePolicy } from '@crm-studio/shared';
import { escapeHtmlText as escape } from '../lib/sanitize.js';

// Preserve issue-time branding and payment instructions with the document.
// Only this renderer sees the private account. Never replay raw HTML from a backup.
export const debitDetailsSchema = z.strictObject({
  template: z.literal(1),
  firm: z.string(),
  licence: z.string(),
  color: z.string(),
  bank: z.string(),
  instructions: clientInstructionsSchema,
});
export function debitHtml(policy: InsurancePolicy, brand: { firm: string; licence: string; color: string }, issued?: z.infer<typeof debitDetailsSchema>) {
  const note = issued ? policy.notes.at(-1) : undefined;
  const color = /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : '#4b5bd6';
  const field = (label: string, value: string) => `<div><small>${label}</small><strong>${escape(value)}</strong></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
 <style>
 body{font:14px/1.55 sans-serif;color:#18253b;overflow-wrap:anywhere;border-top:7px solid ${color};margin:12px}
 h1{font-size:32px;margin:30px 0 8px}h2{font-size:19px;margin:20px 0 0}
 section{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:20px 0;border-top:1px solid #dde2eb}
 small,strong{display:block;white-space:pre-wrap}small{color:#44536a}footer{break-inside:avoid;background:#f3f5f9;padding:18px;margin-top:20px}
 aside{font-weight:bold;color:#8c3310;padding:14px 0}p{white-space:pre-wrap}
 </style></head><body>
 <h2>${escape(brand.firm || 'Example brokerage')}</h2>${brand.licence ? 'Licence ' + escape(brand.licence) : ''}
 ${note ? '' : '<aside>Synthetic preview · Not valid for payment</aside>'}
 <h1>Premium debit note ${note ? escape(note.number) : ''}</h1>
 ${note ? `<p>Issued ${escape(note.issuedAt)} · Version ${note.version}${note.replaces ? ' · Replaces ' + escape(note.replaces) : ''}</p>` : ''}
 <section>${field('Insured', policy.customer)}${field('Insurer', policy.insurer)}
 ${field('Placement reference', policy.reference)}${field('Policy number', policy.policyNumber ?? 'Pending')}
 ${field('Insurance class', policy.agreement.insuranceClass)}${field('Cover period', policy.inception + ' – ' + policy.expiry)}</section>
 <small>Insured risk</small><p>${escape(policy.risk)}</p>
 <section>${field('Gross premium · NGN', formatMoney(policy.premiumMinor, 'NGN'))}${field('Payment due', policy.due)}</section>
 <footer>${issued ? `<small>Pay by transfer to the Client Bank</small><strong>${escape(issued.bank)} · ${escape(issued.instructions.accountName)} · ${escape(issued.instructions.accountNumber)}</strong>` : 'No payment instructions in preview.'}
 <p>This debit note does not confirm payment or cover.</p></footer>
 </body></html>`;
}
