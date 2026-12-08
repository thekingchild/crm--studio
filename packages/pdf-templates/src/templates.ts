import { formatMoney, type PaperSize, type PaymentScheduleItemDto, type PdfTemplateKey, type TaxBreakdownEntry } from '@crm-studio/shared';
import { renderQrCodeSvg } from './qr.js';
import { escapeHtml } from './studio-minimal.js';

export interface PdfLineItem {
  name: string;
  description?: string;
  quantity: number;
  unit: string;
  unitPriceMinor: number;
  discountBps?: number;
  lineSubtotalMinor: number;
  lineTaxMinor: number;
  lineTotalMinor: number;
  isOptional?: boolean;
  isSelected?: boolean;
  taxes?: Array<{ name: string; rateBps: number; isWithholding?: boolean }>;
}

export interface PdfOfflinePaymentAccount {
  name: string;
  methodType: string;
  currency: string;
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  routingCode?: string;
  instructions?: string;
}

export interface PdfDocumentRenderInput {
  templateKey: PdfTemplateKey;
  paperSize?: PaperSize;
  documentKind: 'INVOICE' | 'ESTIMATE' | 'CREDIT NOTE';
  documentNumber: string;
  status: string;
  watermark?: string | null;
  issueDate: string;
  secondaryDateLabel?: string;
  secondaryDateValue?: string;
  referenceLabel?: string;
  referenceValue?: string;
  currency: string;
  publicUrl?: string;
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
  items: PdfLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  amountPaidMinor?: number;
  creditsAppliedMinor?: number;
  balanceDueMinor?: number;
  remainingMinor?: number;
  taxBreakdown: TaxBreakdownEntry[];
  paymentSchedule?: PaymentScheduleItemDto[];
  offlinePaymentAccounts?: PdfOfflinePaymentAccount[];
  notes?: string;
  terms?: string;
  signature?: {
    name: string;
    email?: string;
    signedAt: string;
    signatureData: string;
  } | null;
}

export function getPaperDimensions(paperSize: PaperSize = 'A4'): { paperWidth: string; paperHeight: string; cssSize: string } {
  if (paperSize === 'Letter') {
    return { paperWidth: '8.5', paperHeight: '11', cssSize: 'Letter' };
  }
  return { paperWidth: '8.27', paperHeight: '11.69', cssSize: 'A4' };
}

export function resolveWatermark(status: string): string | null {
  const map: Record<string, string> = {
    draft: 'DRAFT',
    paid: 'PAID',
    overdue: 'OVERDUE',
    void: 'VOID',
    accepted: 'ACCEPTED',
    declined: 'DECLINED',
    closed: 'CLOSED',
  };
  return map[status.toLowerCase()] ?? null;
}

function formatAddress(addr?: Record<string, string>): string {
  if (!addr) return '';
  return [addr.street, addr.city, addr.state, addr.postalCode, addr.country].filter(Boolean).join(', ');
}

function buildItemsRowsHtml(input: PdfDocumentRenderInput, compact: boolean): string {
  return input.items
    .map(item => {
      const taxBadges = (item.taxes ?? []).map(t => `<span class="tax-pill">${escapeHtml(t.name)}</span>`).join(' ');
      const optLabel = item.isOptional ? `<span class="opt-pill">${item.isSelected === false ? 'Optional · Excluded' : 'Optional · Selected'}</span>` : '';
      const rowClass = item.isSelected === false ? ' class="row-excluded"' : '';
      return `<tr${rowClass}>
        <td>
          <div class="item-name">${escapeHtml(item.name)} ${optLabel}</div>
          ${item.description ? `<div class="item-desc">${escapeHtml(item.description)}</div>` : ''}
          ${taxBadges ? `<div class="item-taxes">${taxBadges}</div>` : ''}
        </td>
        <td class="num">${item.quantity} ${escapeHtml(item.unit)}</td>
        <td class="num">${escapeHtml(formatMoney(item.unitPriceMinor, input.currency))}</td>
        ${!compact ? `<td class="num">${item.discountBps ? `${(item.discountBps / 100).toFixed(1)}%` : '—'}</td>` : ''}
        <td class="num strong">${escapeHtml(formatMoney(item.lineSubtotalMinor, input.currency))}</td>
      </tr>`;
    })
    .join('');
}

