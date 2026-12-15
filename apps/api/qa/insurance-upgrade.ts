import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '@crm-studio/db';

export async function migrateGeneralFirm(dir: string, url: string) {
  const old = join(dir, 'migrations');
  await cp(DEFAULT_MIGRATIONS_FOLDER, old, { recursive: true });
  const journal = join(old, 'meta', '_journal.json');
  const parsed = JSON.parse(await readFile(journal, 'utf8'));
  parsed.entries = parsed.entries.filter((e: { idx: number }) => e.idx < 55);
  await writeFile(journal, JSON.stringify(parsed));
  await runMigrations(url, old);
}
