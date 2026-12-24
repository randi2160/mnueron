/**
 * Local runtime: the read-only tools co-work can use. They run on the
 * developer's computer, only inside the open workspace folder. Secret files
 * and .git are refused, links that lead outside the folder are refused, and
 * secret-looking values are masked before a result leaves the machine.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { isSecretPath, redactSecrets } from './secrets.js';

export interface ToolCall { id: string; name: string; arguments: string }
export interface ToolResult { content: string; label: string; ok: boolean }

export const TOOL_LIMITS = { files: 400, matches: 60, readLines: 300, chars: 12_000, fileBytes: 2_000_000, searchBytes: 400_000, line: 300 };
const clean = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const refuse = (content: string, label: string): ToolResult => ({ content, label, ok: false });

export class WorkspaceTools {
  masked = 0;
  readonly filesRead = new Set<string>();
  /** root: the workspace folder. list: its code files, relative with forward slashes. */
  constructor(private readonly root: string, private readonly list: () => Promise<string[]>) {}

  /** The real path of a file inside the workspace, or null if it may not be read. */
  private async inside(rel: string): Promise<string | null> {
    const p = clean(rel);
    if (!p || p.startsWith('/') || /^[a-z]:/i.test(p) || p.split('/').some((s) => s === '..' || s.toLowerCase() === '.git') || isSecretPath(p)) return null;
    try {
      const root = await fs.realpath(this.root);
      const full = await fs.realpath(path.join(root, ...p.split('/')));
      const real = path.relative(root, full).replace(/\\/g, '/');
      // A link can point outside the folder, or at a secret file.
      if (!real || real.startsWith('..') || path.isAbsolute(real) || isSecretPath(real) || real.split('/').some((s) => s.toLowerCase() === '.git')) return null;
      return full;
    } catch { return null; }
  }

  private async files(folder: unknown): Promise<string[]> {
    const f = typeof folder === 'string' ? clean(folder) : '';
    const all = (await this.list()).map(clean).filter((p) => !isSecretPath(p));
    return (f && f !== '.' ? all.filter((p) => p === f || p.startsWith(f + '/')) : all).sort();
  }

  private out(text: string): string {
    const r = redactSecrets(text);
    this.masked += r.count;
    return r.text.length > TOOL_LIMITS.chars ? r.text.slice(0, TOOL_LIMITS.chars) + '\n… (cut short: ask for a smaller part)' : r.text;
  }

  async run(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    let a: Record<string, unknown>;
    try { a = JSON.parse(call.arguments || '{}'); } catch { return refuse('The arguments were not valid JSON.', 'Skipped a request it got wrong'); }
    if (!a || typeof a !== 'object') return refuse('The arguments were not an object.', 'Skipped a request it got wrong');

    if (call.name === 'list_files') {
      const files = await this.files(a.folder);
      const where = typeof a.folder === 'string' && a.folder ? a.folder : 'the project';
      return { ok: true, label: `Listed ${where} (${files.length} files)`, content: files.length ? this.out(files.slice(0, TOOL_LIMITS.files).join('\n') + (files.length > TOOL_LIMITS.files ? `\n… ${files.length - TOOL_LIMITS.files} more: list a folder to see them` : '')) : 'No code files there.' };
    }

    if (call.name === 'search_code') {
      const text = typeof a.text === 'string' ? a.text.trim() : '';
      if (text.length < 2) return refuse('Search for at least 2 characters.', 'Skipped an empty search');
      const needle = text.toLowerCase();
      const hits: string[] = [];
      const inFiles = new Set<string>();
      for (const rel of await this.files(a.folder)) {
        if (signal?.aborted || hits.length >= TOOL_LIMITS.matches) break;
        const full = await this.inside(rel);
        if (!full) continue;
        try {
          if ((await fs.stat(full)).size > TOOL_LIMITS.searchBytes) continue;
          const body = await fs.readFile(full, 'utf8');
          if (!body.toLowerCase().includes(needle)) continue;
          body.split(/\r?\n/).forEach((l, n) => { if (hits.length < TOOL_LIMITS.matches && l.toLowerCase().includes(needle)) { hits.push(`${rel}:${n + 1}: ${l.trim().slice(0, TOOL_LIMITS.line)}`); inFiles.add(rel); } });
        } catch { /* unreadable: skip */ }
      }
      return { ok: true, label: `Searched for “${text.slice(0, 60)}” (${hits.length}${hits.length >= TOOL_LIMITS.matches ? '+' : ''} lines in ${inFiles.size} files)`, content: hits.length ? this.out(hits.join('\n') + (hits.length >= TOOL_LIMITS.matches ? '\n… more matches: narrow the search' : '')) : 'No matches.' };
    }

    if (call.name === 'read_file') {
      const rel = typeof a.path === 'string' ? clean(a.path) : '';
      const full = await this.inside(rel);
      if (!full) return refuse("That file can't be read: it doesn't exist, is outside the workspace, or may hold secrets.", `Not allowed or not found: ${rel.slice(0, 120) || 'no path'}`);
      try {
        const st = await fs.stat(full);
        if (!st.isFile()) return refuse('That is a folder. Use list_files.', `${rel} is a folder`);
        if (st.size > TOOL_LIMITS.fileBytes) return refuse('That file is too large to read.', `${rel} is too large`);
        const body = await fs.readFile(full, 'utf8');
        if (body.includes('\u0000')) return refuse('That is not a text file.', `${rel} isn't a text file`);
        // Mask before splitting, so a multi-line private key is caught whole.
        const r = redactSecrets(body);
        this.masked += r.count;
        const lines = r.text.split(/\r?\n/);
        const int = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : d);
        const from = Math.min(Math.max(1, int(a.start_line, 1)), lines.length);
        const to = Math.min(lines.length, from + TOOL_LIMITS.readLines - 1, Math.max(from, int(a.end_line, lines.length)));
        let text = '', last = from - 1;
        for (let n = from; n <= to; n++) {
          const row = `${n}: ${lines[n - 1]}\n`;
          if (text.length + row.length > TOOL_LIMITS.chars) { if (n === from) { text = row.slice(0, TOOL_LIMITS.chars); last = n; } break; }
          text += row; last = n;
        }
        this.filesRead.add(rel);
        return { ok: true, label: `Read ${rel} (lines ${from}–${last} of ${lines.length})`, content: `${rel}, lines ${from}-${last} of ${lines.length}:\n${text}` };
      } catch { return refuse("That file couldn't be read.", `Couldn't read ${rel}`); }
    }
    return refuse('There is no such tool.', `Refused an unknown tool: ${String(call.name).slice(0, 40)}`);
  }
}