function buildTotalsHtml(input: PdfDocumentRenderInput): string {
  const rows: string[] = [`<div class="tot-row"><span>Subtotal</span><span>${escapeHtml(formatMoney(input.subtotalMinor, input.currency))}</span></div>`];
  if (input.discountMinor > 0) {
    rows.push(`<div class="tot-row"><span>Discount</span><span>-${escapeHtml(formatMoney(input.discountMinor, input.currency))}</span></div>`);
  }
  for (const tb of input.taxBreakdown) {
    const label = `${tb.name}${tb.isCompound ? ' (Compound)' : ''}${tb.isWithholding ? ' (WHT)' : ''}`;
    rows.push(`<div class="tot-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(formatMoney(tb.amountMinor, input.currency))}</span></div>`);
  }
  if (input.adjustmentMinor !== 0) {
    rows.push(`<div class="tot-row"><span>Adjustment</span><span>${escapeHtml(formatMoney(input.adjustmentMinor, input.currency))}</span></div>`);
  }
  rows.push(`<div class="tot-row grand"><span>Total</span><span>${escapeHtml(formatMoney(input.totalMinor, input.currency))}</span></div>`);

  if (input.documentKind === 'INVOICE') {
    if ((input.amountPaidMinor ?? 0) > 0) {
      rows.push(`<div class="tot-row"><span>Amount Paid</span><span>-${escapeHtml(formatMoney(input.amountPaidMinor ?? 0, input.currency))}</span></div>`);
    }
    if ((input.creditsAppliedMinor ?? 0) > 0) {
      rows.push(
        `<div class="tot-row"><span>Credits Applied</span><span>-${escapeHtml(formatMoney(input.creditsAppliedMinor ?? 0, input.currency))}</span></div>`,
      );
    }
    rows.push(
      `<div class="tot-row due"><span>Balance Due</span><span>${escapeHtml(formatMoney(input.balanceDueMinor ?? input.totalMinor, input.currency))}</span></div>`,
    );
  } else if (input.documentKind === 'CREDIT NOTE') {
    rows.push(
      `<div class="tot-row due"><span>Remaining Credit</span><span>${escapeHtml(formatMoney(input.remainingMinor ?? input.totalMinor, input.currency))}</span></div>`,
    );
  }

  return rows.join('');
}

