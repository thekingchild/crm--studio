import { printStyle } from './print-style.js';
import { createLocalization, type RegionalSettings, type CustomerStatementDto, type PaperSize } from '@crm-studio/shared';
import { isSafePdfImageSrc } from './engagement-templates.js';
import { escapeHtml, safeCssHexColor } from './studio-minimal.js';
import { getPaperDimensions, type PdfOfflinePaymentAccount } from './templates.js';

export interface PdfCustomerStatementRenderInput {
  statement: CustomerStatementDto;
  regional?: RegionalSettings;
  paperSize?: PaperSize;
  workspace: {
    name: string;
    brandColor: string;
    logoUrl?: string | null;
    companyAddress?: string;
    taxId?: string;
    bankDetails?: string;
    footerText?: string;
  };
  customer: {
    companyName: string;
    email?: string;
    phone?: string;
    taxId?: string;
    billingAddress?: Record<string, string>;
  };
  offlinePaymentAccounts?: PdfOfflinePaymentAccount[];
}

function formatAddress(addr?: Record<string, string>): string {
  if (!addr) return '';
  return [addr.street, addr.city, addr.state, addr.postalCode, addr.country].filter(Boolean).join(', ');
}

function renderLogo(logoUrl: string | null | undefined, workspaceName: string, accent: string): string {
  if (logoUrl && isSafePdfImageSrc(logoUrl)) {
    return `<div style="margin-bottom:10px;"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(workspaceName)}" style="max-height:50px;max-width:200px;object-fit:contain;display:block;" /></div>`;
  }
  const initials =
    workspaceName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => w[0]?.toUpperCase() ?? '')
      .join('') || 'CR';
  return `<div style="width:40px;height:40px;border-radius:9px;background:${escapeHtml(accent)};color:#fff;font-weight:800;font-size:15px;display:inline-flex;align-items:center;justify-content:center;margin-bottom:10px;">${escapeHtml(initials)}</div>`;
}

