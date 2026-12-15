import { printStyle } from './print-style.js';
import { formatMoney, type PaperSize, type PaymentScheduleItemDto, type PdfTemplateKey, type TaxBreakdownEntry } from '@crm-studio/shared';
import { isSafePdfImageSrc } from './engagement-templates.js';
import { renderQrCodeSvg } from './qr.js';
import { escapeHtml, safeCssHexColor } from './studio-minimal.js';

export interface PdfLineItem {
  itemType?: 'item' | 'section';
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
  depositMinor?: number;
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

function renderLogoHtml(logoUrl: string | null | undefined, workspaceName: string, templateKey: PdfTemplateKey): string {
  if (!logoUrl || !isSafePdfImageSrc(logoUrl)) {
    const initials =
      workspaceName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(w => w[0]?.toUpperCase() ?? '')
        .join('') || 'CR';
    return `<div class="logo-monogram" aria-hidden="true">${escapeHtml(initials)}</div>`;
  }
  const wrapClass = templateKey === 'bold_brand' ? 'logo-frame logo-frame-light' : 'logo-frame';
  return `<div class="${wrapClass}"><img class="logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(workspaceName)}" /></div>`;
}

function buildItemsRowsHtml(input: PdfDocumentRenderInput, compact: boolean): string {
  let visibleIdx = 0;
  return input.items
    .map(item => {
      if (item.itemType === 'section') {
        return `<tr class="section-row">
          <td colspan="5">
            <div class="section-title">${escapeHtml(item.name)}</div>
            ${item.description ? `<div class="section-desc">${escapeHtml(item.description)}</div>` : ''}
          </td>
        </tr>`;
      }
      visibleIdx += 1;
      const taxBadges = (item.taxes ?? []).map(t => `<span class="tax-pill">${escapeHtml(t.name)}</span>`).join(' ');
      const optLabel = item.isOptional ? `<span class="opt-pill">${item.isSelected === false ? 'Optional · Excluded' : 'Optional · Selected'}</span>` : '';
      const rowClass = item.isSelected === false ? ' class="row-excluded"' : '';
      return `<tr${rowClass}>
        ${compact ? `<td class="num idx-col">${visibleIdx}</td>` : ''}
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
  } else if (input.documentKind === 'ESTIMATE' && (input.depositMinor ?? 0) > 0) {
    rows.push(
      `<div class="tot-row due"><span>Deposit Required on Acceptance</span><span class="num">${escapeHtml(formatMoney(input.depositMinor ?? 0, input.currency))}</span></div>`,
    );
  }

  return rows.join('');
}

function getTemplateCss(templateKey: PdfTemplateKey, accent: string, cssSize: string, status: string): string {
  const tone = statusPillTone(status);
  const safeAccent = escapeHtml(accent);

  const base = `
    @page { size: ${cssSize}; margin: 10mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: 'Inter', 'Noto Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 12.5px;
      line-height: 1.52;
      position: relative;
      font-variant-numeric: tabular-nums;
    }
    .print-toolbar { display: none; }
    @media screen {
      body {
        background: #eef2f6;
        padding: 20px 14px 56px;
      }
      .print-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
        max-width: 840px;
        margin: 0 auto 16px;
        padding: 10px 16px;
        background: #ffffff;
        border: 1px solid #dbe2ea;
        border-radius: 10px;
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
      }
      .print-toolbar .tb-title { font-weight: 600; font-size: 13px; color: #0f172a; }
      .print-toolbar .tb-sub { font-size: 11.5px; color: #64748b; }
      .print-toolbar .tb-actions { display: flex; gap: 8px; align-items: center; }
      .print-toolbar .tb-btn {
        appearance: none;
        border: none;
        background: ${safeAccent};
        color: #ffffff;
        font-size: 12.5px;
        font-weight: 600;
        padding: 8px 16px;
        border-radius: 7px;
        cursor: pointer;
        text-decoration: none;
      }
      .print-toolbar .tb-btn:hover { opacity: 0.92; }
      .sheet {
        max-width: 840px;
        margin: 0 auto;
        background: #ffffff;
        border-radius: 12px;
        border: 1px solid #dbe2ea;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
        overflow: hidden;
      }
      .doc { padding: 34px 38px 30px; }
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .print-toolbar { display: none !important; }
      .sheet { box-shadow: none; border: none; border-radius: 0; max-width: none; }
      .doc { padding: 0; }
      .summary-wrap, .bank-box, .notes-box, .sig-box, .qr-card, .receipt-hero, .kpi-strip { break-inside: avoid; }
    }
    @media screen and (max-width: 640px) {
      body { padding: 12px 8px 40px; }
      .doc { padding: 20px 16px !important; }
      .header, .meta-grid, .summary-wrap, .receipt-hero, .footer, .compact-head { flex-direction: column !important; align-items: stretch !important; }
      .header-right, .receipt-hero .rh-meta { text-align: left !important; margin-top: 12px; }
      .totals { width: 100% !important; }
      .kpi-strip { grid-template-columns: repeat(2, 1fr) !important; }
      .table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    }
    .watermark {
      position: fixed;
      top: 46%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-28deg);
      font-size: 76px;
      font-weight: 800;
      letter-spacing: 0.16em;
      color: rgba(15, 23, 42, 0.04);
      pointer-events: none;
      text-transform: uppercase;
      z-index: 0;
    }
    .doc { position: relative; z-index: 1; }
    .logo-frame {
      display: inline-flex;
      align-items: center;
      margin-bottom: 10px;
      max-width: 220px;
    }
    .logo-frame-light {
      background: #ffffff;
      padding: 8px 14px;
      border-radius: 10px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.12);
    }
    .logo {
      max-height: 54px;
      max-width: 210px;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
    }
    .logo-monogram {
      width: 40px;
      height: 40px;
      border-radius: 9px;
      background: ${safeAccent};
      color: #ffffff;
      font-weight: 800;
      font-size: 15px;
      letter-spacing: 0.04em;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 10px;
    }
    .company-name { font-size: 17px; font-weight: 700; letter-spacing: -0.02em; color: #0f172a; }
    .doc-num { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13.5px; font-weight: 600; color: #334155; margin-top: 3px; }
    .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.09em; color: #64748b; font-weight: 700; margin-bottom: 6px; }
    .muted { color: #64748b; }
    .unit { color: #64748b; font-size: 11px; }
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
    table.items tr.section-row td {
      background: #f1f5f9 !important;
      padding: 8px 13px !important;
      border-top: 1px solid #cbd5e1;
      border-bottom: 1px solid #cbd5e1;
    }
    .section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #1e293b; }
    .section-desc { font-size: 11px; color: #64748b; margin-top: 2px; }
    .status-pill {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      background: ${tone.bg};
      color: ${tone.fg};
      border: 1px solid ${tone.border};
    }
    .meta-grid { display: flex; justify-content: space-between; gap: 18px; margin-top: 22px; }
    .meta-kv { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 12px; }
    .summary-wrap { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; margin-top: 22px; }
    .left-box { flex: 1.2; min-width: 0; }
    .totals { width: 295px; flex-shrink: 0; }
    .tot-row { display: flex; justify-content: space-between; padding: 5px 0; font-size: 12px; color: #475569; }
    .tot-row.paid-row { color: #047857; font-weight: 600; }
    .tot-row.grand { border-top: 1px solid #cbd5e1; margin-top: 6px; padding-top: 9px; font-weight: 700; font-size: 13.5px; color: #0f172a; }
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
    table.items { width: 100%; border-collapse: collapse; margin-top: 22px; }
    table.items th.num, table.items td.num { text-align: right; white-space: nowrap; }
  `;

  // =========================================================================
  // 1. BOLD BRAND — Full-bleed gradient hero, white logo pill, floating KPIs
  // =========================================================================
  if (templateKey === 'bold_brand') {
    return (
      base +
      `
      .doc { padding: 0 !important; }
      .bold-hero {
        background: linear-gradient(135deg, ${safeAccent} 0%, #1e1b4b 145%);
        color: #ffffff;
        padding: 28px 34px 26px;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 20px;
      }
      .bold-hero .company-name { color: #ffffff; font-size: 18px; }
      .bold-hero .muted { color: rgba(255,255,255,0.82); }
      .bold-hero .doc-title { font-size: 28px; font-weight: 900; letter-spacing: 0.04em; color: #ffffff; line-height: 1.05; }
      .bold-hero .doc-num { color: rgba(255,255,255,0.92); font-size: 14px; margin-top: 4px; }
      .bold-hero .logo-monogram { background: #ffffff; color: ${safeAccent}; }
      .bold-body { padding: 24px 34px 30px; }
      .kpi-strip {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 12px;
        margin-top: -14px;
        margin-bottom: 20px;
        padding: 14px 16px;
        background: #0f172a;
        color: #ffffff;
        border-radius: 10px;
        box-shadow: 0 8px 20px rgba(15,23,42,0.14);
      }
      .kpi-strip .kpi-lbl { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.09em; color: #94a3b8; font-weight: 700; }
      .kpi-strip .kpi-val { font-size: 15px; font-weight: 800; color: #ffffff; margin-top: 3px; }
      .kpi-strip .kpi-val.accent-val { color: #a5b4fc; font-size: 17px; }
      .meta-card {
        flex: 1;
        padding: 14px 16px;
        border-radius: 10px;
        background: #f8fafc;
        border-left: 4px solid ${safeAccent};
      }
      table.items {
        border-collapse: separate;
        border-spacing: 0;
        border-radius: 10px;
        overflow: hidden;
        border: 1px solid #e2e8f0;
      }
      table.items th {
        background: ${safeAccent};
        color: #ffffff;
        text-align: left;
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        padding: 11px 13px;
        font-weight: 700;
      }
      table.items td { padding: 12px 13px; border-bottom: 1px solid #eef2f6; vertical-align: top; }
      table.items tbody tr:nth-child(even) td { background: #fafbff; }
      table.items tbody tr:last-child td { border-bottom: none; }
      .totals {
        padding: 16px 18px;
        border-radius: 10px;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
      }
      .tot-row.due {
        margin-top: 10px;
        padding: 11px 14px;
        border-radius: 8px;
        background: linear-gradient(135deg, ${safeAccent} 0%, #1e1b4b 150%);
        color: #ffffff;
        font-weight: 800;
        font-size: 15px;
      }
      @media print {
        .bold-body { padding: 18px 0 0; }
        .bold-hero { border-radius: 8px; }
      }
    `
    );
  }

  // =========================================================================
  // 2. EXECUTIVE CLASSIC — Formal Serif, Double Rules, Charcoal Accounting Ledger
  // =========================================================================
  if (templateKey === 'executive_classic') {
    return (
      base +
      `
      body { font-family: Georgia, 'Times New Roman', 'Liberation Serif', serif; color: #111827; }
      .doc-num, .status-pill, .tax-pill, .opt-pill, .print-toolbar, table.items td.num, .tot-row .num {
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }
      .classic-top-rule { height: 5px; background: #0f172a; border-bottom: 2px solid ${safeAccent}; }
      .header {
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        padding-bottom: 18px;
        border-bottom: 3px double #0f172a;
      }
      .header .company-name { font-size: 20px; font-weight: 700; letter-spacing: 0.01em; color: #0f172a; }
      .header .doc-title {
        font-size: 26px;
        font-weight: 700;
        letter-spacing: 0.14em;
        color: #0f172a;
        text-transform: uppercase;
      }
      .meta-grid { margin-top: 20px; border: 1px solid #cbd5e1; background: #fdfcf9; }
      .meta-card {
        flex: 1;
        padding: 14px 18px;
      }
      .meta-card + .meta-card { border-left: 1px solid #cbd5e1; }
      .label { color: #334155; letter-spacing: 0.12em; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; margin-bottom: 8px; }
      table.items {
        border: 1px solid #0f172a;
        margin-top: 22px;
      }
      table.items th {
        background: #0f172a;
        color: #f8fafc;
        text-align: left;
        font-family: 'Inter', sans-serif;
        font-size: 9.5px;
        text-transform: uppercase;
        letter-spacing: 0.1em;
        padding: 10px 12px;
        border-right: 1px solid #334155;
      }
      table.items th:last-child { border-right: none; }
      table.items td {
        padding: 11px 12px;
        border-bottom: 1px solid #cbd5e1;
        border-right: 1px solid #e2e8f0;
        vertical-align: top;
      }
      table.items td:last-child { border-right: none; }
      table.items tbody tr:nth-child(even) td { background: #fdfcf9; }
      .totals {
        border: 1px solid #0f172a;
        background: #fdfcf9;
        padding: 14px 18px;
      }
      .tot-row.grand { border-top: 1px solid #0f172a; color: #0f172a; }
      .tot-row.due {
        margin-top: 8px;
        padding: 10px 0 4px;
        border-top: 2px solid #0f172a;
        border-bottom: 4px double #0f172a;
        color: #0f172a;
        font-weight: 800;
        font-size: 15px;
      }
      .bank-box, .notes-box, .sig-box, .sched-box {
        border-radius: 0;
        border: 1px solid #cbd5e1;
        background: #fdfcf9;
      }
      .footer { border-top: 2px solid #0f172a; }
    `
    );
  }

  // =========================================================================
  // 3. COMPACT — High-Density 3-Column Header + Numbered Striped Ledger Grid
  // =========================================================================
  if (templateKey === 'compact') {
    return (
      base +
      `
      body { font-size: 10.8px; line-height: 1.4; }
      .doc { padding: 20px 24px 18px !important; }
      .accent-bar { height: 3px; background: ${safeAccent}; }
      .compact-head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 14px;
        padding-bottom: 12px;
        border-bottom: 2px solid #0f172a;
      }
      .compact-col { flex: 1; min-width: 0; }
      .compact-col.right { text-align: right; flex: 0.9; }
      .logo { max-height: 36px; max-width: 150px; }
      .logo-frame { margin-bottom: 5px; }
      .logo-monogram { width: 28px; height: 28px; font-size: 11px; margin-bottom: 5px; border-radius: 6px; }
      .company-name { font-size: 14px; }
      .compact-head .doc-title { font-size: 18px; font-weight: 800; color: ${safeAccent}; letter-spacing: 0.03em; line-height: 1.1; }
      .doc-num { font-size: 12px; }
      .label { font-size: 8.8px; margin-bottom: 3px; }
      .meta-kv { padding: 1.5px 0; font-size: 10.5px; }
      table.items {
        margin-top: 12px;
        border: 1px solid #cbd5e1;
      }
      table.items th {
        background: #f1f5f9;
        color: #1e293b;
        font-size: 9px;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        padding: 6px 8px;
        border-bottom: 1.5px solid #94a3b8;
        border-right: 1px solid #e2e8f0;
        text-align: left;
      }
      table.items th:last-child, table.items td:last-child { border-right: none; }
      table.items td {
        padding: 5.5px 8px;
        border-bottom: 1px solid #e2e8f0;
        border-right: 1px solid #f1f5f9;
        vertical-align: top;
      }
      table.items tbody tr:nth-child(even) td { background: #f8fafc; }
      .idx-col { color: #94a3b8; width: 26px; font-size: 10px; }
      .item-desc { font-size: 9.8px; }
      .summary-wrap { margin-top: 12px; gap: 16px; }
      .totals {
        width: 245px;
        border: 1px solid #cbd5e1;
        padding: 8px 12px;
        background: #f8fafc;
      }
      .tot-row { padding: 3px 0; font-size: 10.8px; }
      .tot-row.grand { font-size: 12px; padding-top: 6px; }
      .tot-row.due {
        margin-top: 6px;
        padding: 6px 9px;
        border-radius: 4px;
        background: ${safeAccent};
        color: #ffffff;
        font-weight: 700;
        font-size: 12.5px;
      }
      .bank-box, .notes-box, .sig-box, .sched-box { margin-top: 8px; padding: 8px 10px; font-size: 10.2px; border-radius: 4px; }
      .qr-card { margin-top: 8px; padding: 7px 9px; border-radius: 4px; }
      .footer { margin-top: 14px; padding-top: 8px; font-size: 9.5px; }
    `
    );
  }

  // =========================================================================
  // 4. STUDIO MINIMAL (Default) — Airy Editorial Hairlines, Borderless Tables
  // =========================================================================
  return (
    base +
    `
    .accent-bar { height: 3px; background: ${safeAccent}; }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      padding-bottom: 24px;
      border-bottom: 1px solid #e5e7eb;
    }
    .header .doc-title {
      font-size: 26px;
      font-weight: 300;
      letter-spacing: 0.14em;
      color: #0f172a;
      text-transform: uppercase;
    }
    .header .doc-num { color: ${safeAccent}; font-size: 14px; }
    .meta-grid {
      margin-top: 24px;
      padding-bottom: 22px;
      border-bottom: 1px solid #e5e7eb;
      gap: 32px;
    }
    .meta-card { flex: 1; padding: 0; background: transparent; border: none; }
    table.items { margin-top: 24px; border: none; }
    table.items th {
      text-align: left;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.09em;
      color: #64748b;
      background: transparent;
      padding: 10px 6px;
      border-bottom: 1.5px solid #0f172a;
      font-weight: 700;
    }
    table.items td {
      padding: 13px 6px;
      border-bottom: 1px solid #f1f5f9;
      vertical-align: top;
    }
    table.items tbody tr:last-child td { border-bottom: 1px solid #e2e8f0; }
    .totals { padding: 4px 0; background: transparent; border: none; }
    .tot-row { padding: 6px 0; }
    .tot-row.grand { border-top: 1px solid #e2e8f0; margin-top: 6px; padding-top: 10px; }
    .tot-row.due {
      margin-top: 10px;
      padding: 11px 14px;
      border-radius: 8px;
      background: #f8fafc;
      border-left: 4px solid ${safeAccent};
      color: #0f172a;
      font-weight: 800;
      font-size: 15px;
    }
    .bank-box, .notes-box, .sig-box, .sched-box {
      background: #fafafa;
      border: 1px solid #eceef2;
      border-radius: 6px;
    }
  `
  );
}

export function renderBillingDocumentHtml(input: PdfDocumentRenderInput): string {
  const accent = safeCssHexColor(input.workspace.brandColor);
  const paper = getPaperDimensions(input.paperSize);
  const watermark = input.watermark === undefined ? resolveWatermark(input.status) : input.watermark;
  const compact = input.templateKey === 'compact';
  const isBold = input.templateKey === 'bold_brand';
  const isClassic = input.templateKey === 'executive_classic';
  const custAddr = formatAddress(input.customer.billingAddress);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, compact ? 60 : 74, '#0f172a') : '';
  const logoHtml = renderLogoHtml(input.workspace.logoUrl, input.workspace.name, input.templateKey);

  const primaryAmountLabel = input.documentKind === 'INVOICE' ? 'Balance Due' : input.documentKind === 'CREDIT NOTE' ? 'Remaining Credit' : 'Estimate Total';
  const primaryAmountValue =
    input.documentKind === 'INVOICE'
      ? formatMoney(input.balanceDueMinor ?? input.totalMinor, input.currency)
      : input.documentKind === 'CREDIT NOTE'
        ? formatMoney(input.remainingMinor ?? input.totalMinor, input.currency)
        : formatMoney(input.totalMinor, input.currency);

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

  const itemsTableHtml = `
    <div class="table-scroll">
      <table class="items">
        <thead>
          <tr>
            ${compact ? '<th class="num">#</th>' : ''}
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
    </div>`;

  const bodyLowerHtml = `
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
                  <div>Scan for the latest document and available actions.</div>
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
    </div>`;

  const amountLine = `<div class="amount-line"><span>${escapeHtml(primaryAmountLabel)} · ${escapeHtml(input.currency)}</span><strong>${escapeHtml(primaryAmountValue)}</strong></div>`;
  let documentInnerHtml: string;

  if (isBold) {
    documentInnerHtml = `
      <div class="bold-hero">
        <div>
          ${logoHtml}
          <div class="company-name">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px;font-size:11.5px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px;font-size:11.5px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div class="header-right" style="text-align:right">
          <div class="doc-title">${escapeHtml(input.documentKind)}</div>
          <div class="doc-num">${escapeHtml(input.documentNumber)}</div>
          <div style="margin-top:10px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
        </div>
      </div>
      <div class="bold-body">
        <div class="kpi-strip">
          <div>
            <div class="kpi-lbl">${escapeHtml(primaryAmountLabel)}</div>
            <div class="kpi-val accent-val">${escapeHtml(primaryAmountValue)}</div>
          </div>
          <div>
            <div class="kpi-lbl">Issue Date</div>
            <div class="kpi-val">${escapeHtml(input.issueDate)}</div>
          </div>
          <div>
            <div class="kpi-lbl">${escapeHtml(input.secondaryDateLabel || 'Currency')}</div>
            <div class="kpi-val">${escapeHtml(input.secondaryDateValue || input.currency)}</div>
          </div>
          <div>
            <div class="kpi-lbl">Document Total</div>
            <div class="kpi-val">${escapeHtml(formatMoney(input.totalMinor, input.currency))}</div>
          </div>
        </div>

        <div class="meta-grid" style="margin-top:0">
          <div class="meta-card">
            <div class="label">Bill To</div>
            <div style="font-weight:700;font-size:14.5px;color:#0f172a">${escapeHtml(input.customer.companyName)}</div>
            ${custAddr ? `<div class="muted" style="margin-top:3px">${escapeHtml(custAddr)}</div>` : ''}
            ${input.customer.email ? `<div class="muted">${escapeHtml(input.customer.email)}</div>` : ''}
            ${input.customer.phone ? `<div class="muted">${escapeHtml(input.customer.phone)}</div>` : ''}
            ${input.customer.taxId ? `<div class="muted">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
          </div>
          <div class="meta-card">
            <div class="label">Document Reference</div>
            <div class="meta-kv"><span class="muted">Document #</span><strong>${escapeHtml(input.documentNumber)}</strong></div>
            <div class="meta-kv"><span class="muted">Issue Date</span><strong>${escapeHtml(input.issueDate)}</strong></div>
            ${input.secondaryDateLabel && input.secondaryDateValue ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.secondaryDateLabel)}</span><strong>${escapeHtml(input.secondaryDateValue)}</strong></div>` : ''}
            ${input.referenceLabel && input.referenceValue ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.referenceLabel)}</span><strong>${escapeHtml(input.referenceValue)}</strong></div>` : ''}
            <div class="meta-kv"><span class="muted">Currency</span><strong>${escapeHtml(input.currency)}</strong></div>
          </div>
        </div>

        ${itemsTableHtml}
        ${bodyLowerHtml}
      </div>`;
  } else if (compact) {
    documentInnerHtml = `
      <div class="compact-head">
        <div class="compact-col">
          ${logoHtml}
          <div class="company-name">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;font-size:10px;margin-top:2px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted" style="font-size:10px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div class="compact-col">
          <div class="label">Bill To</div>
          <div style="font-weight:700;font-size:12px">${escapeHtml(input.customer.companyName)}</div>
          ${custAddr ? `<div class="muted" style="font-size:10px">${escapeHtml(custAddr)}</div>` : ''}
          ${input.customer.email ? `<div class="muted" style="font-size:10px">${escapeHtml(input.customer.email)}</div>` : ''}
          ${input.customer.phone ? `<div class="muted" style="font-size:10px">${escapeHtml(input.customer.phone)}</div>` : ''}
          ${input.customer.taxId ? `<div class="muted" style="font-size:10px">VAT / TIN: ${escapeHtml(input.customer.taxId)}</div>` : ''}
        </div>
        <div class="compact-col right">
          <div class="doc-title">${escapeHtml(input.documentKind)}</div>
          <div class="doc-num">${escapeHtml(input.documentNumber)}</div>
          <div style="margin:4px 0 6px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
          <div class="meta-kv"><span class="muted">Issued</span><strong>${escapeHtml(input.issueDate)}</strong></div>
          ${input.secondaryDateLabel && input.secondaryDateValue ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.secondaryDateLabel)}</span><strong>${escapeHtml(input.secondaryDateValue)}</strong></div>` : ''}
          ${input.referenceLabel && input.referenceValue ? `<div class="meta-kv"><span class="muted">${escapeHtml(input.referenceLabel)}</span><strong>${escapeHtml(input.referenceValue)}</strong></div>` : ''}
          <div class="meta-kv"><span class="muted">Currency</span><strong>${escapeHtml(input.currency)}</strong></div>
        </div>
      </div>

      ${amountLine}
      ${itemsTableHtml}
      ${bodyLowerHtml}`;
  } else {
    documentInnerHtml = `
      <div class="header">
        <div>
          ${logoHtml}
          <div class="company-name">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div class="header-right" style="text-align:right">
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

      ${amountLine}
      ${itemsTableHtml}
      ${bodyLowerHtml}`;
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(input.documentKind)} ${escapeHtml(input.documentNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize, input.status)}${printStyle(accent)}</style>
    <script src="/api/v1/public/print-toolbar.js" defer></script>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="print-toolbar">
      <div>
        <div class="tb-title">${escapeHtml(input.documentKind)} ${escapeHtml(input.documentNumber)} · ${escapeHtml(input.workspace.name)}</div>
        <div class="tb-sub">Template: ${escapeHtml(input.templateKey.replace('_', ' '))} · Paper: ${escapeHtml(paper.cssSize)}</div>
      </div>
      <div class="tb-actions">
        <button type="button" class="tb-btn" data-print-trigger="1">Print / Save PDF</button>
      </div>
    </div>
    <div class="sheet">
      ${isClassic ? '<div class="classic-top-rule"></div>' : !isBold ? '<div class="accent-bar"></div>' : ''}
      <div class="doc">${documentInnerHtml}</div>
    </div>
  </body>
</html>`;
}

export interface PdfPaymentReceiptRenderInput {
  withheldMinor?: number;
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
  const accent = safeCssHexColor(input.workspace.brandColor);
  const paper = getPaperDimensions(input.paperSize);
  const isBold = input.templateKey === 'bold_brand';
  const isClassic = input.templateKey === 'executive_classic';
  const watermark =
    input.status === 'refunded' ? 'REFUNDED' : input.status === 'partially_refunded' ? 'PARTIAL REFUND' : input.status === 'succeeded' ? 'PAID' : null;
  const custAddr = formatAddress(input.customer.billingAddress);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 74, '#0f172a') : '';
  const logoHtml = renderLogoHtml(input.workspace.logoUrl, input.workspace.name, input.templateKey);

  const headerHtml = isBold
    ? `<div class="bold-hero">
        <div>
          ${logoHtml}
          <div class="company-name">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px;font-size:11.5px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px;font-size:11.5px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div class="header-right" style="text-align:right">
          <div class="doc-title">PAYMENT RECEIPT</div>
          <div class="doc-num">${escapeHtml(input.receiptNumber)}</div>
          <div style="margin-top:10px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
        </div>
      </div>`
    : `<div class="header">
        <div>
          ${logoHtml}
          <div class="company-name">${escapeHtml(input.workspace.name)}</div>
          ${input.workspace.companyAddress ? `<div class="muted" style="white-space:pre-line;margin-top:3px">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
          ${input.workspace.taxId ? `<div class="muted" style="margin-top:2px">Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
        </div>
        <div class="header-right" style="text-align:right">
          <div class="doc-title">PAYMENT RECEIPT</div>
          <div class="doc-num">${escapeHtml(input.receiptNumber)}</div>
          <div style="margin-top:8px"><span class="status-pill">${escapeHtml(input.status.replace('_', ' '))}</span></div>
        </div>
      </div>`;

  const innerContent = `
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

    <div class="table-scroll">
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
    </div>

    <div class="summary-wrap">
      <div class="left-box">
        ${
          input.publicUrl
            ? `<div class="qr-card">
                <div>${qrSvg}</div>
                <div class="qr-text">
                  <div class="label" style="margin-bottom:2px">Invoice &amp; Receipt Online</div>
                  <div>Scan to check this receipt and invoice status.</div>
                </div>
              </div>`
            : ''
        }
      </div>
      <div class="totals">
        ${input.withheldMinor ? `<div class="tot-row"><span>Withheld at source</span><span>${escapeHtml(formatMoney(input.withheldMinor, input.currency))}</span></div><div class="tot-row"><span>Invoice settlement before reversals</span><span>${escapeHtml(formatMoney(input.amountMinor + input.withheldMinor, input.currency))}</span></div>` : ''}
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
    </div>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PAYMENT RECEIPT ${escapeHtml(input.receiptNumber)}</title>
    <style>${getTemplateCss(input.templateKey, accent, paper.cssSize, input.status)}${printStyle(accent)}</style>
    <script src="/api/v1/public/print-toolbar.js" defer></script>
  </head>
  <body data-template="${escapeHtml(input.templateKey)}" data-paper="${escapeHtml(paper.cssSize)}">
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    <div class="print-toolbar">
      <div>
        <div class="tb-title">PAYMENT RECEIPT ${escapeHtml(input.receiptNumber)} · ${escapeHtml(input.workspace.name)}</div>
        <div class="tb-sub">Invoice ${escapeHtml(input.invoiceNumber)} · ${escapeHtml(formatMoney(input.amountMinor, input.currency))}</div>
      </div>
      <div class="tb-actions">
        <button type="button" class="tb-btn" data-print-trigger="1">Print / Save PDF</button>
      </div>
    </div>
    <div class="sheet">
      ${isClassic ? '<div class="classic-top-rule"></div>' : !isBold ? '<div class="accent-bar"></div>' : ''}
      <div class="doc">
        ${headerHtml}
        ${isBold ? `<div class="bold-body">${innerContent}</div>` : innerContent}
      </div>
    </div>
  </body>
</html>`;
}
