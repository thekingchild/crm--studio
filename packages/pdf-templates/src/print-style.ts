import { safeCssHexColor } from './studio-minimal.js';

// Keep the workspace colour for rules and tints. Mix it with ink for text on white paper.
export function printStyle(color: string) {
  const accent = safeCssHexColor(color);
  return `
 :root{--brand:${accent};--ink:#152e40;--wash:color-mix(in srgb,var(--brand) 7%,white);--deep:color-mix(in srgb,var(--brand) 48%,var(--ink))}
 body{font-variant-numeric:tabular-nums;overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}
 .hdr,.header,.compact-head,.bold-hero,.meta-grid,.meta-bar,.cover-top,.tot-row{gap:16px}
 .hdr>*,.header>*,.compact-head>*,.bold-hero>*,.meta-grid>*,.meta-bar>*,.cover-top>*,.tot-row>*{min-width:0}
 .hdr{border-top:4px solid var(--brand);padding-top:18px;border-bottom:1px solid #cfdbe4}
 .hdr h1,.cover-title{font-size:26px;letter-spacing:-.035em;color:var(--ink);line-height:1.15}
 .kind,.lbl,.kpi-l,.label{letter-spacing:.1em;color:var(--deep)}
 .cover-card,.meta-bar,.hash-box,.kpi:not(.accent){background:var(--wash);border:0;border-left:3px solid var(--brand);border-radius:0}
 .contract-sheet .box,.terms-box,.contract-sheet .terms{border:0;border-radius:0;background:#f5f8fa}
 .prose{line-height:1.65;color:#243c4e}
 .prose h2,.prose h3{font-size:15px;letter-spacing:-.015em;color:var(--deep)}
 .prose hr{border:0;border-top:1px solid #dbe4eb;margin:18px 0}
 .prose img{max-width:100%;height:auto}
 .sheet .qr-card{border:0;background:transparent;padding:0;gap:12px}
 .qr-card svg{display:block;flex:none}
 .qr-card .qr-text{word-break:normal;line-height:1.45}
 .footer,.foot{gap:16px;align-items:center;color:#526577}
 .sheet table.items td.num:last-child{font-weight:700}
 .sheet .tot-row{align-items:baseline}
 .sheet .tot-row .num{font-variant-numeric:tabular-nums;text-align:right}
 .sheet .tot-row.due{font-size:15px;line-height:1.25}
 .sheet .receipt-hero{background:var(--wash);border:0;border-left:4px solid var(--brand);border-radius:0;color:var(--ink)}
 .sheet .receipt-hero .rh-amount{color:var(--deep)}
 .sheet .notes-box,.sheet .bank-box{padding:10px 0;border:0;border-top:1px solid #dbe4eb;border-radius:0;background:transparent}
 .sheet .bank-box pre{overflow-wrap:anywhere;white-space:pre-wrap}
 body[data-template=studio_minimal] .doc-title{color:var(--ink);font-size:30px;font-weight:750;letter-spacing:-.025em;line-height:1.2}
 body[data-template=studio_minimal] .doc-num{color:var(--deep);font-size:15px}
 body[data-template=studio_minimal] .accent-bar{height:5px;background:linear-gradient(90deg,var(--brand) 24%,var(--ink) 24%)}
 body[data-template=studio_minimal] .header{padding-bottom:18px}
 body[data-template=studio_minimal] .meta-grid{border:0;padding-bottom:0;margin-top:18px}
 body[data-template=studio_minimal] table.items th{color:white;background:var(--ink);border:none;padding:11px 10px;letter-spacing:.06em}
 body[data-template=studio_minimal] table.items td{border-bottom:1px solid #e2e9ef;padding:9px 10px}
 body[data-template=studio_minimal] .tot-row.due{border-radius:0;background:var(--wash);border-color:var(--brand)}
 .amount-line{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin-top:14px;padding:10px 14px;border-left:3px solid var(--brand);background:var(--wash);color:var(--deep)}
 .amount-line span{font-size:10px;text-transform:uppercase;letter-spacing:.1em;font-weight:700}
 .amount-line strong{font-size:19px;letter-spacing:-.02em;text-align:right}
 body[data-template=compact] .amount-line{padding:5px 10px;margin-top:8px}
 body[data-template=compact] .amount-line strong{font-size:14px}
 body[data-template=executive_classic] .amount-line{background:white;border:solid var(--ink);border-width:1px 0;color:var(--ink)}
 body[data-template=bold_brand] .bold-hero{background:linear-gradient(120deg,var(--ink),var(--deep))}
 body[data-template=bold_brand] .kpi-strip{grid-template-columns:repeat(4,minmax(0,1fr))}
 body[data-template=bold_brand] .kpi-val{white-space:normal;overflow-wrap:anywhere}
 @media print{
  @page{margin:12mm 12mm 16mm;@bottom-right{content:counter(page) "  /  " counter(pages);font:9px Arial;color:#62748a}}
  .sheet{overflow:visible}
  .sheet .tot-row{gap:6px;flex-wrap:wrap}
  .sheet .tot-row .num{margin-left:auto}
  body[data-template=compact] .sheet .tot-row.due{font-size:12px}
  .sheet .footer{margin-top:14px;padding-top:9px}
  .sheet .summary-wrap{margin-top:16px}
  .sheet .notes-box{margin-top:12px;padding:7px 0}
  .sheet table.items td{padding-block:9px}
  body[data-template=compact] .sheet table.items td{padding-block:5px}
  body[data-template=bold_brand] .sheet .bold-hero{padding:18px 22px}
  body[data-template=bold_brand] .sheet .kpi-strip{margin:0 0 14px;padding:10px 15px;box-shadow:none}
  body[data-template=bold_brand] .sheet .totals{padding:10px 14px}
  body[data-template=bold_brand] .sheet .meta-card{padding-block:10px}
  body[data-template=bold_brand] .sheet .bold-body{padding:0}
  body[data-template=executive_classic] .sheet .meta-card{padding-block:10px}
  body[data-template=executive_classic] .sheet .header{padding-bottom:12px}
  .sheet .doc{padding-top:14px}
  body[data-template=bold_brand] .sheet .doc{padding-top:0}
  thead{display:table-header-group}
  tr,.totals,.sig-grid,.hash-box,.seal,.foot,.footer,.amount-line,.meta-grid,.hdr,.header,.kpi,.signed-card{break-inside:avoid}
  h1,h2,h3,.label,.section-row{break-after:avoid}
  p,li{orphans:3;widows:3}
  .block:has(.prose),.block:has(table){break-inside:auto}
  .sheet table.items td.num{white-space:normal;word-break:normal;overflow-wrap:anywhere;min-width:54px}
  .sheet table.items td:not(.num){min-width:26%}
  .sheet table.items th.num{white-space:normal;overflow-wrap:normal}
  .sheet .totals{max-width:48%}
  .sheet .left-box{min-width:0}
 }
 `;
}
