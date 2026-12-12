import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { statementMinor, statementRowLimit, workbookByteLimit, type WorkbookImport } from '@crm-studio/shared';
import { extractZipEntries } from '../lib/zip.js';
import { AccountingError } from './accounting-service.js';

const columns = ['Trans. Date', 'Value Date', 'Description', 'Debit(₦)', 'Credit(₦)', 'Balance After(₦)', 'Channel', 'Transaction Reference'];
const allowedParts =
  /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|theme\/theme1\.xml|worksheets\/sheet[12]\.xml))$/;
const unsafeElements = new Set([
  'f',
  'formula',
  'formula1',
  'formula2',
  'definedName',
  'oleObject',
  'externalReference',
  'control',
  'hyperlink',
  'webPublishItem',
]);
function invalid(message: string): never {
  throw new AccountingError(400, message);
}

type Visitor = { open?: (name: string, attrs: Record<string, string>) => void; close?: (name: string) => void; text?: (value: string) => void };
function parsePart(data: Buffer, visitor: Visitor = {}) {
  const parser = new SaxesParser({ xmlns: false });
  let depth = 0,
    nodes = 0;
  parser.on('doctype', () => invalid('XML document types are unsupported.'));
  parser.on('processinginstruction', () => invalid('XML processing instructions are unsupported.'));
  parser.on('opentag', tag => {
    if (++depth > 40 || ++nodes > 80000) invalid('Workbook XML exceeds the complexity limit.');
    const name = tag.name.split(':').at(-1)!;
    if (unsafeElements.has(name) || Object.values(tag.attributes).some(value => /macroenabled|vbaproject|macrosheet|activex|oleobject/i.test(value)))
      invalid('Formulas, links and executable workbook content are unsupported.');
    if (name === 'Relationship') {
      const { Target, TargetMode, Type } = tag.attributes;
      if (
        TargetMode === 'External' ||
        !Target ||
        !Type ||
        !allowedParts.test(Target.startsWith('xl/') || Target.startsWith('docProps/') ? Target : 'xl/' + Target) ||
        !/\/(?:worksheet|officeDocument|styles|theme|sharedStrings|extended-properties|core-properties|custom-properties)$/.test(Type)
      )
        invalid('External or unsupported workbook relationship.');
    }
    visitor.open?.(name, tag.attributes);
  });
  parser.on('closetag', tag => {
    depth--;
    visitor.close?.(tag.name.split(':').at(-1)!);
  });
  parser.on('text', value => visitor.text?.(value));
  parser.on('cdata', () => invalid('Unsupported workbook XML content.'));
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
}

// Consume literal values only. Never evaluate formulas or follow relationships outside the package.
function readCells(data: Buffer, strings: string[], shared = false) {
  const rows: string[][] = [];
  let row = 0,
    col = -1,
    cellType = '',
    value = '',
    capture = false,
    inCell = false;
  parsePart(data, {
    open(name, attrs) {
      if (shared && name === 'si') {
        if (strings.length >= 40000) invalid('Too many shared strings.');
        value = '';
      } else if (!shared && name === 'row') {
        if (Number(attrs.r) !== row + 1 || ++row > statementRowLimit + 7 || attrs.hidden === '1' || attrs.hidden === 'true')
          invalid('Use consecutive visible rows with up to 2,000 movements per sheet.');
        rows.push(Array<string>(8).fill(''));
        col = -1;
      } else if (!shared && name === 'c') {
        const position = /^([A-H])(\d+)$/.exec(attrs.r ?? '');
        if (!position || !row || Number(position[2]) !== row || position[1]!.charCodeAt(0) - 65 <= col || inCell)
          invalid('Unexpected cell position. Use the original eight-column statement.');
        col = position[1]!.charCodeAt(0) - 65;
        cellType = attrs.t ?? 'n';
        if (!['inlineStr', 's', 'n'].includes(cellType)) invalid('Unsupported cell type. Use the original bank export.');
        inCell = true;
        value = '';
      } else if (name === 't' || name === 'v') {
        if (!shared && (!inCell || (cellType === 'inlineStr') !== (name === 't'))) invalid('Invalid worksheet cell.');
        capture = true;
      }
    },
    text(text) {
      if (capture) {
        value += text;
        if (value.length > 4096) invalid('Statement cell exceeds 4,096 characters.');
      }
    },
    close(name) {
      if (name === 't' || name === 'v') capture = false;
      if (shared && name === 'si') strings.push(value);
      if (!shared && name === 'c') {
        if (cellType === 's') {
          if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) invalid('Invalid shared string reference.');
          value = strings[Number(value)]!;
        }
        if (row >= 8 && col === 7 && cellType === 'n' && value) invalid('Transaction references must be stored as text to preserve every digit.');
        rows[row - 1]![col] = value.trim();
        inCell = false;
      }
    },
  });
  return rows;
}

