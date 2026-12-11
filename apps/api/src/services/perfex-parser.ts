import yauzl from 'yauzl';
import type { PerfexMysqlConnectionInput } from '@crm-studio/shared';
import { assertSafeHost } from '../lib/ssrf.js';
import { connect } from 'node:net';

export type PerfexRow = Record<string, string | number | null>;

export interface PerfexDataset {
  tablePrefix: string;
  tables: Record<string, PerfexRow[]>;
  warnings: string[];
}

export const PERFEX_CORE_TABLES = [
  'currencies',
  'options',
  'staff',
  'clients',
  'contacts',
  'leads_status',
  'leads_sources',
  'leads',
  'projects',
  'tasks',
  'taskstimers',
  'invoices',
  'estimates',
  'proposals',
  'creditnotes',
  'credits',
  'itemable',
  'item_tax',
  'invoicepaymentrecords',
  'expenses_categories',
  'expenses',
  'contracts',
  'departments',
  'tickets',
  'ticket_replies',
  'customfields',
  'customfieldsvalues',
  'files',
] as const;

export type PerfexLogicalTable = (typeof PERFEX_CORE_TABLES)[number];

const MAX_SQL_BYTES = 64 * 1024 * 1024;
const MAX_SQL_COLUMNS = 256;
const MAX_SQL_ROWS = 250_000;
const MAX_SQL_CELLS = 5_000_000;
const MAX_SQL_STATEMENTS = 50_000;
const MAX_SQL_COMMENT_FRAGMENTS = 10_000;

/**
 * Unescapes MySQL single-quoted string literals safely.
 */
function unescapeMysqlString(raw: string): string {
  return raw.replace(/\\([\s\S])|''/g, (_match, escaped?: string) => {
    if (escaped === 'n') return '\n';
    if (escaped === 'r') return '\r';
    if (escaped === 't') return '\t';
    if (escaped === '0') return '\0';
    return escaped ?? "'";
  });
}

/**
 * Splits a SQL VALUES clause "(a, b), (c, d)" into an array of row value arrays.
 */
