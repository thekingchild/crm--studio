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

function statusPillTone(status: string): { bg: string; fg: string; border: string } {
  const s = status.toLowerCase();
  if (['paid', 'accepted', 'succeeded', 'invoiced', 'closed'].includes(s)) {
    return { bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
  }
  if (['overdue', 'void', 'declined', 'rejected', 'failed', 'refunded'].includes(s)) {
    return { bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
  }
  if (['sent', 'viewed', 'partially_paid', 'partially_applied', 'partially_refunded', 'pending_verification', 'open'].includes(s)) {
    return { bg: '#fffbeb', fg: '#b45309', border: '#fde68a' };
  }
  return { bg: '#f1f5f9', fg: '#475569', border: '#cbd5e1' };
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
        <td class="num">${item.quantity} <span class="unit">${escapeHtml(item.unit)}</span></td>
        <td class="num">${escapeHtml(formatMoney(item.unitPriceMinor, input.currency))}</td>
        ${!compact ? `<td class="num">${item.discountBps ? `${(item.discountBps / 100).toFixed(1)}%` : '—'}</td>` : ''}
        <td class="num strong">${escapeHtml(formatMoney(item.lineSubtotalMinor, input.currency))}</td>
      </tr>`;
    })
    .join('');
}

function buildTotalsHtml(input: PdfDocumentRenderInput): string {
  const rows: string[] = [
    `<div class="tot-row"><span>Subtotal</span><span class="num">${escapeHtml(formatMoney(input.subtotalMinor, input.currency))}</span></div>`,
  ];
  if (input.discountMinor > 0) {
    rows.push(`<div class="tot-row"><span>Discount</span><span class="num">-${escapeHtml(formatMoney(input.discountMinor, input.currency))}</span></div>`);
  }
  for (const tb of input.taxBreakdown) {
    const label = `${tb.name}${tb.isCompound ? ' (Compound)' : ''}${tb.isWithholding ? ' (WHT)' : ''}`;
    rows.push(
      `<div class="tot-row"><span>${escapeHtml(label)}</span><span class="num">${escapeHtml(formatMoney(tb.amountMinor, input.currency))}</span></div>`,
    );
  }
  if (input.adjustmentMinor !== 0) {
    rows.push(`<div class="tot-row"><span>Adjustment</span><span class="num">${escapeHtml(formatMoney(input.adjustmentMinor, input.currency))}</span></div>`);
  }
  rows.push(`<div class="tot-row grand"><span>Total</span><span class="num">${escapeHtml(formatMoney(input.totalMinor, input.currency))}</span></div>`);

  if (input.documentKind === 'INVOICE') {
    if ((input.amountPaidMinor ?? 0) > 0) {
      rows.push(
        `<div class="tot-row paid-row"><span>Amount Paid</span><span class="num">-${escapeHtml(formatMoney(input.amountPaidMinor ?? 0, input.currency))}</span></div>`,
      );
    }
    if ((input.creditsAppliedMinor ?? 0) > 0) {
      rows.push(
        `<div class="tot-row"><span>Credits Applied</span><span class="num">-${escapeHtml(formatMoney(input.creditsAppliedMinor ?? 0, input.currency))}</span></div>`,
      );
    }
    rows.push(
      `<div class="tot-row due"><span>Balance Due</span><span class="num">${escapeHtml(formatMoney(input.balanceDueMinor ?? input.totalMinor, input.currency))}</span></div>`,
    );
  } else if (input.documentKind === 'CREDIT NOTE') {
    rows.push(
      `<div class="tot-row due"><span>Remaining Credit</span><span class="num">${escapeHtml(formatMoney(input.remainingMinor ?? input.totalMinor, input.currency))}</span></div>`,
    );
  }

  return rows.join('');
}

function getTemplateCss(templateKey: PdfTemplateKey, accent: string, cssSize: string, status: string): string {
  const tone = statusPillTone(status);
  const base = `
    @page { size: ${cssSize}; margin: 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: 'Inter', 'Noto Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: ${templateKey === 'compact' ? '11.2px' : '12.5px'};
      line-height: 1.52;
      position: relative;
      font-variant-numeric: tabular-nums;
    }
    .print-toolbar {
      display: none;
    }
    @media screen {
      body {
        background: #f1f5f9;
        padding: 24px 16px 56px;
      }
      .print-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        max-width: 820px;
        margin: 0 auto 16px;
        padding: 10px 16px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
      }
      .print-toolbar .tb-title { font-weight: 600; font-size: 13px; color: #0f172a; }
      .print-toolbar .tb-btn {
        appearance: none;
        border: none;
        background: ${escapeHtml(accent)};
        color: #ffffff;
        font-size: 12.5px;
        font-weight: 600;
        padding: 7px 14px;
        border-radius: 7px;
        cursor: pointer;
      }
      .sheet {
        max-width: 820px;
        margin: 0 auto;
        background: #ffffff;
        border-radius: 12px;
        border: 1px solid #e2e8f0;
        box-shadow: 0 10px 30px rgba(15, 23, 42, 0.07);
        overflow: hidden;
      }
      .doc { padding: 32px 36px 28px; }
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .print-toolbar { display: none !important; }
      .sheet { box-shadow: none; border: none; border-radius: 0; max-width: none; }
      .doc { padding: 0; }
      .summary-wrap, .bank-box, .notes-box, .sig-box, .qr-card, .receipt-hero { break-inside: avoid; }
    }
    .accent-bar { height: 4px; background: ${escapeHtml(accent)}; width: 100%; }
    .watermark {
      position: fixed;
      top: 46%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-28deg);
      font-size: 72px;
      font-weight: 800;
      letter-spacing: 0.16em;
      color: rgba(15, 23, 42, 0.045);
      pointer-events: none;
      text-transform: uppercase;
      z-index: 0;
    }
    .doc { position: relative; z-index: 1; }
    .logo { max-height: 40px; max-width: 170px; object-fit: contain; margin-bottom: 8px; display: block; }
    .company-name { font-size: 17px; font-weight: 700; letter-spacing: -0.02em; color: #0f172a; }
    .doc-num { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 14px; font-weight: 600; color: #334155; margin-top: 3px; }
    .meta-grid { display: flex; justify-content: space-between; gap: 16px; margin-top: 22px; }
    .meta-card {
      flex: 1;
      padding: 14px 16px;
      border-radius: 8px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }
    .meta-kv { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 12px; }
    .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; font-weight: 700; margin-bottom: 6px; }
    .muted { color: #64748b; }
    .unit { color: #64748b; font-size: 11px; }
    .status-pill {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      background: ${tone.bg};
      color: ${tone.fg};
      border: 1px solid ${tone.border};
    }
    .receipt-hero {
      margin-top: 20px;
      padding: 18px 20px;
      border-radius: 10px;
      background: ${tone.bg};
      border: 1px solid ${tone.border};
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
    }
    .receipt-hero .rh-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 700; color: ${tone.fg}; }
    .receipt-hero .rh-amount { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; color: #0f172a; margin-top: 2px; }
    .receipt-hero .rh-meta { text-align: right; font-size: 12px; color: #334155; }
    table.items {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      margin-top: 22px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      overflow: hidden;
    }
    table.items th {
      text-align: left;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: #475569;
      background: #f8fafc;
      padding: ${templateKey === 'compact' ? '7px 10px' : '10px 12px'};
      border-bottom: 1px solid #e2e8f0;
      font-weight: 700;
    }
    table.items td {
      padding: ${templateKey === 'compact' ? '7px 10px' : '11px 12px'};
      border-bottom: 1px solid #f1f5f9;
      vertical-align: top;
    }
    table.items tbody tr:last-child td { border-bottom: none; }
    table.items th.num, table.items td.num { text-align: right; white-space: nowrap; }
    .num { font-variant-numeric: tabular-nums; }
    .strong { font-weight: 600; color: #0f172a; }
    .item-name { font-weight: 600; color: #0f172a; }
    .item-desc { font-size: 11px; color: #64748b; margin-top: 2px; white-space: pre-line; }
    .item-taxes { margin-top: 4px; }
    .tax-pill, .opt-pill {
      display: inline-block;
      font-size: 9.5px;
      padding: 1px 6px;
      border-radius: 4px;
      background: #f1f5f9;
      color: #475569;
      margin-right: 4px;
      font-weight: 500;
    }
    .row-excluded { opacity: 0.45; text-decoration: line-through; }
    .summary-wrap { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; margin-top: 22px; }
    .left-box { flex: 1.2; }
    .totals {
      width: 290px;
      padding: 14px 16px;
      border-radius: 8px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }
    .tot-row { display: flex; justify-content: space-between; padding: 5px 0; font-size: 12px; color: #475569; }
    .tot-row.paid-row { color: #047857; font-weight: 500; }
    .tot-row.grand { border-top: 1px solid #cbd5e1; margin-top: 6px; padding-top: 9px; font-weight: 700; font-size: 13.5px; color: #0f172a; }
    .tot-row.due {
      margin-top: 8px;
      padding: 9px 12px;
      border-radius: 7px;
      background: ${escapeHtml(accent)};
      color: #ffffff;
      font-weight: 700;
      font-size: 14px;
    }
    .bank-box, .notes-box, .sig-box, .sched-box {
      margin-top: 14px;
      padding: 12px 14px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #f8fafc;
      font-size: 11.5px;
    }
    .bank-box pre { margin: 4px 0 0; font-family: inherit; white-space: pre-wrap; color: #334155; }
    .qr-card {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-top: 14px;
      padding: 10px 12px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #ffffff;
    }
    .qr-text { font-size: 10.5px; color: #64748b; word-break: break-all; }
    .footer {
      margin-top: 28px;
      padding-top: 12px;
      border-top: 1px solid #e2e8f0;
      font-size: 10.5px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
      gap: 12px;
    }
  `;

  if (templateKey === 'bold_brand') {
    return (
      base +
      `
      .accent-bar { display: none; }
      .header {
        background: ${escapeHtml(accent)};
        color: #ffffff;
        padding: 22px 24px;
        border-radius: 10px;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
      }
      .header .company-name, .header .doc-num { color: #ffffff; }
      .header .muted, .header .label { color: rgba(255,255,255,0.82); }
      .header .doc-title { font-size: 24px; font-weight: 800; letter-spacing: 0.04em; color: #ffffff; }
    `
    );
  }

  if (templateKey === 'executive_classic') {
    return (
      base +
      `
      body { font-family: Georgia, 'Liberation Serif', 'DejaVu Serif', serif; }
      table.items, .tot-row, .label, .status-pill, .meta-kv, .print-toolbar { font-family: 'Inter', 'Noto Sans', Arial, sans-serif; }
      .header {
        border-bottom: 2px solid #0f172a;
        padding-bottom: 16px;
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
      }
      .header .doc-title { font-size: 24px; font-weight: 700; letter-spacing: 0.08em; color: #0f172a; }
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
      .header .doc-title { font-size: 19px; font-weight: 800; color: ${escapeHtml(accent)}; }
      .meta-grid { margin-top: 12px; }
      table.items { margin-top: 14px; }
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
      padding-bottom: 18px;
      border-bottom: 1px solid #e2e8f0;
    }
    .header .doc-title { font-size: 24px; font-weight: 800; letter-spacing: -0.025em; color: ${escapeHtml(accent)}; }
  `
  );
}

export function renderBillingDocumentHtml(input: PdfDocumentRenderInput): string {
  const accent = input.workspace.brandColor || '#4b5bd6';
  const paper = getPaperDimensions(input.paperSize);
  const watermark = input.watermark === undefined ? resolveWatermark(input.status) : input.watermark;
  const compact = input.templateKey === 'compact';
  const custAddr = formatAddress(input.customer.billingAddress);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 74, '#0f172a') : '';

  const paymentScheduleHtml =
    input.paymentSchedule && input.paymentSchedule.length > 0
      ? `<div class="sched-box">
          <div class="label">Payment Schedule</div>
          ${input.paymentSchedule
            .map(
              s =>
                `<div class="tot-row"><span>${escapeHtml(s.label)} · Due ${escapeHtml(s.dueDate)} (${escapeHtml(s.status ?? 'pending')})</span><strong class="num">${escapeHtml(formatMoney(s.amountMinor, input.currency))}</strong></div>`,
            )
            .join('')}
        </div>`
      : '';

  const offlineAccountsHtml =
    input.offlinePaymentAccounts && input.offlinePaymentAccounts.length > 0
      ? `<div class="bank-box">
          <div class="label">Offline Payment Accounts (${escapeHtml(input.currency)})</div>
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
              return `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #e2e8f0">
                <div><strong>${escapeHtml(acc.name)}</strong> <span class="muted">(${escapeHtml(acc.methodType.replace('_', ' '))})</span></div>
                ${details ? `<div style="margin-top:2px;color:#334155">${escapeHtml(details)}</div>` : ''}
                ${acc.instructions ? `<div class="muted" style="margin-top:2px;white-space:pre-line">${escapeHtml(acc.instructions)}</div>` : ''}
              </div>`;
            })
            .join('')}
        </div>`
      : '';

  const signatureHtml = input.signature
    ? `<div class="sig-box">
        <div class="label">Client Acceptance &amp; E-Signature</div>
        <div><strong>${escapeHtml(input.signature.name)}</strong> ${input.signature.email ? `(${escapeHtml(input.signature.email)})` : ''}</div>
        <div class="muted" style="margin-top:2px">Signed at ${escapeHtml(input.signature.signedAt)}</div>
        <div style="margin-top:6px;font-style:italic;font-size:16px;color:${escapeHtml(accent)}">${escapeHtml(input.signature.signatureData)}</div>
      </div>`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(input.documentKind)} ${escapeHtml(input.documentNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize, input.status)}</style>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="print-toolbar">
      <div class="tb-title">${escapeHtml(input.documentKind)} ${escapeHtml(input.documentNumber)} · ${escapeHtml(input.workspace.name)}</div>
      <button type="button" class="tb-btn" onclick="window.print()">Print / Save PDF</button>
    </div>
    <div class="sheet">
      <div class="accent-bar"></div>
      <div class="doc">
        <div class="header">
          <div>
            ${input.workspace.logoUrl ? `<img class="logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" />` : ''}
            <div class="company-name">${escapeHtml(input.workspace.name)}</div>
            ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
            ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
          </div>
          <div style="text-align:right">
            <div class="doc-title">${escapeHtml(input.documentKind)}</div>
            <div class="doc-num">${escapeHtml(input.documentNumber)}</div>
            <div style="margin-top:8px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
          </div>
        </div>

        <div class="meta-grid">
          <div class="meta-card">
            <div class="label">Bill To</div>
            <div style="font-weight:700;font-size:14px;color:#0f172a">${escapeHtml(input.customer.companyName)}</div>
            ${custAddr ? `<div class="muted" style="margin-top:3px">${escapeHtml(custAddr)}</div>` : ''}
            ${input.customer.email ? `<div class="muted">${escapeHtml(input.customer.email)}</div>` : ''}
            ${input.customer.phone ? `<div class="muted">${escapeHtml(input.customer.phone)}</div>` : ''}
            ${input.customer.taxId ? `<div class="muted">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
          </div>
          <div class="meta-card">
            <div class="label">Document Details</div>
            <div class="meta-kv"><span class="muted">Issue Date</span><strong>${escapeHtml(input.issueDate)}</strong></div>
            ${
              input.secondaryDateLabel && input.secondaryDateValue
                ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.secondaryDateLabel)}</span><strong>${escapeHtml(input.secondaryDateValue)}</strong></div>`
                : ''
            }
            ${
              input.referenceLabel && input.referenceValue
                ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.referenceLabel)}</span><strong>${escapeHtml(input.referenceValue)}</strong></div>`
                : ''
            }
            <div class="meta-kv"><span class="muted">Currency</span><strong>${escapeHtml(input.currency)}</strong></div>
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
                      <div>Scan to view live document, pay online, or download PDF:</div>
                      <div style="margin-top:2px;font-weight:600;color:#0f172a">${escapeHtml(input.publicUrl)}</div>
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
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 74, '#0f172a') : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PAYMENT RECEIPT ${escapeHtml(input.receiptNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize, input.status)}</style>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="print-toolbar">
      <div class="tb-title">PAYMENT RECEIPT ${escapeHtml(input.receiptNumber)} · ${escapeHtml(input.workspace.name)}</div>
      <button type="button" class="tb-btn" onclick="window.print()">Print / Save PDF</button>
    </div>
    <div class="sheet">
      <div class="accent-bar"></div>
      <div class="doc">
        <div class="header">
          <div>
            ${input.workspace.logoUrl ? `<img class="logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" />` : ''}
            <div class="company-name">${escapeHtml(input.workspace.name)}</div>
            ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
            ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
          </div>
          <div style="text-align:right">
            <div class="doc-title">PAYMENT RECEIPT</div>
            <div class="doc-num">${escapeHtml(input.receiptNumber)}</div>
            <div style="margin-top:8px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
          </div>
        </div>

        <div class="receipt-hero">
          <div>
            <div class="rh-label">Amount Received</div>
            <div class="rh-amount">${escapeHtml(formatMoney(input.amountMinor, input.currency))}</div>
          </div>
          <div class="rh-meta">
            <div>Paid on <strong>${escapeHtml(input.paymentDate)}</strong></div>
            <div>Via <strong>${escapeHtml(input.method.replace('_', ' '))}</strong> (${escapeHtml(input.provider)})</div>
            <div>Ref: <code style="font-family:ui-monospace,monospace">${escapeHtml(input.reference)}</code></div>
          </div>
        </div>

        <div class="meta-grid">
          <div class="meta-card">
            <div class="label">Received From</div>
            <div style="font-weight:700;font-size:14px;color:#0f172a">${escapeHtml(input.customer.companyName)}</div>
            ${input.payerName && input.payerName !== input.customer.companyName ? `<div style="margin-top:2px">Payer: ${escapeHtml(input.payerName)}</div>` : ''}
            ${custAddr ? `<div class="muted" style="margin-top:2px">${escapeHtml(custAddr)}</div>` : ''}
            ${input.payerEmail || input.customer.email ? `<div class="muted">${escapeHtml(input.payerEmail || input.customer.email || '')}</div>` : ''}
            ${input.customer.taxId ? `<div class="muted">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
          </div>
          <div class="meta-card">
            <div class="label">Payment Details</div>
            <div class="meta-kv"><span class="muted">Receipt #</span><strong>${escapeHtml(input.receiptNumber)}</strong></div>
            <div class="meta-kv"><span class="muted">Invoice #</span><strong>${escapeHtml(input.invoiceNumber)}</strong></div>
            <div class="meta-kv"><span class="muted">Payment Date</span><strong>${escapeHtml(input.paymentDate)}</strong></div>
            <div class="meta-kv"><span class="muted">Channel</span><strong>${escapeHtml(input.method.replace('_', ' '))} (${escapeHtml(input.provider)})</strong></div>
            <div class="meta-kv"><span class="muted">Reference</span><strong>${escapeHtml(input.reference)}</strong></div>
            ${input.providerTransactionId ? `<div class="meta-kv"><span class="muted">Gateway TXN</span><strong>${escapeHtml(input.providerTransactionId)}</strong></div>` : ''}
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
                      <div class="label" style="margin-bottom:2px">Invoice &amp; Receipt Online</div>
                      <div>Scan to verify live invoice status and payment history:</div>
                      <div style="margin-top:2px;font-weight:600;color:#0f172a">${escapeHtml(input.publicUrl)}</div>
                    </div>
                  </div>`
                : ''
            }
          </div>
          <div class="totals">
            <div class="tot-row grand"><span>Amount Paid</span><span class="num">${escapeHtml(formatMoney(input.amountMinor, input.currency))}</span></div>
            ${
              (input.refundedMinor ?? 0) > 0
                ? `<div class="tot-row"><span>Amount Refunded</span><span class="num">-${escapeHtml(formatMoney(input.refundedMinor ?? 0, input.currency))}</span></div>`
                : ''
            }
            <div class="tot-row due"><span>Invoice Balance Due</span><span class="num">${escapeHtml(formatMoney(input.invoiceBalanceDueMinor, input.currency))}</span></div>
          </div>
        </div>

        ${input.notes ? `<div class="notes-box"><div class="label">Notes</div><div style="white-space:pre-line">${escapeHtml(input.notes)}</div></div>` : ''}

        <div class="footer">
          <span>${escapeHtml(input.workspace.footerText || 'Thank you for your payment.')}</span>
          <span>${escapeHtml(input.workspace.name)} · ${escapeHtml(input.receiptNumber)}</span>
        </div>
      </div>
    </div>
  </body>
</html>`;
}