function getTemplateCss(templateKey: PdfTemplateKey, accent: string, cssSize: string): string {
  const base = `
    @page { size: ${cssSize}; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Noto Sans', 'DejaVu Sans', 'Liberation Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #1d1c1a;
      background: #ffffff;
      font-size: ${templateKey === 'compact' ? '11px' : '12.2px'};
      line-height: 1.48;
      position: relative;
    }
    .watermark {
      position: fixed;
      top: 44%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-30deg);
      font-size: 74px;
      font-weight: 800;
      letter-spacing: 0.16em;
      color: rgba(29, 28, 26, 0.06);
      pointer-events: none;
      text-transform: uppercase;
      z-index: 0;
    }
    .doc { position: relative; z-index: 1; }
    .logo { max-height: 38px; max-width: 170px; object-fit: contain; margin-bottom: 6px; }
    .meta-grid { display: flex; justify-content: space-between; gap: 20px; margin-top: 18px; }
    .meta-col { flex: 1; }
    .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #706d67; font-weight: 600; margin-bottom: 4px; }
    .muted { color: #67635d; }
    .status-pill {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      background: #f1efea;
      color: #3a3733;
    }
    table.items { width: 100%; border-collapse: collapse; margin-top: 20px; }
    table.items th {
      text-align: left;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: #67635d;
      padding: ${templateKey === 'compact' ? '6px 6px' : '9px 8px'};
      border-bottom: 1.5px solid #e4e1d9;
    }
    table.items td {
      padding: ${templateKey === 'compact' ? '6px 6px' : '10px 8px'};
      border-bottom: 1px solid #efede7;
      vertical-align: top;
    }
    table.items th.num, table.items td.num { text-align: right; white-space: nowrap; }
    .strong { font-weight: 600; }
    .item-name { font-weight: 600; color: #1d1c1a; }
    .item-desc { font-size: 11px; color: #67635d; margin-top: 2px; white-space: pre-line; }
    .item-taxes { margin-top: 3px; }
    .tax-pill, .opt-pill {
      display: inline-block;
      font-size: 9.5px;
      padding: 1px 6px;
      border-radius: 4px;
      background: #f4f2ed;
      color: #55524c;
      margin-right: 4px;
    }
    .row-excluded { opacity: 0.45; text-decoration: line-through; }
    .summary-wrap { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; margin-top: 20px; }
    .left-box { flex: 1.2; }
    .totals { width: 270px; }
    .tot-row { display: flex; justify-content: space-between; padding: 5px 0; font-size: 12px; color: #403d38; }
    .tot-row.grand { border-top: 1.5px solid #dedad1; margin-top: 4px; padding-top: 8px; font-weight: 700; font-size: 13.5px; color: #1d1c1a; }
    .tot-row.due {
      margin-top: 6px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #f7f6f2;
      border-left: 3px solid ${escapeHtml(accent)};
      font-weight: 700;
      font-size: 14px;
      color: #1d1c1a;
    }
    .bank-box, .notes-box, .sig-box, .sched-box {
      margin-top: 14px;
      padding: 10px 12px;
      border: 1px solid #e6e3db;
      border-radius: 6px;
      background: #faf9f6;
      font-size: 11.2px;
    }
    .bank-box pre { margin: 4px 0 0; font-family: inherit; white-space: pre-wrap; color: #3d3a35; }
    .qr-card {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding: 8px 10px;
      border: 1px solid #e6e3db;
      border-radius: 6px;
      background: #ffffff;
    }
    .qr-text { font-size: 10.5px; color: #5c5852; word-break: break-all; }
    .footer {
      margin-top: 26px;
      padding-top: 10px;
      border-top: 1px solid #e9e6de;
      font-size: 10.5px;
      color: #79756e;
      display: flex;
      justify-content: space-between;
    }
  `;

  if (templateKey === 'bold_brand') {
    return (
      base +
      `
      .header {
        background: ${escapeHtml(accent)};
        color: #ffffff;
        padding: 20px 22px;
        border-radius: 8px;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
      }
      .header .muted, .header .label { color: rgba(255,255,255,0.82); }
      .header .doc-title { font-size: 24px; font-weight: 800; letter-spacing: 0.04em; }
      .header .status-pill { background: rgba(255,255,255,0.2); color: #ffffff; }
      table.items th { background: #f6f5f1; color: #1d1c1a; }
      .tot-row.due { background: ${escapeHtml(accent)}; color: #ffffff; border-left: none; }
    `
    );
  }

  if (templateKey === 'executive_classic') {
    return (
      base +
      `
      body { font-family: Georgia, 'Liberation Serif', 'DejaVu Serif', serif; }
      table.items, .tot-row, .label, .status-pill { font-family: 'Noto Sans', 'DejaVu Sans', Arial, sans-serif; }
      .header {
        border-top: 4px solid ${escapeHtml(accent)};
        border-bottom: 1.5px solid #1d1c1a;
        padding: 14px 0;
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
      }
      .header .doc-title { font-size: 24px; font-weight: 700; letter-spacing: 0.08em; color: #1d1c1a; }
      .meta-col { border: 1px solid #e4e1d9; padding: 10px 12px; border-radius: 4px; }
    `
    );
  }

  if (templateKey === 'compact') {
    return (
      base +
      `
      .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        border-bottom: 2px solid ${escapeHtml(accent)};
        padding-bottom: 10px;
      }
      .header .doc-title { font-size: 18px; font-weight: 700; color: ${escapeHtml(accent)}; }
      .meta-grid { margin-top: 12px; }
      table.items { margin-top: 12px; }
    `
    );
  }

  // studio_minimal (default)
  return (
    base +
    `
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      padding-bottom: 16px;
      border-bottom: 1px solid #e8e5dd;
    }
    .header .doc-title { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; color: ${escapeHtml(accent)}; }
  `
  );
}