function* parseSqlValueTuples(valuesText: string, columnCount: number) {
  let i = 0;
  const len = valuesText.length;

  while (i < len) {
    while (i < len && /\s/.test(valuesText[i]!)) i++;
    if (i >= len) break;
    if (valuesText[i] !== '(') throw new Error('Expected a row in the Perfex SQL VALUES clause.');
    i++; // consume '('

    const tuple: Array<string | number | null> = [];
    let closed = false;
    while (i < len) {
      // Skip whitespace
      while (i < len && /\s/.test(valuesText[i]!)) i++;
      if (i >= len) break;
      if (valuesText[i] === ')') {
        i++;
        closed = true;
        break;
      }
      if (tuple.length === columnCount) throw new Error('A Perfex SQL row has more values than its declared columns.');

      if (valuesText[i] === "'") {
        // Quoted string literal
        i++; // skip opening quote
        const start = i;
        while (i < len) {
          const ch = valuesText[i]!;
          if (ch === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (ch === "'") {
            if (valuesText[i + 1] === "'") {
              i += 2;
              continue;
            }
            break;
          }
          i++;
        }
        if (i === len) throw new Error('Unclosed string in a Perfex SQL row.');
        tuple.push(unescapeMysqlString(valuesText.slice(start, i)));
        i++; // closing quote
      } else {
        // Unquoted token (number, NULL, boolean)
        const start = i;
        while (i < len && valuesText[i] !== ',' && valuesText[i] !== ')') i++;
        const token = valuesText.slice(start, i).trim();
        if (!token || token.toUpperCase() === 'NULL') {
          tuple.push(null);
        } else if (/^-?\d+(\.\d+)?$/.test(token)) {
          tuple.push(Number(token));
        } else {
          tuple.push(token);
        }
      }

      // Skip whitespace then expect ',' or ')'
      while (i < len && /\s/.test(valuesText[i]!)) i++;
      if (valuesText[i] === ',') {
        i++;
      } else if (valuesText[i] === ')') {
        i++;
        closed = true;
        break;
      } else {
        throw new Error('Expected a comma or closing parenthesis in a Perfex SQL row.');
      }
    }

    if (!closed || tuple.length !== columnCount) throw new Error('A Perfex SQL row does not match its declared columns.');
    yield tuple;
    while (i < len && /\s/.test(valuesText[i]!)) i++;
    if (i === len) break;
    if (valuesText[i++] !== ',') throw new Error('Expected a comma between Perfex SQL rows.');
  }
}

/**
 * Splits a SQL dump into statements respecting quoted string literals and comments.
 */
function* splitSqlStatements(sql: string) {
  const fragments: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let count = 0;

  function keepText(end: number) {
    if (end > start) fragments.push(sql.slice(start, end));
    if (fragments.length > MAX_SQL_COMMENT_FRAGMENTS) throw new Error('A Perfex SQL statement exceeds the comment limit.');
  }

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        start = i;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
        start = i + 1;
      }
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        keepText(i);
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '#') {
        keepText(i);
        inLineComment = true;
        continue;
      }
      if (ch === '/' && next === '*') {
        keepText(i);
        inBlockComment = true;
        i++;
        continue;
      }
    }

    if (inSingle || inDouble) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (inSingle && ch === "'") {
        if (next === "'") {
          i++;
          continue;
        }
        inSingle = false;
        continue;
      }
      if (inDouble && ch === '"') {
        if (next === '"') {
          i++;
          continue;
        }
        inDouble = false;
        continue;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }

    if (ch === ';') {
      keepText(i);
      const statement = fragments.join('').trim();
      fragments.length = 0;
      start = i + 1;
      if (statement) {
        if (++count > MAX_SQL_STATEMENTS) throw new Error('The Perfex SQL export exceeds the statement limit.');
        yield statement;
      }
    }
  }

  if (!inLineComment && !inBlockComment) keepText(sql.length);
  const tail = fragments.join('').trim();
  if (tail) {
    if (++count > MAX_SQL_STATEMENTS) throw new Error('The Perfex SQL export exceeds the statement limit.');
    yield tail;
  }
}

/**
 * Detects Perfex table prefix (defaults to `tbl`, supports custom prefixes like `pf_` or `crm_`).
 */
function detectTablePrefix(rawTableNames: string[], explicitPrefix?: string): string {
  if (explicitPrefix !== undefined && explicitPrefix !== '') return explicitPrefix;
  const knownAnchors = ['clients', 'invoices', 'staff', 'projects', 'tasks', 'estimates'];
  for (const name of rawTableNames) {
    for (const anchor of knownAnchors) {
      if (name.endsWith(anchor) && name.length >= anchor.length) {
        return name.slice(0, name.length - anchor.length);
      }
    }
  }
  return 'tbl';
}

/**
 * Parses a PerfexCRM MySQL `.sql` dump into a structured `PerfexDataset`.
 */
