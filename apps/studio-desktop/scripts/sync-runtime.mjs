// Co-work's file tools, loop and test runner are shared with the VS Code extension.
// They live in sdks/vscode/src/runtime; this copies them here. `--check` only compares.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '../../../sdks/vscode/src/runtime'), to = join(here, '../src/runtime');
export const FILES = ['agent.ts', 'agent-tools.ts', 'changes.ts', 'fixer.ts', 'secrets.ts', 'tests.ts'];
const NOTE = '// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync\n';
const lf = (s) => s.replace(/\r\n/g, '\n');
const stale = [];
mkdirSync(to, { recursive: true });
for (const f of FILES) {
  const want = NOTE + lf(readFileSync(join(from, f), 'utf8'));
  let have = ''; try { have = lf(readFileSync(join(to, f), 'utf8')); } catch { /* new */ }
  if (have === want) continue;
  stale.push(f);
  if (!process.argv.includes('--check')) writeFileSync(join(to, f), want);
}
if (process.argv.includes('--check') && stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run: npm run sync`); process.exit(1); }