export function renderBillingDocumentHtml(input: PdfDocumentRenderInput): string {
  const accent = input.workspace.brandColor || '#4b5bd6';
  const paper = getPaperDimensions(input.paperSize);
  const watermark = input.watermark === undefined ? resolveWatermark(input.status) : input.watermark;
  const compact = input.templateKey === 'compact';
  const custAddr = formatAddress(input.customer.billingAddress);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 76, '#1d1c1a') : '';

  const paymentScheduleHtml =
    input.paymentSchedule && input.paymentSchedule.length > 0
      ? `<div class="sched-box">
          <div class="label">Payment Schedule</div>
          ${input.paymentSchedule
            .map(
              s =>
                `<div class="tot-row"><span>${escapeHtml(s.label)} · Due ${escapeHtml(s.dueDate)} (${escapeHtml(s.status ?? 'pending')})</span><strong>${escapeHtml(formatMoney(s.amountMinor, input.currency))}</strong></div>`,
            )
            .join('')}
        </div>`
      : '';

  const offlineAccountsHtml =
    input.offlinePaymentAccounts && input.offlinePaymentAccounts.length > 0
      ? `<div class="bank-box">
          <div class="label">Offline Payment Instructions (${escapeHtml(input.currency)})</div>
          ${input.offlinePaymentAccounts
            .map(acc => {
              const details = [
                acc.bankName ? `Bank: ${acc.bankName}` : '',
                acc.accountName ? `Account Name: ${acc.accountName}` : '',
                acc.accountNumber ? `Account / ID: ${acc.accountNumber}` : '',
                acc.routingCode ? `Routing / SWIFT / IBAN: ${acc.routingCode}` : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #e6e3db">
                <div><strong>${escapeHtml(acc.name)}</strong> <span class="muted">(${escapeHtml(acc.methodType.replace('_', ' '))})</span></div>
                ${details ? `<div style="margin-top:2px">${escapeHtml(details)}</div>` : ''}
                ${acc.instructions ? `<div class="muted" style="margin-top:2px;white-space:pre-line">${escapeHtml(acc.instructions)}</div>` : ''}
              </div>`;
            })
            .join('')}
        </div>`
      : '';

  const signatureHtml = input.signature
    ? `<div class="sig-box">
        <div class="label">Client Acceptance & E-Signature</div>
        <div><strong>${escapeHtml(input.signature.name)}</strong> ${input.signature.email ? `(${escapeHtml(input.signature.email)})` : ''}</div>
        <div class="muted" style="margin-top:2px">Signed at ${escapeHtml(input.signature.signedAt)}</div>
        <div style="margin-top:6px;font-style:italic;font-size:15px;color:${escapeHtml(accent)}">${escapeHtml(input.signature.signatureData)}</div>
      </div>`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(input.documentKind)} ${escapeHtml(input.documentNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize)}</style>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="doc">
      <div class="header">
        <div>
          ${input.workspace.logoUrl ? `<img class="logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" />` : ''}
          <div style="font-size:16px;font-weight:700">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div style="text-align:right">
          <div class="doc-title">${escapeHtml(input.documentKind)}</div>
          <div style="font-size:14px;font-weight:600;margin-top:2px">${escapeHtml(input.documentNumber)}</div>
          <div style="margin-top:6px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
        </div>
      </div>

      <div class="meta-grid">
        <div class="meta-col">
          <div class="label">Bill To</div>
          <div style="font-weight:700;font-size:13.5px">${escapeHtml(input.customer.companyName)}</div>
          ${custAddr ? `<div class="muted">${escapeHtml(custAddr)}</div>` : ''}
          ${input.customer.email ? `<div class="muted">${escapeHtml(input.customer.email)}</div>` : ''}
          ${input.customer.phone ? `<div class="muted">${escapeHtml(input.customer.phone)}</div>` : ''}
          ${input.customer.taxId ? `<div class="muted">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
        </div>
        <div class="meta-col" style="text-align:right">
          <div class="label">Document Details</div>
          <div><span class="muted">Issue Date:</span> <strong>${escapeHtml(input.issueDate)}</strong></div>
          ${
            input.secondaryDateLabel && input.secondaryDateValue
              ? `<div><span class="muted">${escapeHtml(input.secondaryDateLabel)}:</span> <strong>${escapeHtml(input.secondaryDateValue)}</strong></div>`
              : ''
          }
          ${
            input.referenceLabel && input.referenceValue
              ? `<div><span class="muted">${escapeHtml(input.referenceLabel)}:</span> <strong>${escapeHtml(input.referenceValue)}</strong></div>`
              : ''
          }
          <div><span class="muted">Currency:</span> <strong>${escapeHtml(input.currency)}</strong></div>
        </div>
      </div>

      <table class="items">
        <thead>
          <tr>
            <th>Item &amp; Description</th>
            <th class="num">Qty</th>
            <th class="num">Unit Price</th>
            ${!compact ? '<th class="num">Discount</th>' : ''}
            <th class="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${buildItemsRowsHtml(input, compact)}
        </tbody>
      </table>

      <div class="summary-wrap">
        <div class="left-box">
          ${offlineAccountsHtml}
          ${
            input.workspace.bankDetails && !(input.offlinePaymentAccounts && input.offlinePaymentAccounts.length > 0)
              ? `<div class="bank-box">
                  <div class="label">Bank Transfer / Payment Details</div>
                  <pre>${escapeHtml(input.workspace.bankDetails)}</pre>
                </div>`
              : ''
          }
          ${paymentScheduleHtml}
          ${
            input.publicUrl
              ? `<div class="qr-card">
                  <div>${qrSvg}</div>
                  <div class="qr-text">
                    <div class="label" style="margin-bottom:2px">View Online</div>
                    <div>Scan to view live document, download PDF, or take action:</div>
                    <div style="margin-top:2px;font-weight:600;color:#1d1c1a">${escapeHtml(input.publicUrl)}</div>
                  </div>
                </div>`
              : ''
          }
        </div>
        <div class="totals">${buildTotalsHtml(input)}</div>
      </div>

      ${input.notes ? `<div class="notes-box"><div class="label">Notes</div><div style="white-space:pre-line">${escapeHtml(input.notes)}</div></div>` : ''}
      ${
        input.terms
          ? `<div class="notes-box"><div class="label">Terms &amp; Conditions</div><div style="white-space:pre-line">${escapeHtml(input.terms)}</div></div>`
          : ''
      }
      ${signatureHtml}

      <div class="footer">
        <span>${escapeHtml(input.workspace.footerText || 'Thank you for your business.')}</span>
        <span>${escapeHtml(input.workspace.name)} · ${escapeHtml(input.documentNumber)}</span>
      </div>
    </div>
  </body>
