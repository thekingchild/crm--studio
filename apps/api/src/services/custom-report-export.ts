import { toCsv, type CustomReportPreview, type CustomReportQuery, type ReportSchedule } from '@crm-studio/shared';
import { customTable } from './collections-report.js';
import type { PdfService } from './pdf-service.js';
import { reportWorkbook } from './report-workbook.js';

export const exportTypes = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  html: 'text/html; charset=utf-8',
};

export async function exportCustomReport(
  report: CustomReportPreview,
  custom: CustomReportQuery,
  format: ReportSchedule['format'] | 'html',
  workspace: { name: string; brandColor: string },
  pdf: PdfService,
  title = 'Custom collections report',
) {
  const { columns, rows, coverage } = customTable(report, custom);
  const base = `collections_${report.range.from}_${report.range.to}`;
  const filename = base + '.' + format;
  if (format === 'csv') {
    const csv = toCsv([...columns, 'Observation'], rows.length ? rows.map(row => [...row, coverage]) : [[...columns.map(() => ''), coverage]]);
    return { filename, bytes: Buffer.from(csv) };
  }
  if (format === 'xlsx') return { filename, bytes: reportWorkbook(report, custom, columns, coverage) };
  const input = {
    workspaceName: workspace.name,
    brandColor: workspace.brandColor,
    generatedAt: new Date().toISOString(),
    title,
    subtitle: `${report.range.from} to ${report.range.to} · ${coverage}`,
    kpis: [],
    columns,
    rows,
    footnote: 'Amounts use invoice currency, net of completed refunds. Average days includes only full payments through day 30.',
  };
  if (format === 'html') return { filename, bytes: Buffer.from(pdf.renderReportHtml(input)) };
  return pdf.renderReportPdf(input, base);
}