async function readSheets(file: Buffer) {
  const parts = new Map<string, Buffer>();
  for (const { filename, data } of await extractZipEntries(file, {
    strict: true,
    maxEntries: 12,
    maxEntryBytes: 4 * 1024 * 1024,
    maxTotalBytes: 8 * 1024 * 1024,
  })) {
    if (!allowedParts.test(filename) || parts.has(filename))
      invalid('Unsupported XLSX parts. Use an unmodified Wallet or Savings workbook without macros or embedded content.');
    parts.set(filename, data);
  }
  const ids: string[] = [];
  const targets = new Map<string, string>();
  const strings: string[] = [];
  let standard = false;
  for (const [part, bytes] of parts) {
    if (part.startsWith('xl/worksheets/')) continue;
    if (part === 'xl/sharedStrings.xml') {
      readCells(bytes, strings, true);
      continue;
    }
    parsePart(bytes, {
      open(name, attrs) {
        if (
          part === '[Content_Types].xml' &&
          name === 'Override' &&
          attrs.PartName === '/xl/workbook.xml' &&
          attrs.ContentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
        )
          standard = true;
        if (part === 'xl/workbook.xml' && name === 'sheet') {
          if ((attrs.state && attrs.state !== 'visible') || !attrs['r:id']) invalid('Hidden or invalid sheets are unsupported.');
          ids.push(attrs['r:id']);
        }
        if (part === 'xl/_rels/workbook.xml.rels' && name === 'Relationship' && attrs.Type?.endsWith('/worksheet')) {
          if (!attrs.Id || targets.has(attrs.Id) || !/^worksheets\/sheet[12]\.xml$/.test(attrs.Target ?? '')) invalid('Unsupported worksheet relationship.');
          targets.set(attrs.Id, 'xl/' + attrs.Target);
        }
      },
    });
  }
  const paths = ids.map(id => targets.get(id));
  if (
    !standard ||
    !parts.has('_rels/.rels') ||
    !ids.length ||
    ids.length !== targets.size ||
    new Set(paths).size !== ids.length ||
    paths.length !== [...parts.keys()].filter(name => name.startsWith('xl/worksheets/')).length
  )
    invalid('Unsupported workbook. Use one Wallet or Savings sheet, or one of each.');
  const sheets = new Map<string, string[][]>();
  for (const path of paths) {
    const bytes = path && parts.get(path);
    if (!bytes) invalid('Missing worksheet data.');
    const rows = readCells(bytes, strings);
    const title = rows[0]?.[0];
    const kind = title === 'Wallet Account Statement' ? 'wallet' : title === 'Savings Account Statement' ? 'savings' : null;
    if (
      !kind ||
      sheets.has(kind) ||
      rows[2]?.[2] !== 'Period' ||
      rows[3]?.[0] !== 'Opening Balance' ||
      rows[4]?.[0] !== 'Closing Balance' ||
      rows[3]?.[2] !== 'Total Debit' ||
      rows[4]?.[2] !== 'Total Credit' ||
      rows[3]?.[4] !== 'Debit Count' ||
      rows[4]?.[4] !== 'Credit Count' ||
      rows[5]?.some(Boolean) ||
      columns.some((label, index) => rows[6]?.[index] !== label)
    )
      invalid('Unsupported sheet. Expected Wallet or Savings with the eight Naira headers on row 7.');
    sheets.set(kind, rows);
  }
  return sheets;
}

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
function bankDate(raw: string, time = false) {
  const match = /^(\d{2}) ([A-Za-z]{3}) (\d{4})(?: ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d))?$/.exec(raw);
  if (!match || !!match[4] !== time) return '';
  const result = match[3] + '-' + String(months.indexOf(match[2]!) + 1).padStart(2, '0') + '-' + match[1];
  return z.iso.date().safeParse(result).success && !result.startsWith('0000') ? result : '';
}
function moneyText(raw: string) {
  return /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) ? raw.replaceAll(',', '') : 'invalid';
}
function headerAmount(raw: string) {
  const text = moneyText(raw.replace(/^₦/, ''));
  const amount = statementMinor(text, 'NGN');
  if (!raw.startsWith('₦') || amount === null) invalid('Use Naira summary amounts with at most two decimal places.');
  return amount;
}

export async function readStatementWorkbook(input: WorkbookImport) {
  const file = Buffer.from(input.xlsx, 'base64');
  if (file.length < 22 || file.length > workbookByteLimit || file.readUInt32LE(0) !== 0x04034b50) invalid('Use an unencrypted XLSX up to 1 MiB.');
  const sheets = await readSheets(file).catch(error => {
    if (error instanceof AccountingError) throw error;
    invalid('Malformed or oversized XLSX. Use the original unencrypted workbook.');
  });
  const rows = sheets.get(input.sheet);
  if (!rows) invalid('Selected sheet is missing. Choose the Wallet or Savings sheet present in this file.');
  if (rows.length <= 7) invalid('The selected sheet has no transactions.');
  const [start, end, extra] = rows[2]![3]!.split('-');
  const from = bankDate(start?.trim() ?? ''),
    to = bankDate(end?.trim() ?? '');
  if (!from || !to || extra !== undefined || from > to) invalid('Ambiguous statement period. Expected DD MMM YYYY–DD MMM YYYY.');
  const openingMinor = headerAmount(rows[3]![1]!);
  const closingMinor = headerAmount(rows[4]![1]!);
  const totals = [3, 4].map(i => ({ amount: headerAmount(rows[i]![3]!), count: rows[i]![5]! }));
  const movements = rows.slice(7).map((cells, index) => {
    const transaction = bankDate(cells[0]!, true),
      value = bankDate(cells[1]!);
    const amount = (raw: string) => (raw === '--' ? '0' : moneyText(raw));
    return {
      row: index + 8,
      date: input.dateBasis === 'value' ? value : transaction,
      reference: cells[7]!,
      debit: amount(cells[3]!),
      credit: amount(cells[4]!),
      currency: input.currency,
      balance: cells[5] === '--' ? undefined : statementMinor(moneyText(cells[5]!), 'NGN'),
      cells: [cells[0]!, cells[1]!, cells[3]!, cells[4]!, cells[5]!, cells[7]!],
      error: !transaction || !value ? 'Ambiguous or invalid bank date. Use DD MMM YYYY and a 24-hour transaction time.' : undefined,
    };
  });
  const sourceHash = createHash('sha256').update(file).update(input.sheet).digest('hex');
  return { from, to, openingMinor, closingMinor, totals, movements, sourceHash };
}