export function parsePerfexSqlDump(sqlContent: string, explicitPrefix?: string): PerfexDataset {
  if (Buffer.byteLength(sqlContent) > MAX_SQL_BYTES) throw new Error('The Perfex SQL export exceeds the 64 MiB import limit.');
  const statements = splitSqlStatements(sqlContent);
  const rawTables = new Map<string, PerfexRow[]>();
  const tableColumns = new Map<string, string[]>();
  const warnings: string[] = [];
  let rowsRead = 0;
  let cellsRead = 0;

  for (const stmt of statements) {
    // Capture CREATE TABLE column order (for INSERT statements without explicit column list)
    const createMatch = stmt.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`[^`]+`\.)?`?([a-zA-Z0-9_]+)`?\s*\(([\s\S]+)\)/i);
    if (createMatch) {
      const tableName = createMatch[1]!.toLowerCase();
      const body = createMatch[2]!;
      const cols: string[] = [];
      for (const [line] of body.matchAll(/[^\n]+/g)) {
        const trimmed = line.trim();
        if (!trimmed || /^(PRIMARY|KEY|UNIQUE|CONSTRAINT|INDEX|FULLTEXT|\))/i.test(trimmed)) continue;
        const colMatch = trimmed.match(/^`?([a-zA-Z0-9_]+)`?\s+/);
        if (colMatch) cols.push(colMatch[1]!.toLowerCase());
        if (cols.length > MAX_SQL_COLUMNS) throw new Error('A Perfex SQL table exceeds the column limit.');
      }
      if (cols.length > 0) tableColumns.set(tableName, cols);
      continue;
    }

    const insertMatch = stmt.match(/^(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+(?:`[^`]+`\.)?`?([a-zA-Z0-9_]+)`?\s*(?:\(([^)]+)\)\s*)?VALUES\s*([\s\S]+)$/i);
    if (!insertMatch) continue;

    const rawTableName = insertMatch[1]!.toLowerCase();
    const colListRaw = insertMatch[2];
    const valuesRaw = insertMatch[3]!;

    const cols = colListRaw
      ? colListRaw.split(',', MAX_SQL_COLUMNS + 1).map(c => c.trim().replace(/^`|`$/g, '').toLowerCase())
      : (tableColumns.get(rawTableName) ?? []);
    if (cols.length > MAX_SQL_COLUMNS) throw new Error('A Perfex SQL table exceeds the column limit.');

    if (cols.length === 0) {
      warnings.push(`Skipped INSERT into "${rawTableName}" because column definitions were not provided.`);
      continue;
    }

    const list = rawTables.get(rawTableName) ?? [];
    for (const tuple of parseSqlValueTuples(valuesRaw, cols.length)) {
      rowsRead++;
      cellsRead += cols.length;
      if (rowsRead > MAX_SQL_ROWS || cellsRead > MAX_SQL_CELLS) throw new Error('The Perfex SQL export exceeds the row or value limit.');
      const row: PerfexRow = Object.create(null) as PerfexRow;
      for (let i = 0; i < cols.length; i++) {
        row[cols[i]!] = tuple[i]!;
      }
      list.push(row);
    }
    rawTables.set(rawTableName, list);
  }

  const prefix = detectTablePrefix([...rawTables.keys()], explicitPrefix);
  const tables = Object.create(null) as Record<string, PerfexRow[]>;

  for (const [rawName, rows] of rawTables.entries()) {
    const logical = prefix && rawName.startsWith(prefix.toLowerCase()) ? rawName.slice(prefix.length) : rawName;
    tables[logical] = [...(tables[logical] ?? []), ...rows];
  }

  return {
    tablePrefix: prefix,
    tables,
    warnings,
  };
}

/**
 * Extracts PerfexCRM tables directly from a live MySQL / MariaDB database using a read-only session.
 */
export async function extractPerfexFromMysql(config: PerfexMysqlConnectionInput): Promise<PerfexDataset> {
  const port = config.port ?? 3306;
  const address = process.env.ALLOW_PRIVATE_MIGRATION_HOSTS === 'true' ? null : await assertSafeHost(config.host);
  const mysql = await import('mysql2');
  const prefix = config.tablePrefix ?? 'tbl';
  const connection = mysql.createConnection({
    host: config.host,
    port,
    ...(address ? { stream: () => connect({ host: address, port }) } : {}),
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.ssl ? { rejectUnauthorized: true, verifyIdentity: true } : undefined,
    connectTimeout: 10_000,
  });

  const tables: Record<string, PerfexRow[]> = {};
  const existing = new Set<string>();
  let rowsRead = 0;
  let bytesRead = 0;
  let expired = false;
  const deadline = setTimeout(() => {
    expired = true;
    connection.destroy();
  }, 120_000);
  deadline.unref();

  async function* readRows(sql: string) {
    const results = connection.query({ sql, timeout: 15_000 }).stream({ highWaterMark: 8 });
    for await (const row of results) {
      rowsRead++;
      bytesRead += Buffer.byteLength(JSON.stringify(row));
      if (rowsRead > 250_000 || bytesRead > 64 * 1024 * 1024) {
        throw new Error('Live MySQL import exceeds the read limit. Use a Perfex SQL export.');
      }
      yield row as Record<string, unknown>;
    }
    if (expired) throw new Error('Live MySQL import exceeded the source read deadline.');
  }

  try {
    await connection.promise().query({ sql: 'SET SESSION TRANSACTION READ ONLY', timeout: 15_000 });
    for await (const row of readRows('SHOW TABLES')) {
      existing.add(String(Object.values(row)[0] ?? '').toLowerCase());
    }
    for (const logical of PERFEX_CORE_TABLES) {
      const physical = `${prefix}${logical}`;
      if (!existing.has(physical.toLowerCase())) continue;
      const target: PerfexRow[] = [];
      const table = physical.replaceAll('`', '``');
      for await (const raw of readRows('SELECT * FROM `' + table + '`')) {
        const normalized: PerfexRow = {};
        for (const [key, value] of Object.entries(raw)) {
          normalized[key.toLowerCase()] =
            value == null ? null : value instanceof Date ? value.toISOString() : typeof value === 'number' || typeof value === 'string' ? value : String(value);
        }
        target.push(normalized);
      }
      tables[logical] = target;
    }
  } finally {
    clearTimeout(deadline);
    connection.destroy();
  }

  return { tablePrefix: prefix, tables, warnings: [] };
}

