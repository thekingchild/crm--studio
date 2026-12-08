#!/usr/bin/env node
import { parseBridgeCliArgs, runStdioBridge } from './bridge.js';

export * from './bridge.js';

const isEntrypoint = process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('crm-studio-mcp');
if (isEntrypoint && process.env.NODE_ENV !== 'test') {
  try {
    const options = parseBridgeCliArgs(process.argv.slice(2));
    await runStdioBridge(options);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[crm-studio-mcp] ${msg}\n`);
    process.exit(1);
  }
}