</html>`;
}

export interface PdfPaymentReceiptRenderInput {
  templateKey: PdfTemplateKey;
  paperSize?: PaperSize;
  receiptNumber: string;
  invoiceNumber: string;
  status: string;
  paymentDate: string;
  currency: string;
  amountMinor: number;
  refundedMinor?: number;
  invoiceTotalMinor: number;
  invoiceBalanceDueMinor: number;
  provider: string;
  method: string;
  reference: string;
  providerTransactionId?: string | null;
  payerName?: string;
  payerEmail?: string;
  notes?: string;
  publicUrl?: string;
  workspace: {
    name: string;
    brandColor: string;
    logoUrl?: string | null;
    companyAddress?: string;
    taxId?: string;
    footerText?: string;
  };
  customer: {
    companyName: string;
    email?: string;
    phone?: string;
    taxId?: string;
    billingAddress?: Record<string, string>;
  };
}

export function renderPaymentReceiptHtml(input: PdfPaymentReceiptRenderInput): string {
  const accent = input.workspace.brandColor || '#4b5bd6';
  const paper = getPaperDimensions(input.paperSize);
  const watermark =
    input.status === 'refunded' ? 'REFUNDED' : input.status === 'partially_refunded' ? 'PARTIAL REFUND' : input.status === 'succeeded' ? 'PAID' : null;
  const custAddr = formatAddress(input.customer.billingAddress);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 76, '#1d1c1a') : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>PAYMENT RECEIPT ${escapeHtml(input.receiptNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize)}</style>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="doc">
      <div class="header">
        <div>
          ${input.workspace.logoUrl ? `<img class="logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" />` : ''}
          <div style="font-size:16px;font-weight:700">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div style="text-align:right">
          <div class="doc-title">PAYMENT RECEIPT</div>
          <div style="font-size:14px;font-weight:600;margin-top:2px">${escapeHtml(input.receiptNumber)}</div>
          <div style="margin-top:6px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
        </div>
      </div>

      <div class="meta-grid">
        <div class="meta-col">
          <div class="label">Received From</div>
          <div style="font-weight:700;font-size:13.5px">${escapeHtml(input.customer.companyName)}</div>
          ${input.payerName && input.payerName !== input.customer.companyName ? `<div>Payer: ${escapeHtml(input.payerName)}</div>` : ''}
          ${custAddr ? `<div class="muted">${escapeHtml(custAddr)}</div>` : ''}
          ${input.payerEmail || input.customer.email ? `<div class="muted">${escapeHtml(input.payerEmail || input.customer.email || '')}</div>` : ''}
          ${input.customer.taxId ? `<div class="muted">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
        </div>
        <div class="meta-col" style="text-align:right">
          <div class="label">Payment Details</div>
          <div><span class="muted">Payment Date:</span> <strong>${escapeHtml(input.paymentDate)}</strong></div>
          <div><span class="muted">Invoice #:</span> <strong>${escapeHtml(input.invoiceNumber)}</strong></div>
          <div><span class="muted">Method:</span> <strong>${escapeHtml(input.method.replace('_', ' '))} (${escapeHtml(input.provider)})</strong></div>
          <div><span class="muted">Reference:</span> <strong>${escapeHtml(input.reference)}</strong></div>
          ${input.providerTransactionId ? `<div><span class="muted">Gateway TXN:</span> <strong>${escapeHtml(input.providerTransactionId)}</strong></div>` : ''}
        </div>
      </div>

      <table class="items">
        <thead>
          <tr>
            <th>Description</th>
            <th class="num">Invoice Total</th>
            <th class="num">Amount Received</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <div class="item-name">Payment for Invoice ${escapeHtml(input.invoiceNumber)}</div>
              <div class="item-desc">Settled via ${escapeHtml(input.method.replace('_', ' '))} · Ref ${escapeHtml(input.reference)}</div>
            </td>
            <td class="num">${escapeHtml(formatMoney(input.invoiceTotalMinor, input.currency))}</td>
            <td class="num strong">${escapeHtml(formatMoney(input.amountMinor, input.currency))}</td>
          </tr>
        </tbody>
      </table>

      <div class="summary-wrap">
        <div class="left-box">
          ${
            input.publicUrl
              ? `<div class="qr-card">
                  <div>${qrSvg}</div>
                  <div class="qr-text">
                    <div class="label" style="margin-bottom:2px">Invoice & Receipt Online</div>
                    <div>Scan to view live invoice status and payment history:</div>
                    <div style="margin-top:2px;font-weight:600;color:#1d1c1a">${escapeHtml(input.publicUrl)}</div>
                  </div>
                </div>`
              : ''
          }
        </div>
        <div class="totals">
          <div class="tot-row grand"><span>Amount Paid</span><span>${escapeHtml(formatMoney(input.amountMinor, input.currency))}</span></div>
          ${
            (input.refundedMinor ?? 0) > 0
              ? `<div class="tot-row"><span>Amount Refunded</span><span>-${escapeHtml(formatMoney(input.refundedMinor ?? 0, input.currency))}</span></div>`
              : ''
          }
          <div class="tot-row due"><span>Invoice Balance Due</span><span>${escapeHtml(formatMoney(input.invoiceBalanceDueMinor, input.currency))}</span></div>
        </div>
      </div>

      ${input.notes ? `<div class="notes-box"><div class="label">Notes</div><div style="white-space:pre-line">${escapeHtml(input.notes)}</div></div>` : ''}

      <div class="footer">
        <span>${escapeHtml(input.workspace.footerText || 'Thank you for your payment.')}</span>
        <span>${escapeHtml(input.workspace.name)} · ${escapeHtml(input.receiptNumber)}</span>
      </div>
    </div>
  </body>
</html>`;
}
