import { printStyle } from './print-style.js';
import { safeCssHexColor } from './studio-minimal.js';

export interface PdfReportRenderInput {
  workspaceName: string;
  brandColor?: string;
  title: string;
  subtitle: string;
  generatedAt: string;
  kpis: Array<{ label: string; value: string }>;
  columns: string[];
  rows: Array<Array<string | number>>;
  footnote?: string;
}

function esc(val: string | number): string {
  return String(val).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderReportHtml(input: PdfReportRenderInput): string {
  const accent = safeCssHexColor(input.brandColor);
  const kpiCards = input.kpis
    .map(
      k => `
      <div class="kpi">
        <div class="kpi-l">${esc(k.label)}</div>
        <div class="kpi-v">${esc(k.value)}</div>
      </div>`,
    )
    .join('');

  const headers = input.columns.map(c => `<th>${esc(c)}</th>`).join('');
  const bodyRows =
    input.rows.length > 0
      ? input.rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${Math.max(1, input.columns.length)}" class="empty">No records for the selected period.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(input.title)} — ${esc(input.workspaceName)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans', sans-serif;
      color: #1c1917;
      background: #ffffff;
      margin: 0;
      padding: 0;
      font-size: 11px;
      line-height: 1.45;
    }
    .hdr {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid ${esc(accent)};
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .brand { font-size: 11px; font-weight: 600; color: ${esc(accent)}; text-transform: uppercase; letter-spacing: 0.06em; }
    h1 { margin: 4px 0 2px; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
    .sub { color: #57534e; font-size: 11.5px; }
    .meta { text-align: right; color: #78716c; font-size: 10px; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    .kpi {
      border: 1px solid #e7e5e4;
      border-radius: 6px;
      padding: 10px 12px;
      background: #fafaf9;
    }
    .kpi-l { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.05em; color: #78716c; margin-bottom: 4px; }
    .kpi-v { font-size: 14px; font-weight: 700; color: #1c1917; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th {
      text-align: left;
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #57534e;
      background: #f5f5f4;
      padding: 8px 8px;
      border-bottom: 1px solid #d6d3d1;
    }
    td {
      padding: 7px 8px;
      border-bottom: 1px solid #e7e5e4;
      font-variant-numeric: tabular-nums;
      vertical-align: top;
    }
    tr:nth-child(even) td { background: #fafaf9; }
    .empty { text-align: center; color: #78716c; padding: 20px; }
    .foot {
      margin-top: 18px;
      padding-top: 10px;
      border-top: 1px solid #e7e5e4;
      font-size: 9.5px;
      color: #78716c;
      display: flex;
      justify-content: space-between;
    }
  ${printStyle(accent)}</style>
</head>
<body>
  <div class="hdr">
    <div>
      <div class="brand">${esc(input.workspaceName)}</div>
      <h1>${esc(input.title)}</h1>
      <div class="sub">${esc(input.subtitle)}</div>
    </div>
    <div class="meta">
      <div>Generated</div>
      <div>${esc(input.generatedAt)}</div>
    </div>
  </div>
  <div class="kpis">${kpiCards}</div>
  <table>
    <thead><tr>${headers}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>
  <div class="foot">
    <span>${esc(input.footnote || 'Reconciled live from CRM Studio financial & operations ledgers.')}</span>
    <span>${esc(input.workspaceName)}</span>
  </div>
</body>
</html>`;
}