export interface ExtractedZipEntry {
  filename: string;
  data: Buffer;
}

export interface ZipExtractionLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_ZIP_MAX_ENTRIES = 2_000;
const DEFAULT_ZIP_MAX_ENTRY_BYTES = 25 * 1024 * 1024; // 25 MB per file
const DEFAULT_ZIP_MAX_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MB total uncompressed

/**
 * Standard streaming ZIP reader backed by `yauzl` (supports ZIP64, CRC32 verification,
 * stored/deflate compression, path-traversal protection, and strict zip-bomb size caps).
 */
export async function extractZipEntries(zipBuffer: Buffer, limits: ZipExtractionLimits = {}): Promise<ExtractedZipEntry[]> {
  if (!zipBuffer || zipBuffer.byteLength < 22) return [];
  const maxEntries = limits.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_ZIP_MAX_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES;

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        return reject(new Error(`Invalid ZIP archive: ${openErr?.message ?? 'unable to open'}`));
      }

      const entries: ExtractedZipEntry[] = [];
      let totalBytes = 0;
      let aborted = false;

      const fail = (err: Error) => {
        if (aborted) return;
        aborted = true;
        try {
          zipfile.close();
        } catch {
          /* ignore */
        }
        reject(err);
      };

      zipfile.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
      zipfile.on('end', () => {
        if (!aborted) resolve(entries);
      });

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (aborted) return;
        const filename = String(entry.fileName).replace(/\\/g, '/');

        // Skip directory entries
        if (filename.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        // Block path traversal segments
        if (filename.startsWith('/') || filename.split('/').some((seg: string) => seg === '..')) {
          return fail(new Error(`ZIP_UNSAFE_PATH: Unsafe entry path "${filename}" rejected.`));
        }

        if (entries.length >= maxEntries) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Archive exceeds maximum entry count (${maxEntries}).`));
        }

        if (entry.uncompressedSize > maxEntryBytes) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Entry "${filename}" exceeds maximum uncompressed size (${maxEntryBytes} bytes).`));
        }

        if (totalBytes + entry.uncompressedSize > maxTotalBytes) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Archive exceeds maximum total uncompressed size (${maxTotalBytes} bytes).`));
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            return fail(streamErr instanceof Error ? streamErr : new Error('Failed to read ZIP entry stream'));
          }

          const chunks: Buffer[] = [];
          let entryReadBytes = 0;

          readStream.on('data', (chunk: Buffer) => {
            if (aborted) return;
            entryReadBytes += chunk.byteLength;
            totalBytes += chunk.byteLength;
            if (entryReadBytes > maxEntryBytes || totalBytes > maxTotalBytes) {
              readStream.destroy();
              return fail(new Error(`ZIP_LIMIT_EXCEEDED: Uncompressed stream exceeded safety limit for "${filename}".`));
            }
            chunks.push(chunk);
          });

          readStream.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
          readStream.on('end', () => {
            if (aborted) return;
            entries.push({ filename, data: Buffer.concat(chunks) });
            zipfile.readEntry();
          });
        });
      });

      zipfile.readEntry();
    });
  });
}

/**
 * Generates a realistic multi-table PerfexCRM SQL dump covering all 19 core Perfex tables
 * for dry-run previews, demos, and financial reconciliation tests.
 */
export function generateSamplePerfexSql(): string {
  return `-- PerfexCRM Sample SQL Export (19+ Tables)
