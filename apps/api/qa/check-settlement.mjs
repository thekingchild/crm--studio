// Offline only. Read the files through the production parser without creating an app or connecting to a database.
import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { settlementInputSchema, settlementByteLimit, settlementPageLimit, statementMinor } from '@crm-studio/shared';
import { parseSettlement } from '../dist/services/settlement-report.js';
import { AccountingError } from '../dist/services/accounting-service.js';

const usage =
  'Usage: node apps/api/qa/check-settlement.mjs --provider paystack|flutterwave --currency NGN --net 250.00 [--payout-id 501] report.json [page.json ...]';

async function checkFiles() {
  const { values, positionals } = parseArgs({
    options: { provider: { type: 'string' }, currency: { type: 'string' }, net: { type: 'string' }, 'payout-id': { type: 'string' } },
    allowPositionals: true,
  });
  const payoutId = values['payout-id'];
  if (!values.currency || !values.net || !positionals.length || positionals.length > settlementPageLimit + (payoutId ? 1 : 0)) throw Error();
  const currency = values.currency.toUpperCase();
  const expected = statementMinor(values.net, currency);
  if (expected === null) throw Error();
  let size = 0;
  const files = [];
  for (const path of positionals) {
    const info = await stat(path);
    size += info.size;
    if (!info.isFile() || !info.size || size > settlementByteLimit) throw new AccountingError(400, 'Use non-empty JSON files up to 1 MiB combined.');
    files.push(new TextDecoder('utf8', { fatal: true }).decode(await readFile(path)));
  }
  const [json, ...pages] = files;
  const input = settlementInputSchema.parse({ provider: values.provider, json, payoutId, pages: pages.length ? pages : undefined });
  const report = parseSettlement(input);
  const matched = currency === report.currency && report.netMinor === expected && report.differenceMinor === 0;
  // Print only amounts and counts. Exclude IDs, references, filenames and raw processor responses.
  const { provider, grossMinor, feesMinor, refundMinor, adjustmentMinor, netMinor, differenceMinor } = report;
  console.log(
    JSON.stringify(
      {
        provider,
        currency: report.currency,
        charges: report.lines.filter(row => row.kind === 'charge').length,
        refundLines: report.lines.filter(row => row.kind === 'refund').length,
        grossMinor,
        feesMinor,
        refundMinor,
        adjustmentMinor,
        netMinor,
        differenceMinor,
        dueDateOnly: report.dateBasis === 'due',
        matchesDashboard: matched,
      },
      null,
      2,
    ),
  );
  if (!matched) process.exitCode = 1;
}
try {
  await checkFiles();
} catch (error) {
  console.error(error instanceof AccountingError ? error.message : usage);
  process.exitCode = 2;
}
