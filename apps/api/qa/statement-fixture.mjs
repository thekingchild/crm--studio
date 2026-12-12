import { buildStoredZip } from './zip-fixture.mjs';

// Synthetic OOXML parts. The account labels are deliberately different from the reference file.
export function walletWorkbook({
  amount = '1,000.00',
  balance = '1,010.00',
  date = '02 Dec 2026',
  title = 'Wallet',
  extra = {},
  tail = '',
  savings = false,
} = {}) {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const strings = [];
  const sheet = kind => {
    const rows = [
      [kind + ' Account Statement'],
      ['Account Name', 'Example', 'Account Number', '0000000000'],
      ['Account Type', kind + ' Account', 'Period', '01 Dec 2026-31 Dec 2026'],
      ['Opening Balance', '₦10.00', 'Total Debit', '₦2.00', 'Debit Count', 1],
      ['Closing Balance', '₦1,008.00', 'Total Credit', '₦1,000.00', 'Credit Count', 1],
      [],
      ['Trans. Date', 'Value Date', 'Description', 'Debit(₦)', 'Credit(₦)', 'Balance After(₦)', 'Channel', 'Transaction Reference'],
      ['01 Dec 2026 23:59:59', date, 'Test receipt', '--', amount, balance, 'Test', '000000000000000000000001'],
      ['03 Dec 2026 01:00:01', '03 Dec 2026', 'Test fee', '2.00', '--', '1,008.00', 'Test', 'FEE'],
    ];
    return `<worksheet xmlns="${ns}"><sheetData>${rows
      .map(
        (row, i) =>
          `<row r="${i + 1}">${row
            .map((v, j) => {
              const name = String.fromCharCode(65 + j) + (i + 1);
              if (i < 7 && typeof v === 'string') return `<c r="${name}" t="s"><v>${strings.push(v) - 1}</v></c>`;
              return typeof v === 'number' ? `<c r="${name}" t="n"><v>${v}</v></c>` : `<c r="${name}" t="inlineStr"><is><t>${v}</t></is></c>`;
            })
            .join('')}</row>`,
      )
      .join('')}${tail}</sheetData></worksheet>`;
  };
  const names = savings ? [title, 'Savings'] : [title];
  const parts = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="xl/workbook.xml" Type="${rel}/officeDocument"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml" Type="${rel}/worksheet"/>`).join('')}</Relationships>`,
    ...Object.fromEntries(names.map((name, i) => ['xl/worksheets/sheet' + (i + 1) + '.xml', sheet(name)])),
    'xl/sharedStrings.xml': `<sst xmlns="${ns}">${strings.map(text => `<si><t>${text}</t></si>`).join('')}</sst>`,
    ...extra,
  };
  return buildStoredZip(Object.entries(parts).map(([name, xml]) => ({ name, content: Buffer.from(xml) })));
}
