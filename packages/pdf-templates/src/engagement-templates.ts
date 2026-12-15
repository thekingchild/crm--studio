import { printStyle } from './print-style.js';
import sanitizeHtmlLib from 'sanitize-html';
import { formatMoney, type PaperSize, type ProposalBlock, type TaxBreakdownEntry } from '@crm-studio/shared';
import { renderQrCodeSvg } from './qr.js';
import { escapeHtml, safeCssHexColor } from './studio-minimal.js';
import { getPaperDimensions, resolveWatermark } from './templates.js';

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const SAFE_RELATIVE_LOGO_RE = /^\/api\/v1\/public\/logos\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/;
const PRIVATE_HOST_RE =
  /^(?:localhost|localhost\.localdomain|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|\[?::ffff:.*\]?|\[?f[cd][0-9a-f]{2}:.*\]?|\[?fe[89ab][0-9a-f]:.*\]?|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|metadata\.google\.internal|metadata\.goog|instance-data)$/i;
const NUMERIC_OR_HEX_IP_RE = /^(?:0x[0-9a-f]+|\d+|0[0-7]+(?:\.0?[0-7]+){0,3})$/i;

export function isSafePdfImageSrc(raw: string): boolean {
  const src = raw.trim();
  if (!src) return false;
  if (src.toLowerCase().startsWith('data:')) {
    return SAFE_DATA_IMAGE_RE.test(src);
  }
  if (SAFE_RELATIVE_LOGO_RE.test(src)) {
    return true;
  }
  try {
    const parsed = new URL(src);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || !host.includes('.')) return false; // Block single-label internal Docker/K8s hostnames
    if (PRIVATE_HOST_RE.test(host) || NUMERIC_OR_HEX_IP_RE.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizeRichHtml(raw: string): string {
  if (!raw) return '';
  return sanitizeHtmlLib(raw, {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'br',
      'hr',
      'blockquote',
      'pre',
      'code',
      'ul',
      'ol',
      'li',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'del',
      'sub',
      'sup',
      'small',
      'mark',
      'span',
      'div',
      'a',
      'img',
      'table',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
    ],
    disallowedTagsMode: 'discard',
    allowedAttributes: {
      '*': ['class', 'title'],
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height'],
      th: ['colspan', 'rowspan', 'align'],
      td: ['colspan', 'rowspan', 'align'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
    },
    allowProtocolRelative: false,
    transformTags: {
      img: (tagName, attribs) => {
        const next = { ...attribs };
        if (!isSafePdfImageSrc(next.src ?? '')) {
          delete next.src;
        }
        return { tagName, attribs: next };
      },
    },
  });
}

export interface PdfProposalRenderInput {
  paperSize?: PaperSize;
  proposalNumber: string;
  title: string;
  status: string;
  issueDate: string;
  expiryDate: string;
  currency: string;
  publicUrl?: string;
  workspace: {
    name: string;
    brandColor: string;
    logoUrl?: string | null;
    companyAddress?: string;
    footerText?: string;
  };
  customer: {
    companyName: string;
    email?: string;
    phone?: string;
    billingAddress?: Record<string, string>;
  };
  blocks: ProposalBlock[];
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
  signature?: {
    name: string;
    email?: string;
    title?: string;
    signedAt: string;
    signatureType: 'drawn' | 'typed';
    signatureData: string;
    ipAddress?: string | null;
    documentHash?: string | null;
  } | null;
}

export interface PdfContractRenderInput {
  paperSize?: PaperSize;
  contractNumber: string;
  title: string;
  contractType: string;
  status: string;
  startDate: string;
  endDate: string | null;
  autoRenew: boolean;
  valueMinor: number;
  currency: string;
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
  bodyHtml: string;
  terms?: string;
  documentHash: string;
  certificateHash?: string | null;
  signature?: {
    name: string;
    email: string;
    title?: string;
    signedAt: string;
    signatureType: 'drawn' | 'typed';
    signatureData: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  } | null;
  countersignature?: {
    name: string;
    title?: string;
    signedAt: string;
    signatureData: string;
  } | null;
}

function renderSignatureVisual(type: 'drawn' | 'typed', data: string): string {
  if (type === 'drawn' && SAFE_DATA_IMAGE_RE.test(data.trim())) {
    return `<img src="${escapeHtml(data.trim())}" alt="Signature" style="max-height:56px;max-width:240px;object-fit:contain;display:block;" />`;
  }
  return `<div class="sig-typed">${escapeHtml(data)}</div>`;
}

export function renderProposalHtml(input: PdfProposalRenderInput): string {
  const accent = safeCssHexColor(input.workspace.brandColor);
  const dims = getPaperDimensions(input.paperSize ?? 'A4');
  const watermark = resolveWatermark(input.status);
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 76) : '';

  const hasCoverBlock = input.blocks.some(b => b.type === 'cover');
  const fallbackCoverHtml = !hasCoverBlock
    ? `<section class="cover-card" style="border-top:5px solid ${escapeHtml(accent)};">
        <div class="cover-top">
          <div>
            ${input.workspace.logoUrl && isSafePdfImageSrc(input.workspace.logoUrl) ? `<div class="brand-logo-wrap"><img class="brand-logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" /></div>` : ''}
            <div class="badge" style="color:${escapeHtml(accent)};background:${escapeHtml(accent)}14;">PROPOSAL</div>
            <h1 class="cover-title">${escapeHtml(input.title)}</h1>
          </div>
          <div class="cover-meta">
            <div class="mono">${escapeHtml(input.proposalNumber)}</div>
            <div>Issued: ${escapeHtml(input.issueDate)}</div>
            ${input.expiryDate ? `<div>Valid until: ${escapeHtml(input.expiryDate)}</div>` : ''}
          </div>
        </div>
        <div class="cover-parties">
          <div><span class="lbl">Prepared for</span><strong>${escapeHtml(input.customer.companyName)}</strong></div>
          <div><span class="lbl">Prepared by</span><strong>${escapeHtml(input.workspace.name)}</strong></div>
          <div><span class="lbl">Estimated Investment</span><strong>${escapeHtml(formatMoney(input.totalMinor, input.currency))}</strong></div>
        </div>
      </section>`
    : '';

  const renderedBlocks = input.blocks
    .map(block => {
      if (block.type === 'cover') {
        const coverAccent = safeCssHexColor(block.accentColor, accent);
        return `<section class="cover-card" style="border-top:5px solid ${escapeHtml(coverAccent)};">
          <div class="cover-top">
            <div>
              ${input.workspace.logoUrl && isSafePdfImageSrc(input.workspace.logoUrl) ? `<div class="brand-logo-wrap"><img class="brand-logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" /></div>` : ''}
              <div class="badge" style="color:${escapeHtml(coverAccent)};background:${escapeHtml(coverAccent)}14;">${escapeHtml(block.badgeText || 'PROPOSAL')}</div>
              <h1 class="cover-title">${escapeHtml(block.title || input.title)}</h1>
              ${block.subtitle ? `<p class="cover-sub">${escapeHtml(block.subtitle)}</p>` : ''}
            </div>
            <div class="cover-meta">
              <div class="mono">${escapeHtml(input.proposalNumber)}</div>
              <div>Issued: ${escapeHtml(input.issueDate)}</div>
              <div>Valid until: ${escapeHtml(input.expiryDate)}</div>
            </div>
          </div>
          ${block.coverImageUrl && isSafePdfImageSrc(block.coverImageUrl) ? `<div class="cover-img-wrap"><img src="${escapeHtml(block.coverImageUrl)}" alt="" class="cover-img" /></div>` : ''}
          <div class="cover-parties">
            <div><span class="lbl">Prepared for</span><strong>${escapeHtml(block.preparedFor || input.customer.companyName)}</strong></div>
            <div><span class="lbl">Prepared by</span><strong>${escapeHtml(block.preparedBy || input.workspace.name)}</strong></div>
            <div><span class="lbl">Estimated Investment</span><strong>${escapeHtml(formatMoney(input.totalMinor, input.currency))}</strong></div>
          </div>
        </section>`;
      }

      if (block.type === 'rich_text') {
        return `<section class="block">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          <div class="prose">${sanitizeRichHtml(block.html)}</div>
        </section>`;
      }

      if (block.type === 'pricing_table') {
        const rows = block.items
          .map(item => {
            const excluded = item.isOptional && !item.isSelected;
            const lineSub = Math.round(item.quantity * item.unitPriceMinor);
            const disc = Math.round((lineSub * (item.discountBps ?? 0)) / 10_000);
            const net = Math.max(0, lineSub - disc);
            return `<tr class="${excluded ? 'excluded' : ''}">
              <td>
                <div class="item-name">${escapeHtml(item.name)}${item.isOptional ? ` <span class="pill">${excluded ? 'Optional · Excluded' : 'Optional · Selected'}</span>` : ''}</div>
                ${item.description ? `<div class="item-desc">${escapeHtml(item.description)}</div>` : ''}
              </td>
              <td class="num">${item.quantity} ${escapeHtml(item.unit)}</td>
              <td class="num">${escapeHtml(formatMoney(item.unitPriceMinor, input.currency))}</td>
              <td class="num strong">${escapeHtml(formatMoney(net, input.currency))}</td>
            </tr>`;
          })
          .join('');
        return `<section class="block">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          ${block.description ? `<p class="muted">${escapeHtml(block.description)}</p>` : ''}
          <table class="pricing">
            <thead>
              <tr><th>Item</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Amount</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </section>`;
      }

      if (block.type === 'milestones') {
        const items = block.items
          .map(
            (m, i) => `<div class="ms-row">
              <div class="ms-num">${i + 1}</div>
              <div class="ms-body">
                <div class="ms-head"><strong>${escapeHtml(m.title)}</strong><span class="ms-dur">${escapeHtml(m.durationLabel || m.dueDate || '')}</span></div>
                ${m.description ? `<div class="muted">${escapeHtml(m.description)}</div>` : ''}
                ${m.deliverable ? `<div class="ms-deliv">Deliverable: ${escapeHtml(m.deliverable)}</div>` : ''}
              </div>
            </div>`,
          )
          .join('');
        return `<section class="block">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          <div class="ms-list">${items}</div>
        </section>`;
      }

      if (block.type === 'image_gallery') {
        const imgs = block.images
          .filter(img => isSafePdfImageSrc(img.url))
          .map(
            img => `<figure class="gal-item">
              <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.caption)}" />
              ${img.caption ? `<figcaption>${escapeHtml(img.caption)}</figcaption>` : ''}
            </figure>`,
          )
          .join('');
        return `<section class="block">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          <div class="gal-grid cols-${block.columns ?? 2}">${imgs}</div>
        </section>`;
      }

      if (block.type === 'terms') {
        return `<section class="block terms-box">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          <div class="prose">${sanitizeRichHtml(block.html)}</div>
        </section>`;
      }

      if (block.type === 'signature') {
        return `<section class="block sig-block">
          ${block.heading ? `<h2>${escapeHtml(block.heading)}</h2>` : ''}
          ${
            input.signature
              ? `<div class="signed-card">
                  <div class="signed-badge">ELECTRONICALLY ACCEPTED</div>
                  ${renderSignatureVisual(input.signature.signatureType, input.signature.signatureData)}
                  <div class="signed-meta">
                    <div><strong>${escapeHtml(input.signature.name)}</strong>${input.signature.title ? ` · ${escapeHtml(input.signature.title)}` : ''}</div>
                    ${input.signature.email ? `<div>${escapeHtml(input.signature.email)}</div>` : ''}
                    <div>Signed: ${escapeHtml(input.signature.signedAt)}${input.signature.ipAddress ? ` · IP ${escapeHtml(input.signature.ipAddress)}` : ''}</div>
                    ${input.signature.documentHash ? `<div class="mono hash">SHA-256: ${escapeHtml(input.signature.documentHash)}</div>` : ''}
                  </div>
                </div>`
              : `<p class="muted">${escapeHtml(block.prompt || 'Awaiting client acceptance and signature.')}</p>
                 <div class="sig-lines">
                   <div><div class="line"></div><span>Authorized Signature</span></div>
                   <div><div class="line"></div><span>Name & Date</span></div>
                 </div>`
          }
        </section>`;
      }

      return '';
    })
    .join('\n');

  const taxRows = input.taxBreakdown
    .map(
      t =>
        `<div class="tot-row"><span>${escapeHtml(t.name)} (${(t.rateBps / 100).toFixed(2)}%)</span><span>${escapeHtml(formatMoney(t.amountMinor, input.currency))}</span></div>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.proposalNumber)} — ${escapeHtml(input.title)}</title>
<script src="/api/v1/public/print-toolbar.js" defer></script>
<style>
  @page { size: ${dims.cssSize}; margin: 0.4in; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f1d1a; background: #fff; font-size: 11px; line-height: 1.55; margin: 0; position: relative; }
  .print-toolbar { display: none; }
  @media screen {
    body { background: #eef2f6; padding: 20px 14px 48px; }
    .print-toolbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; max-width: 840px; margin: 0 auto 14px; padding: 10px 16px; background: #fff; border: 1px solid #dbe2ea; border-radius: 10px; }
    .tb-btn { appearance: none; border: none; background: ${escapeHtml(accent)}; color: #fff; font-size: 12px; font-weight: 600; padding: 7px 14px; border-radius: 7px; cursor: pointer; }
    .doc { max-width: 840px; margin: 0 auto; background: #fff; padding: 28px 32px; border-radius: 12px; border: 1px solid #dbe2ea; box-shadow: 0 10px 28px rgba(15,23,42,0.07); }
  }
  @media print { .print-toolbar { display: none !important; } }
  @media screen and (max-width: 640px) {
    .doc { padding: 18px 14px; }
    .cover-top, .totals-wrap { flex-direction: column; align-items: stretch; }
    .cover-meta { text-align: left !important; }
    .cover-parties { grid-template-columns: 1fr !important; }
    .totals { width: 100% !important; }
  }
  .brand-logo-wrap { margin-bottom: 10px; }
  .brand-logo { max-height: 48px; max-width: 190px; width: auto; height: auto; object-fit: contain; display: block; }
  .wm { position: fixed; top: 44%; left: 50%; transform: translate(-50%,-50%) rotate(-32deg); font-size: 76px; font-weight: 800; letter-spacing: 0.12em; color: rgba(31,29,26,0.05); pointer-events: none; z-index: 0; }
  .doc { position: relative; z-index: 1; }
  .cover-card { border: 1px solid #e6e3dc; border-radius: 10px; padding: 20px; margin-bottom: 18px; background: #faf9f6; }
  .cover-top { display: flex; justify-content: space-between; gap: 16px; }
  .badge { display: inline-block; font-size: 9px; font-weight: 700; letter-spacing: 0.08em; padding: 3px 8px; border-radius: 999px; margin-bottom: 8px; }
  .cover-title { font-size: 22px; margin: 0 0 6px; letter-spacing: -0.02em; line-height: 1.2; }
  .cover-sub { margin: 0; color: #5f5b54; font-size: 12px; }
  .cover-meta { text-align: right; color: #5f5b54; font-size: 10.5px; white-space: nowrap; }
  .mono { font-family: 'Geist Mono', ui-monospace, monospace; }
  .cover-img-wrap { margin-top: 14px; border-radius: 8px; overflow: hidden; max-height: 180px; }
  .cover-img { width: 100%; height: 180px; object-fit: cover; display: block; }
  .cover-parties { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 16px; padding-top: 12px; border-top: 1px solid #e6e3dc; }
  .lbl { display: block; font-size: 9px; text-transform: uppercase; letter-spacing: 0.06em; color: #7a766d; margin-bottom: 2px; }
  .block { margin-bottom: 18px; page-break-inside: avoid; }
  h2 { font-size: 14px; margin: 0 0 8px; padding-bottom: 4px; border-bottom: 1px solid #ece9e2; color: #1f1d1a; }
  .muted { color: #6b6760; }
  .prose p { margin: 0 0 8px; }
  .prose ul, .prose ol { margin: 0 0 8px; padding-left: 18px; }
  table.pricing { width: 100%; border-collapse: collapse; margin-top: 8px; }
  table.pricing th { text-align: left; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.05em; color: #7a766d; border-bottom: 1px solid #d9d5cc; padding: 6px 8px; }
  table.pricing td { padding: 8px; border-bottom: 1px solid #efede7; vertical-align: top; }
  table.pricing tr.excluded td { opacity: 0.45; text-decoration: line-through; }
  .num { text-align: right; white-space: nowrap; }
  .strong { font-weight: 600; }
  .item-name { font-weight: 600; }
  .item-desc { font-size: 10px; color: #6b6760; margin-top: 2px; }
  .pill { font-size: 9px; padding: 1px 6px; border-radius: 999px; background: #efede7; color: #4a4640; font-weight: 500; margin-left: 4px; }
  .totals-wrap { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; margin: 14px 0 18px; padding: 14px; border: 1px solid #e6e3dc; border-radius: 8px; background: #faf9f6; }
  .totals { width: 260px; margin-left: auto; }
  .tot-row { display: flex; justify-content: space-between; padding: 3px 0; font-size: 11px; }
  .tot-grand { border-top: 1.5px solid #1f1d1a; margin-top: 6px; padding-top: 6px; font-size: 13px; font-weight: 700; color: ${escapeHtml(accent)}; }
  .ms-list { display: flex; flex-direction: column; gap: 8px; }
  .ms-row { display: flex; gap: 10px; padding: 8px 10px; border: 1px solid #ece9e2; border-radius: 8px; }
  .ms-num { width: 22px; height: 22px; border-radius: 50%; background: ${escapeHtml(accent)}; color: #fff; font-weight: 700; font-size: 10px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .ms-body { flex: 1; }
  .ms-head { display: flex; justify-content: space-between; gap: 8px; }
  .ms-dur { font-size: 10px; color: #5f5b54; font-weight: 600; }
  .ms-deliv { font-size: 10px; color: ${escapeHtml(accent)}; margin-top: 2px; }
  .gal-grid { display: grid; gap: 10px; }
  .gal-grid.cols-2 { grid-template-columns: repeat(2, 1fr); }
  .gal-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
  .gal-item { margin: 0; border: 1px solid #ece9e2; border-radius: 6px; overflow: hidden; }
  .gal-item img { width: 100%; height: 130px; object-fit: cover; display: block; }
  .gal-item figcaption { padding: 5px 8px; font-size: 9.5px; color: #5f5b54; }
  .terms-box { padding: 12px 14px; background: #faf9f6; border: 1px solid #ece9e2; border-radius: 8px; }
  .signed-card { border: 1.5px solid #2e7d52; background: #f3fbf6; border-radius: 8px; padding: 14px; }
  .signed-badge { display: inline-block; font-size: 9px; font-weight: 700; letter-spacing: 0.08em; color: #2e7d52; margin-bottom: 8px; }
  .sig-typed { font-family: 'Georgia', serif; font-style: italic; font-size: 24px; color: #1f1d1a; margin: 4px 0 8px; }
  .signed-meta { font-size: 10px; color: #4a4640; margin-top: 6px; }
  .hash { font-size: 8.5px; color: #6b6760; word-break: break-all; margin-top: 3px; }
  .sig-lines { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 28px; }
  .sig-lines .line { border-bottom: 1px solid #9c978d; height: 24px; margin-bottom: 4px; }
  .sig-lines span { font-size: 9.5px; color: #6b6760; }
  .foot { margin-top: 18px; padding-top: 10px; border-top: 1px solid #ece9e2; font-size: 9.5px; color: #7a766d; display: flex; justify-content: space-between; }
${printStyle(accent)}</style>
</head>
<body>
${watermark ? `<div class="wm">${escapeHtml(watermark)}</div>` : ''}
<div class="print-toolbar">
  <strong>${escapeHtml(input.proposalNumber)} · ${escapeHtml(input.title)}</strong>
  <button type="button" class="tb-btn" data-print-trigger="1">Print / Save PDF</button>
</div>
<div class="doc">
  ${fallbackCoverHtml}
  ${renderedBlocks}
  <div class="totals-wrap">
    ${qrSvg ? `<div style="display:flex;align-items:center;gap:10px;">${qrSvg}<div style="font-size:9.5px;color:#6b6760;">Scan to view interactive<br/>proposal online</div></div>` : '<div></div>'}
    <div class="totals">
      <div class="tot-row"><span>Subtotal</span><span>${escapeHtml(formatMoney(input.subtotalMinor, input.currency))}</span></div>
      ${input.discountMinor > 0 ? `<div class="tot-row"><span>Discount</span><span>-${escapeHtml(formatMoney(input.discountMinor, input.currency))}</span></div>` : ''}
      ${taxRows}
      ${input.adjustmentMinor !== 0 ? `<div class="tot-row"><span>Adjustment</span><span>${escapeHtml(formatMoney(input.adjustmentMinor, input.currency))}</span></div>` : ''}
      <div class="tot-row tot-grand"><span>Total Investment</span><span>${escapeHtml(formatMoney(input.totalMinor, input.currency))}</span></div>
    </div>
  </div>
  <footer class="foot">
    <span>${escapeHtml(input.workspace.name)}${input.workspace.companyAddress ? ` · ${escapeHtml(input.workspace.companyAddress)}` : ''}</span>
    <span>${escapeHtml(input.workspace.footerText || 'Prepared with CRM Studio')}</span>
  </footer>
</div>
</body>
</html>`;
}

export function renderContractHtml(input: PdfContractRenderInput): string {
  const accent = safeCssHexColor(input.workspace.brandColor);
  const dims = getPaperDimensions(input.paperSize ?? 'A4');
  const watermark = input.status === 'draft' ? 'DRAFT' : input.status === 'terminated' ? 'TERMINATED' : input.status === 'expired' ? 'EXPIRED' : null;
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 74) : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.contractNumber)} — ${escapeHtml(input.title)}</title>
<script src="/api/v1/public/print-toolbar.js" defer></script>
<style>
  @page { size: ${dims.cssSize}; margin: 0.45in; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f1d1a; background: #fff; font-size: 11px; line-height: 1.6; margin: 0; }
  .print-toolbar { display: none; }
  .contract-sheet { position: relative; z-index: 1; }
  .brand-logo { max-height: 44px; max-width: 180px; width: auto; height: auto; object-fit: contain; display: inline-block; margin-bottom: 6px; }
  @media screen {
    body { background: #eef2f6; padding: 20px 14px 48px; }
    .print-toolbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; max-width: 840px; margin: 0 auto 14px; padding: 10px 16px; background: #fff; border: 1px solid #dbe2ea; border-radius: 10px; }
    .tb-btn { appearance: none; border: none; background: ${escapeHtml(accent)}; color: #fff; font-size: 12px; font-weight: 600; padding: 7px 14px; border-radius: 7px; cursor: pointer; }
    .contract-sheet { max-width: 840px; margin: 0 auto; background: #fff; padding: 28px 34px; border-radius: 12px; border: 1px solid #dbe2ea; box-shadow: 0 10px 28px rgba(15,23,42,0.07); }
  }
  @media print { .print-toolbar { display: none !important; } }
  @media screen and (max-width: 640px) {
    .contract-sheet { padding: 18px 14px; }
    .hdr { flex-direction: column; gap: 10px; }
    .grid2, .meta-bar, .sig-grid { grid-template-columns: 1fr !important; }
  }
  .wm { position: fixed; top: 44%; left: 50%; transform: translate(-50%,-50%) rotate(-30deg); font-size: 72px; font-weight: 800; letter-spacing: 0.12em; color: rgba(31,29,26,0.05); pointer-events: none; }
  .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid ${escapeHtml(accent)}; padding-bottom: 12px; margin-bottom: 16px; }
  .kind { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: ${escapeHtml(accent)}; }
  h1 { font-size: 20px; margin: 4px 0 2px; letter-spacing: -0.02em; }
  .mono { font-family: 'Geist Mono', ui-monospace, monospace; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 16px; }
  .box { border: 1px solid #e6e3dc; border-radius: 8px; padding: 11px 13px; background: #faf9f6; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.06em; color: #7a766d; display: block; margin-bottom: 3px; }
  .meta-bar { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; padding: 10px 12px; border: 1px solid #e6e3dc; border-radius: 8px; margin-bottom: 18px; }
  .prose { margin-bottom: 20px; }
  .prose h1, .prose h2, .prose h3 { margin: 14px 0 6px; font-size: 13px; }
  .prose p { margin: 0 0 8px; }
  .terms { padding: 12px 14px; border: 1px solid #ece9e2; border-radius: 8px; background: #faf9f6; margin-bottom: 20px; }
  .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 18px; page-break-inside: avoid; }
  .sig-box { border: 1px solid #d9d5cc; border-radius: 8px; padding: 14px; min-height: 130px; }
  .sig-box.signed { border-color: #2e7d52; background: #f3fbf6; }
  .sig-typed { font-family: 'Georgia', serif; font-style: italic; font-size: 22px; margin: 6px 0; }
  .audit { margin-top: 18px; padding: 12px 14px; border: 1px solid #d9d5cc; border-radius: 8px; background: #f8f7f4; font-size: 9.5px; display: flex; justify-content: space-between; align-items: center; gap: 12px; page-break-inside: avoid; }
  .hash { font-size: 8.5px; color: #5f5b54; word-break: break-all; }
${printStyle(accent)}</style>
</head>
<body>
${watermark ? `<div class="wm">${escapeHtml(watermark)}</div>` : ''}
<div class="print-toolbar">
  <strong>${escapeHtml(input.contractNumber)} · ${escapeHtml(input.title)}</strong>
  <button type="button" class="tb-btn" data-print-trigger="1">Print / Save PDF</button>
</div>
<div class="contract-sheet">
<header class="hdr">
  <div>
    <div class="kind">${escapeHtml(input.contractType)}</div>
    <h1>${escapeHtml(input.title)}</h1>
    <div class="mono" style="color:#6b6760;">${escapeHtml(input.contractNumber)}</div>
  </div>
  <div style="text-align:right;color:#5f5b54;font-size:10px;">
    ${input.workspace.logoUrl && isSafePdfImageSrc(input.workspace.logoUrl) ? `<img class="brand-logo" src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" />` : ''}
    <div><strong>${escapeHtml(input.workspace.name)}</strong></div>
    ${input.workspace.companyAddress ? `<div>${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
    ${input.workspace.taxId ? `<div>Tax ID: ${escapeHtml(input.workspace.taxId)}</div>` : ''}
  </div>
</header>

<div class="grid2">
  <div class="box">
    <span class="lbl">Provider / Service Party</span>
    <strong>${escapeHtml(input.workspace.name)}</strong>
    ${input.workspace.companyAddress ? `<div style="color:#5f5b54;">${escapeHtml(input.workspace.companyAddress)}</div>` : ''}
  </div>
  <div class="box">
    <span class="lbl">Client / Counterparty</span>
    <strong>${escapeHtml(input.customer.companyName)}</strong>
    ${input.customer.email ? `<div style="color:#5f5b54;">${escapeHtml(input.customer.email)}</div>` : ''}
    ${input.customer.taxId ? `<div style="color:#5f5b54;">Tax ID: ${escapeHtml(input.customer.taxId)}</div>` : ''}
  </div>
</div>

<div class="meta-bar">
  <div><span class="lbl">Effective Start</span><strong>${escapeHtml(input.startDate)}</strong></div>
  <div><span class="lbl">End Date</span><strong>${escapeHtml(input.endDate || 'Open-ended')}</strong></div>
  <div><span class="lbl">Contract Value</span><strong>${escapeHtml(formatMoney(input.valueMinor, input.currency))}</strong></div>
  <div><span class="lbl">Renewal</span><strong>${input.autoRenew ? 'Auto-renew' : 'Manual renewal'}</strong></div>
</div>

<main class="prose">${sanitizeRichHtml(input.bodyHtml)}</main>

${input.terms ? `<section class="terms"><span class="lbl">Additional Terms</span><div>${escapeHtml(input.terms).replace(/\n/g, '<br/>')}</div></section>` : ''}

<section class="sig-grid">
  <div class="sig-box ${input.signature ? 'signed' : ''}">
    <span class="lbl">Client Signature (${escapeHtml(input.customer.companyName)})</span>
    ${
      input.signature
        ? `${renderSignatureVisual(input.signature.signatureType, input.signature.signatureData)}
           <div><strong>${escapeHtml(input.signature.name)}</strong>${input.signature.title ? ` · ${escapeHtml(input.signature.title)}` : ''}</div>
           <div style="font-size:9.5px;color:#5f5b54;">${escapeHtml(input.signature.email)}</div>
           <div style="font-size:9.5px;color:#2e7d52;margin-top:4px;">Signed UTC: ${escapeHtml(input.signature.signedAt)}</div>`
        : `<div style="height:56px;border-bottom:1px solid #aaa;margin:12px 0 6px;"></div>
           <div style="font-size:9.5px;color:#6b6760;">Awaiting electronic signature</div>`
    }
  </div>
  <div class="sig-box ${input.countersignature ? 'signed' : ''}">
    <span class="lbl">Provider Countersignature (${escapeHtml(input.workspace.name)})</span>
    ${
      input.countersignature
        ? `${renderSignatureVisual(input.countersignature.signatureData.startsWith('data:image/') ? 'drawn' : 'typed', input.countersignature.signatureData)}
           <div><strong>${escapeHtml(input.countersignature.name)}</strong>${input.countersignature.title ? ` · ${escapeHtml(input.countersignature.title)}` : ''}</div>
           <div style="font-size:9.5px;color:#2e7d52;margin-top:4px;">Countersigned UTC: ${escapeHtml(input.countersignature.signedAt)}</div>`
        : `<div style="height:56px;border-bottom:1px solid #aaa;margin:12px 0 6px;"></div>
           <div style="font-size:9.5px;color:#6b6760;">Authorized Representative</div>`
    }
  </div>
</section>

<section class="audit">
  <div>
    <strong>Cryptographic Integrity & Audit Record</strong>
    <div class="mono hash">Document SHA-256: ${escapeHtml(input.documentHash)}</div>
    ${input.certificateHash ? `<div class="mono hash">Certificate SHA-256: ${escapeHtml(input.certificateHash)}</div>` : ''}
    ${input.signature?.ipAddress ? `<div>Signer IP: ${escapeHtml(input.signature.ipAddress)}</div>` : ''}
  </div>
  ${qrSvg ? `<div>${qrSvg}</div>` : ''}
</section>
</div>
</body>
</html>`;
}

export function renderContractCertificateHtml(input: PdfContractRenderInput): string {
  const accent = safeCssHexColor(input.workspace.brandColor);
  const dims = getPaperDimensions(input.paperSize ?? 'A4');
  const qrSvg = input.publicUrl ? renderQrCodeSvg(input.publicUrl, 96) : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Signature Certificate — ${escapeHtml(input.contractNumber)}</title>
<style>
  @page { size: ${dims.cssSize}; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { font-family: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f1d1a; background: #fff; font-size: 11px; line-height: 1.55; margin: 0; }
  .frame { border: 2px solid ${escapeHtml(accent)}; border-radius: 12px; padding: 24px; }
  .eyebrow { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.12em; color: ${escapeHtml(accent)}; }
  h1 { font-size: 22px; margin: 6px 0 4px; letter-spacing: -0.02em; }
  .sub { color: #5f5b54; margin: 0 0 18px; }
  .mono { font-family: 'Geist Mono', ui-monospace, monospace; }
  .sec { margin-top: 16px; padding-top: 14px; border-top: 1px solid #e6e3dc; }
  .sec h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #5f5b54; margin: 0 0 10px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 6px 8px; border-bottom: 1px solid #efede7; vertical-align: top; }
  td.k { width: 32%; font-weight: 600; color: #5f5b54; }
  .hash-box { padding: 10px 12px; border-radius: 8px; background: #f8f7f4; border: 1px solid #e6e3dc; word-break: break-all; font-size: 9.5px; }
  .sig-typed { font-family: 'Georgia', serif; font-style: italic; font-size: 24px; }
  .seal { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; padding: 14px; border-radius: 8px; background: #f3fbf6; border: 1.5px solid #2e7d52; }
${printStyle(accent)}</style>
</head>
<body>
<div class="frame">
  ${input.workspace.logoUrl && isSafePdfImageSrc(input.workspace.logoUrl) ? `<img src="${escapeHtml(input.workspace.logoUrl)}" alt="${escapeHtml(input.workspace.name)}" style="max-height:42px;max-width:170px;object-fit:contain;display:block;margin-bottom:10px;" />` : ''}
  <div class="eyebrow">Certificate of Electronic Execution & Audit Trail</div>
  <h1>${escapeHtml(input.title)}</h1>
  <p class="sub">Contract <strong class="mono">${escapeHtml(input.contractNumber)}</strong> · Issued by ${escapeHtml(input.workspace.name)}</p>

  <div class="sec">
    <h2>Document Summary</h2>
    <table>
      <tr><td class="k">Contract Number</td><td class="mono">${escapeHtml(input.contractNumber)}</td></tr>
      <tr><td class="k">Contract Type</td><td>${escapeHtml(input.contractType)}</td></tr>
      <tr><td class="k">Parties</td><td>${escapeHtml(input.workspace.name)} &harr; ${escapeHtml(input.customer.companyName)}</td></tr>
      <tr><td class="k">Effective Period</td><td>${escapeHtml(input.startDate)} to ${escapeHtml(input.endDate || 'Open-ended')}</td></tr>
      <tr><td class="k">Contract Value</td><td>${escapeHtml(formatMoney(input.valueMinor, input.currency))}</td></tr>
      <tr><td class="k">Current Status</td><td><strong>${escapeHtml(input.status.toUpperCase())}</strong></td></tr>
    </table>
  </div>

  <div class="sec">
    <h2>Cryptographic Document Integrity</h2>
    <div class="hash-box">
      <div><strong>Document Content SHA-256:</strong> <span class="mono">${escapeHtml(input.documentHash)}</span></div>
      ${input.certificateHash ? `<div style="margin-top:6px;"><strong>Execution Certificate SHA-256:</strong> <span class="mono">${escapeHtml(input.certificateHash)}</span></div>` : ''}
    </div>
  </div>

  <div class="sec">
    <h2>Signer Audit Evidence</h2>
    ${
      input.signature
        ? `<table>
            <tr><td class="k">Signer Full Name</td><td><strong>${escapeHtml(input.signature.name)}</strong></td></tr>
            <tr><td class="k">Signer Email</td><td>${escapeHtml(input.signature.email)}</td></tr>
            ${input.signature.title ? `<tr><td class="k">Signer Title</td><td>${escapeHtml(input.signature.title)}</td></tr>` : ''}
            <tr><td class="k">Signed Timestamp (UTC)</td><td class="mono">${escapeHtml(input.signature.signedAt)}</td></tr>
            <tr><td class="k">Signature Method</td><td>${escapeHtml(input.signature.signatureType.toUpperCase())} Electronic Signature</td></tr>
            <tr><td class="k">Captured Signature</td><td>${renderSignatureVisual(input.signature.signatureType, input.signature.signatureData)}</td></tr>
            <tr><td class="k">Signer IP Address</td><td class="mono">${escapeHtml(input.signature.ipAddress || 'Not captured')}</td></tr>
            <tr><td class="k">Signer User-Agent</td><td style="font-size:9.5px;word-break:break-word;">${escapeHtml(input.signature.userAgent || 'Not captured')}</td></tr>
          </table>`
        : `<p>This contract has not yet been signed by the client.</p>`
    }
  </div>

  ${
    input.countersignature
      ? `<div class="sec">
          <h2>Provider Countersignature</h2>
          <table>
            <tr><td class="k">Authorized Representative</td><td><strong>${escapeHtml(input.countersignature.name)}</strong>${input.countersignature.title ? ` (${escapeHtml(input.countersignature.title)})` : ''}</td></tr>
            <tr><td class="k">Countersigned UTC</td><td class="mono">${escapeHtml(input.countersignature.signedAt)}</td></tr>
            <tr><td class="k">Signature</td><td>${renderSignatureVisual(input.countersignature.signatureData.startsWith('data:image/') ? 'drawn' : 'typed', input.countersignature.signatureData)}</td></tr>
          </table>
        </div>`
      : ''
  }

  <div class="seal">
    <div>
      <strong style="color:#2e7d52;">VERIFIED AUDIT CERTIFICATE</strong>
      <div style="font-size:10px;color:#4a4640;margin-top:3px;">This record certifies the electronic execution of ${escapeHtml(input.contractNumber)} via ${escapeHtml(input.workspace.name)}. Any modification to the contract document invalidates the SHA-256 fingerprint above.</div>
    </div>
    ${qrSvg ? `<div>${qrSvg}</div>` : ''}
  </div>
</div>
</body>
</html>`;
}