INSERT INTO \`tblcurrencies\` (\`id\`, \`symbol\`, \`name\`, \`decimal_separator\`, \`thousand_separator\`, \`placement\`, \`isdefault\`) VALUES
(1, '₦', 'NGN', '.', ',', 'before', 1),
(2, '$', 'USD', '.', ',', 'before', 0);

INSERT INTO \`tblstaff\` (\`staffid\`, \`email\`, \`firstname\`, \`lastname\`, \`active\`, \`admin\`) VALUES
(1, 'ada.perfex@agency.example', 'Ada', 'Okafor', 1, 1),
(2, 'tunde.perfex@agency.example', 'Tunde', 'Bello', 1, 0);

INSERT INTO \`tblcustomfields\` (\`id\`, \`fieldto\`, \`name\`, \`slug\`, \`type\`, \`required\`) VALUES
(1, 'customers', 'RC Registration Number', 'customers_rc_number', 'input', 0),
(2, 'leads', 'Budget Tier', 'leads_budget_tier', 'input', 0);

INSERT INTO \`tblclients\` (\`userid\`, \`company\`, \`vat\`, \`phonenumber\`, \`website\`, \`address\`, \`city\`, \`state\`, \`country\`, \`default_currency\`, \`active\`) VALUES
(10, 'Lagos FinTech Ltd', 'TIN-9001234', '+2348011112222', 'https://lagosfintech.example', '14 Adeola Odeku St', 'Lagos', 'Lagos', 'Nigeria', 1, 1),
(11, 'Kano Agro Exports', 'TIN-9005678', '+2348033334444', 'https://kanoagro.example', '22 Bompai Road', 'Kano', 'Kano', 'Nigeria', 2, 1);

INSERT INTO \`tblcustomfieldsvalues\` (\`id\`, \`relid\`, \`fieldid\`, \`fieldto\`, \`value\`) VALUES
(1, 10, 1, 'customers', 'RC-1884201');

INSERT INTO \`tblcontacts\` (\`id\`, \`userid\`, \`is_primary\`, \`firstname\`, \`lastname\`, \`email\`, \`phonenumber\`, \`title\`, \`active\`) VALUES
(101, 10, 1, 'Chidi', 'Eze', 'chidi@lagosfintech.example', '+2348011112222', 'CTO', 1),
(102, 11, 1, 'Amina', 'Yusuf', 'amina@kanoagro.example', '+2348033334444', 'Finance Director', 1);

INSERT INTO \`tblleads_status\` (\`id\`, \`name\`, \`statusorder\`, \`color\`) VALUES
(1, 'Perfex New', 1, '#4b5bd6'),
(2, 'Perfex Qualified', 2, '#16a34a');

INSERT INTO \`tblleads_sources\` (\`id\`, \`name\`) VALUES
(1, 'Perfex Website'),
(2, 'Perfex Referral');

INSERT INTO \`tblleads\` (\`id\`, \`name\`, \`company\`, \`email\`, \`phonenumber\`, \`status\`, \`source\`, \`assigned\`, \`lead_value\`, \`description\`) VALUES
(201, 'Emeka Nwosu', 'Abuja Solar Co', 'emeka@abujasolar.example', '+2348099998888', 2, 1, 1, 450000.00, 'Interested in ERP rollout');

INSERT INTO \`tblprojects\` (\`id\`, \`name\`, \`description\`, \`status\`, \`clientid\`, \`billing_type\`, \`start_date\`, \`deadline\`, \`project_cost\`, \`project_rate_per_hour\`) VALUES
(301, 'Core Banking Redesign', 'Full UX + API modernization migrated from Perfex', 2, 10, 1, '2026-09-01', '2026-12-30', 1200000.00, 0.00),
(302, 'Export Portal Integration', 'Multi-currency customs & invoicing portal', 2, 11, 2, '2026-10-01', '2027-01-15', 0.00, 95.00);

INSERT INTO \`tbltasks\` (\`id\`, \`name\`, \`description\`, \`priority\`, \`startdate\`, \`duedate\`, \`status\`, \`rel_id\`, \`rel_type\`, \`billable\`, \`hourly_rate\`) VALUES
(401, 'Audit legacy Perfex data model', 'Verify all invoice balances and taxes', 3, '2026-09-02', '2026-09-20', 5, 301, 'project', 1, 25000.00),
(402, 'Configure Paystack settlement', 'Enable NGN checkout webhooks', 2, '2026-10-05', '2026-11-01', 4, 302, 'project', 1, 95.00);

INSERT INTO \`tbltaskstimers\` (\`id\`, \`task_id\`, \`start_time\`, \`end_time\`, \`staff_id\`, \`hourly_rate\`, \`note\`) VALUES
(501, 401, 1788256800, 1788267600, 1, 25000.00, '3h architecture review'),
(502, 402, 1791194400, 1791201600, 2, 95.00, '2h webhook sandbox setup');

INSERT INTO \`tblinvoices\` (\`id\`, \`clientid\`, \`number\`, \`prefix\`, \`number_format\`, \`date\`, \`duedate\`, \`currency\`, \`subtotal\`, \`total_tax\`, \`total\`, \`adjustment\`, \`discount_total\`, \`status\`, \`project_id\`, \`clientnote\`, \`terms\`) VALUES
(601, 10, 1042, 'INV-', 1, '2026-10-01', '2026-10-15', 1, 1000000.00, 75000.00, 1075000.00, 0.00, 0.00, 2, 301, 'Phase 1 milestone delivery', 'Due within 14 days'),
(602, 10, 1043, 'INV-', 1, '2026-11-01', '2026-11-15', 1, 500000.00, 37500.00, 537500.00, 0.00, 0.00, 3, 301, 'Phase 2 retainer', 'Net 14'),
(603, 11, 1044, 'INV-', 1, '2026-11-10', '2026-11-24', 2, 2000.00, 0.00, 2000.00, 0.00, 0.00, 1, 302, 'USD Export API Setup', 'Net 14');

INSERT INTO \`tblestimates\` (\`id\`, \`clientid\`, \`number\`, \`prefix\`, \`date\`, \`expirydate\`, \`currency\`, \`subtotal\`, \`total_tax\`, \`total\`, \`status\`, \`project_id\`, \`clientnote\`) VALUES
(701, 11, 208, 'EST-', '2026-11-15', '2026-12-15', 2, 4500.00, 0.00, 4500.00, 2, 302, 'Mobile companion app scope');

INSERT INTO \`tblproposals\` (\`id\`, \`subject\`, \`content\`, \`date\`, \`open_till\`, \`currency\`, \`total\`, \`status\`, \`rel_id\`, \`rel_type\`, \`proposal_to\`, \`email\`) VALUES
(801, '2027 Managed Cloud Support', '<p>24/7 SLA monitoring and monthly engineering retainers.</p>', '2026-11-20', '2026-12-20', 1, 350000.00, 1, 10, 'customer', 'Lagos FinTech Ltd', 'chidi@lagosfintech.example');

INSERT INTO \`tblcreditnotes\` (\`id\`, \`clientid\`, \`number\`, \`prefix\`, \`date\`, \`currency\`, \`subtotal\`, \`total_tax\`, \`total\`, \`status\`, \`clientnote\`) VALUES
(901, 10, 55, 'CN-', '2026-11-05', 1, 100000.00, 0.00, 100000.00, 1, 'SLA credit adjustment');

INSERT INTO \`tblcredits\` (\`id\`, \`invoice_id\`, \`credit_id\`, \`date\`, \`amount\`) VALUES
(951, 602, 901, '2026-11-06', 100000.00);

INSERT INTO \`tblitemable\` (\`id\`, \`rel_id\`, \`rel_type\`, \`description\`, \`long_description\`, \`qty\`, \`rate\`, \`unit\`, \`item_order\`) VALUES
(1001, 601, 'invoice', 'UI/UX Architecture Sprint', 'Design system & prototyping', 1.00, 1000000.00, 'sprint', 1),
(1002, 602, 'invoice', 'Backend API Retainer', 'Hono + PostgreSQL engineering', 1.00, 500000.00, 'month', 1),
(1003, 603, 'invoice', 'Export Portal Setup', 'Customs API connectors', 20.00, 100.00, 'hr', 1),
(1004, 701, 'estimate', 'Mobile App MVP', 'iOS & Android React Native', 1.00, 4500.00, 'project', 1),
(1005, 801, 'proposal', 'Managed Cloud Retainer', 'Monthly SRE coverage', 1.00, 350000.00, 'month', 1),
(1006, 901, 'credit_note', 'SLA Credit Adjustment', 'Credit applied to Phase 2 retainer', 1.00, 100000.00, 'unit', 1);

INSERT INTO \`tblitem_tax\` (\`id\`, \`itemid\`, \`rel_id\`, \`rel_type\`, \`taxrate\`, \`taxname\`) VALUES
(1101, 1001, 601, 'invoice', 7.50, 'VAT'),
(1102, 1002, 602, 'invoice', 7.50, 'VAT');

INSERT INTO \`tblinvoicepaymentrecords\` (\`id\`, \`invoiceid\`, \`amount\`, \`paymentmode\`, \`paymentmethod\`, \`date\`, \`transactionid\`, \`note\`) VALUES
(1201, 601, 1075000.00, 'bank', 'Bank Transfer', '2026-10-10', 'TRX-PFX-601', 'Full bank settlement'),
(1202, 602, 200000.00, 'paystack', 'Paystack', '2026-11-08', 'TRX-PFX-602', 'Partial online payment');

INSERT INTO \`tblexpenses_categories\` (\`id\`, \`name\`, \`description\`) VALUES
(1301, 'Cloud Hosting', 'VPS & managed database infrastructure');

INSERT INTO \`tblexpenses\` (\`id\`, \`category\`, \`currency\`, \`amount\`, \`expense_name\`, \`note\`, \`date\`, \`clientid\`, \`project_id\`, \`billable\`) VALUES
(1401, 1301, 1, 85000.00, 'Production VPS Cluster', 'Monthly Coolify server bill', '2026-10-12', 10, 301, 1);

INSERT INTO \`tblcontracts\` (\`id\`, \`content\`, \`description\`, \`subject\`, \`client\`, \`datestart\`, \`dateend\`, \`contract_value\`, \`signed\`) VALUES
(1501, '<p>Master Services Agreement migrated from PerfexCRM.</p>', 'Annual MSA', 'Master Services Agreement 2026', 10, '2026-09-01', '2027-08-31', 1200000.00, 1);

INSERT INTO \`tbldepartments\` (\`departmentid\`, \`name\`, \`email\`) VALUES
(1601, 'Technical Support', 'support@agency.example');

INSERT INTO \`tbltickets\` (\`ticketid\`, \`userid\`, \`contactid\`, \`department\`, \`priority\`, \`status\`, \`subject\`, \`message\`, \`project_id\`, \`date\`) VALUES
(1701, 10, 101, 1601, 2, 1, 'SSL certificate renewal check', 'Please confirm our custom domain SSL auto-renews.', 301, '2026-11-18 10:00:00');

INSERT INTO \`tblticket_replies\` (\`id\`, \`ticketid\`, \`userid\`, \`contactid\`, \`message\`, \`date\`) VALUES
(1751, 1701, 0, 0, 'Confirmed — Caddy/Traefik automatic Let''s Encrypt renewal is active.', '2026-11-18 10:25:00');

INSERT INTO \`tblfiles\` (\`id\`, \`rel_id\`, \`rel_type\`, \`file_name\`, \`filetype\`) VALUES
(1801, 301, 'project', 'architecture-diagram.txt', 'text/plain');
`;
}
