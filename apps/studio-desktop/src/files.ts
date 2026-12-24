/** The code files in a folder, for co-work's list and search tools. Same kinds and skipped folders as the VS Code extension. */
import { promises as fs } from 'node:fs';
import { extname, join } from 'node:path';

const KINDS = new Set('ts tsx js jsx mjs cjs py go rs java kt cs rb php swift sql md json yml yaml toml sh ps1 css scss html vue svelte'.split(' ').map((x) => '.' + x));
const SKIP = new Set('node_modules .git dist build out .next coverage .venv venv __pycache__ target vendor .turbo'.split(' '));

export async function listCodeFiles(root: string, max = 5000): Promise<string[]> {
  const out: string[] = [];
  const queue = [''];
  while (queue.length && out.length < max) {
    const dir = queue.shift()!;
    let entries;
    try { entries = await fs.readdir(join(root, dir), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      // Links aren't followed: isDirectory() and isFile() are false for them.
      if (e.isDirectory()) { if (!SKIP.has(e.name)) queue.push(rel); }
      else if (e.isFile() && KINDS.has(extname(e.name).toLowerCase()) && out.length < max) out.push(rel);
    }
  }
  return out;
}