export function renderCustomerStatementHtml(input: PdfCustomerStatementRenderInput): string {
  const { statement: st, workspace, customer } = input;
  const { locale, t, money, date, day } = createLocalization(input.regional);
  const display = (iso: string) => (input.regional ? date(iso) : iso);
  const label = (text: string) => escapeHtml(t(text));
  // Staff summaries show amounts by category, matching the on-screen statement.
  const deduction = (minor: number) => escapeHtml(money(input.regional ? minor : -minor, st.currency));
  const safeAccent = safeCssHexColor(workspace.brandColor);
  const accent = safeAccent;
  const dims = getPaperDimensions(input.paperSize ?? 'A4');
  const custAddr = formatAddress(customer.billingAddress);

  const ledgerRows =
    st.entries.length > 0
      ? st.entries
          .map(e => {
            const kindLabel =
              e.kind === 'invoice'
                ? 'Invoice'
                : e.kind === 'payment'
                  ? 'Payment'
                  : e.kind === 'credit_note'
                    ? 'Credit Note'
                    : e.kind === 'payment_refund'
                      ? 'Payment Refund'
                      : 'Credit Refund';
            const kindBg =
              e.kind === 'invoice'
                ? '#eef2ff;color:#3730a3'
                : e.kind === 'payment'
                  ? '#ecfdf5;color:#047857'
                  : e.kind === 'credit_note'
                    ? '#fffbeb;color:#b45309'
                    : '#fef2f2;color:#b91c1c';
            return `<tr>
              <td class="num">${escapeHtml(display(e.date))}</td>
              <td><span class="kind-pill" style="background:${kindBg}">${label(kindLabel)}</span></td>
              <td class="mono">${escapeHtml(e.reference)}</td>
              <td>${escapeHtml(e.description)}${e.dueDate ? ` <span class="muted">(${label('Due')} ${escapeHtml(display(e.dueDate))})</span>` : ''}</td>
              <td class="num">${e.debitMinor > 0 ? escapeHtml(money(e.debitMinor, st.currency)) : '—'}</td>
              <td class="num" style="color:${e.creditMinor > 0 ? '#047857' : '#64748b'};">${e.creditMinor > 0 ? escapeHtml(money(input.regional ? -e.creditMinor : e.creditMinor, st.currency)) : '—'}</td>
              <td class="num strong">${escapeHtml(money(e.runningBalanceMinor, st.currency))}</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="7" class="empty">${label('No transactions recorded in the selected statement period.')}</td></tr>`;

  const bankHtml =
    input.offlinePaymentAccounts && input.offlinePaymentAccounts.length > 0
      ? input.offlinePaymentAccounts
          .map(
            acc => `<div style="margin-top:6px;">
              <strong>${escapeHtml(acc.name)}</strong>${acc.bankName ? ` · ${escapeHtml(acc.bankName)}` : ''}
              ${acc.accountName || acc.accountNumber ? `<div class="muted">${escapeHtml(acc.accountName ?? '')} ${acc.accountNumber ? `— <span class="mono">${escapeHtml(acc.accountNumber)}</span>` : ''}${acc.routingCode ? ` (${escapeHtml(acc.routingCode)})` : ''}</div>` : ''}
            </div>`,
          )
          .join('')
      : workspace.bankDetails
        ? `<pre style="margin:4px 0 0;font-family:inherit;white-space:pre-wrap;color:#334155;">${escapeHtml(workspace.bankDetails)}</pre>`
        : '';

  return `<!doctype html>
<html lang="${input.regional ? locale : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${label('Statement of Account')} — ${escapeHtml(customer.companyName)} (${escapeHtml(st.currency)})</title>
  <script src="/api/v1/public/print-toolbar.js" defer></script>
  <style>
    @page { size: ${dims.cssSize}; margin: 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; background: #eef2f6; font-size: 12px; line-height: 1.5; font-variant-numeric: tabular-nums; }
    @media screen {
      body { padding: 20px 14px 56px; }
      .toolbar { max-width: 860px; margin: 0 auto 14px; padding: 10px 16px; background: #fff; border: 1px solid #dbe2ea; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
      .tb-btn { background: ${safeAccent}; color: #fff; border: none; border-radius: 7px; padding: 8px 15px; font-weight: 600; font-size: 12.5px; cursor: pointer; }
      .sheet { max-width: 860px; margin: 0 auto; background: #fff; border-radius: 12px; border: 1px solid #dbe2ea; box-shadow: 0 12px 30px rgba(15,23,42,0.08); overflow: hidden; }
      .doc { padding: 32px 36px 28px; }
    }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none !important; }
      .sheet { border: none; box-shadow: none; max-width: none; }
      .doc { padding: 0; }
    }
    .hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; border-bottom: 2px solid ${safeAccent}; padding-bottom: 16px; }
    .muted { color: #64748b; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; }
    .num { text-align: right; white-space: nowrap; }
    .strong { font-weight: 700; color: #0f172a; }
    .meta-grid { display: flex; justify-content: space-between; gap: 20px; margin-top: 18px; }
    .label { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; font-weight: 700; margin-bottom: 4px; }
    .summary-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 18px; }
    .kpi { border: 1px solid #e2e8f0; background: #f8fafc; border-radius: 8px; padding: 10px 12px; }
    .kpi.accent { background: #0f172a; border-color: #0f172a; color: #fff; }
    .kpi .kl { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; font-weight: 700; }
    .kpi.accent .kl { color: #94a3b8; }
    .kpi .kv { font-size: 14px; font-weight: 800; margin-top: 3px; }
    .aging-strip { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; margin-top: 12px; padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 8px; background: #fff; }
    .aging-strip .al { font-size: 9.5px; text-transform: uppercase; color: #64748b; }
    .aging-strip .av { font-size: 12.5px; font-weight: 700; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; }
    th { text-align: left; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; background: #f1f5f9; padding: 9px 8px; border-bottom: 1px solid #cbd5e1; }
    th.num { white-space: normal; text-align: right; }
    td { padding: 8px; border-bottom: 1px solid #eef2f6; vertical-align: top; font-size: 11.5px; }
    .doc, td, th { overflow-wrap: anywhere; }
    td.num { text-align: right; white-space: normal; }
    tr:nth-child(even) td { background: #fafafa; }
    .empty { text-align: center; color: #64748b; padding: 22px; }
    .kind-pill { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; }
    .bank-box { margin-top: 18px; padding: 12px 14px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; font-size: 11.5px; }
    .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 10.5px; color: #64748b; display: flex; justify-content: space-between; }
  ${printStyle(accent)}</style>
</head>
<body>
  <div class="toolbar">
    <div>
      <strong>${label('Statement of Account')}</strong>
      <span class="muted"> · ${escapeHtml(customer.companyName)} (${escapeHtml(display(st.fromDate))} → ${escapeHtml(display(st.toDate))})</span>
    </div>
    <button type="button" class="tb-btn" data-print-trigger="1">${label('Print / Save PDF')}</button>
  </div>
  <div class="sheet">
    <div class="doc">
      <div class="hdr">
        <div>
          ${renderLogo(workspace.logoUrl, workspace.name, accent)}
          <div style="font-size:16px;font-weight:700;">${escapeHtml(workspace.name)}</div>
          ${workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;max-width:300px;font-size:11px;">${escapeHtml(workspace.companyAddress)}</div>` : ''}
          ${workspace.taxId ? `<div class="muted" style="font-size:11px;">${label('Tax ID')}: ${escapeHtml(workspace.taxId)}</div>` : ''}
        </div>
        <div style="text-align:right;">
          <div style="font-size:21px;font-weight:800;letter-spacing:-0.02em;color:${safeAccent};">${label('STATEMENT OF ACCOUNT')}</div>
          <div class="muted" style="margin-top:4px;">${label('Period')}: <strong>${escapeHtml(display(st.fromDate))}</strong> ${label('to')} <strong>${escapeHtml(display(st.toDate))}</strong></div>
          <div class="muted">${label('Currency')}: <strong>${escapeHtml(st.currency)}</strong></div>
        </div>
      </div>

      <div class="meta-grid">
        <div>
          <div class="label">${label('Statement For')}</div>
          <div style="font-size:14px;font-weight:700;">${escapeHtml(customer.companyName)}</div>
          ${customer.email ? `<div class="muted">${escapeHtml(customer.email)}</div>` : ''}
          ${customer.phone ? `<div class="muted">${escapeHtml(customer.phone)}</div>` : ''}
          ${custAddr ? `<div class="muted">${escapeHtml(custAddr)}</div>` : ''}
          ${customer.taxId ? `<div class="muted">${label('Tax ID')}: ${escapeHtml(customer.taxId)}</div>` : ''}
        </div>
        <div style="text-align:right;">
          <div class="label">${label('Closing Balance')}</div>
          <div style="font-size:22px;font-weight:800;color:${st.closingBalanceMinor > 0 ? '#0f172a' : '#047857'};">
            ${escapeHtml(money(st.closingBalanceMinor, st.currency))}
          </div>
          <div class="muted" style="font-size:11px;">${label('Generated')} ${escapeHtml(input.regional ? date(day(new Date(st.generatedAt))) : st.generatedAt.slice(0, 10))}</div>
        </div>
      </div>

      <div class="summary-strip">
        <div class="kpi"><div class="kl">${label('Opening Balance')}</div><div class="kv">${escapeHtml(money(st.openingBalanceMinor, st.currency))}</div></div>
        <div class="kpi"><div class="kl">${label('Invoiced')}</div><div class="kv">${escapeHtml(money(st.invoicedMinor, st.currency))}</div></div>
        <div class="kpi"><div class="kl">${label('Payments')}</div><div class="kv" style="color:#047857;">${deduction(st.paidMinor ?? st.paymentsMinor)}</div></div>
        <div class="kpi"><div class="kl">${label('Credits Issued')}</div><div class="kv" style="color:#b45309;">${deduction(st.creditsIssuedMinor)}</div></div>
        <div class="kpi"><div class="kl">${label('Refunds')}</div><div class="kv">${escapeHtml(money(st.totalRefundedMinor ?? st.refundsMinor, st.currency))}</div></div>
        <div class="kpi accent"><div class="kl">${label('Closing Balance')}</div><div class="kv">${escapeHtml(money(st.closingBalanceMinor, st.currency))}</div></div>
      </div>

      <p class="muted">${label('Outstanding invoices')} ${escapeHtml(money(st.aging.totalOutstandingMinor, st.currency))} · ${label('Pending payments')} ${escapeHtml(money(st.pendingMinor ?? 0, st.currency))} ${label('(excluded from balance)')}</p>
      <div class="aging-strip">
        <div><div class="al">${label('Current (Not Due)')}</div><div class="av">${escapeHtml(money(st.aging.currentMinor, st.currency))}</div></div>
        <div><div class="al">${label('1 – 30 Days Past Due')}</div><div class="av">${escapeHtml(money(st.aging.days1To30Minor, st.currency))}</div></div>
        <div><div class="al">${label('31 – 60 Days Past Due')}</div><div class="av">${escapeHtml(money(st.aging.days31To60Minor, st.currency))}</div></div>
        <div><div class="al">${label('61 – 90 Days Past Due')}</div><div class="av">${escapeHtml(money(st.aging.days61To90Minor, st.currency))}</div></div>
        <div><div class="al">${label('90+ Days Past Due')}</div><div class="av" style="color:${st.aging.over90DaysMinor > 0 ? '#b91c1c' : '#0f172a'};">${escapeHtml(money(st.aging.over90DaysMinor, st.currency))}</div></div>
      </div>

      <table>
        <thead>
          <tr>
            <th style="width:92px;">${label('Date')}</th>
            <th style="width:88px;">${label('Type')}</th>
            <th style="width:105px;">${label('Reference')}</th>
            <th>${label('Details')}</th>
            <th class="num" style="width:104px;">${label('Charges')}</th>
            <th class="num" style="width:104px;">${label('Payments / Credits')}</th>
            <th class="num" style="width:112px;">${label('Balance')}</th>
          </tr>
        </thead>
        <tbody>
          ${ledgerRows}
        </tbody>
      </table>

      ${bankHtml ? `<div class="bank-box"><div class="label" style="margin-bottom:4px;">${label('Remittance & Payment Details')}</div>${bankHtml}</div>` : ''}

      <div class="footer">
        <span>${escapeHtml(workspace.footerText || t('Thank you for your business.'))}</span>
        <span>${escapeHtml(workspace.name)}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}
