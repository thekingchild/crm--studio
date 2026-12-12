import { strToU8, zipSync } from 'fflate';
import { collectionMeasures, getCurrencyDecimals, type CustomReportPreview, type CustomReportQuery } from '@crm-studio/shared';

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';

// Explicit inline strings keep formula-like names literal, including leading whitespace.
function stringCell(value: string) {
  const escaped = Array.from(value)
    .filter(c => c.charCodeAt(0) >= 32)
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return `<c t="inlineStr"><is><t xml:space="preserve">${escaped}</t></is></c>`;
}
function numericCell(value: number | null, decimals: number) {
  if (value === null) return stringCell('N/A');
  const digits = String(value).padStart(decimals + 1, '0');
  const literal = decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits;
  // Excel only preserves 15 significant digits in numeric cells.
  return digits.length > 15 ? stringCell(literal) : `<c t="n"><v>${literal}</v></c>`;
}

export function reportWorkbook(report: CustomReportPreview, query: CustomReportQuery, columns: string[], coverage: string) {
  const rows = report.rows.map(row => {
    const range = report[row.period]!;
    const labels = [`${range.from} to ${range.to}`, row.label, row.currency].map(stringCell);
    const values = row.values.map((value, index) =>
      numericCell(value, collectionMeasures[query.measures[index]!].unit === 'money' ? getCurrencyDecimals(row.currency) : 0),
    );
    return [...labels, ...values, stringCell(coverage)];
  });
  if (!rows.length) rows.push([...columns.map(() => stringCell('')), stringCell(coverage)]);
  rows.unshift([...columns, 'Observation'].map(stringCell));
  const sheet = rows.map((cells, i) => `<row r="${i + 1}">${cells.join('')}</row>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    '_rels/.rels': strToU8(`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Target="xl/workbook.xml" Type="${rel}/officeDocument"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Collections" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="${rel}/worksheet"/></Relationships>`,
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      `<worksheet xmlns="${ns}"><cols><col min="1" max="2" width="30" customWidth="1"/><col min="3" max="11" width="22" customWidth="1"/></cols><sheetData>${sheet}</sheetData></worksheet>`,
    ),
  });
}
