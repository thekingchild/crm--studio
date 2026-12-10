/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and formats RFC 4180 CSV cells.
 */
export function csvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\0/g, '');
  const safe = /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Serializes a 2D array of values into a formula-safe CSV string.
 */
export function buildCsv(rows: unknown[][]): string {
  return rows.map(row => row.map(csvCell).join(',')).join('\n');
}
