// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Local runtime: the tools co-work can use. They run on the
 * developer's computer, only inside the open workspace folder. Secret files
 * and .git are refused, links that lead outside the folder are refused, and
 * secret-looking values are masked before a result leaves the machine.
 *
 * With editing on, edits and new files are kept in memory only. Reads and
 * searches show them as if applied; nothing is written here. The developer
 * reviews them as diffs in studio.ts.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { editablePath, lineStats, MAX_FILE_CHARS, MAX_FILES, type FileChange } from './changes.js';
import { isSecretPath, redactSecrets } from './secrets.js';

export interface ToolCall { id: string; name: string; arguments: string }
export interface ToolResult { content: string; label: string; ok: boolean }

export const TOOL_LIMITS = { files: 400, matches: 60, readLines: 300, chars: 12_000, fileBytes: 2_000_000, searchBytes: 400_000, line: 300 };
const clean = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const lf = (s: string) => s.replace(/\r\n/g, '\n');
/** The privacy filter's own placeholders: writing one into a file would destroy a real value. */
const MASK = /\[(?:[a-z ]+ )?removed\]/g;
const refuse = (content: string, label: string): ToolResult => ({ content, label, ok: false });

export class WorkspaceTools {
  masked = 0;
  readonly filesRead = new Set<string>();
  /** root: the workspace folder. list: its code files, relative with forward slashes. */
  constructor(private readonly root: string, private readonly list: () => Promise<string[]>, private readonly canEdit = false, private readonly fix?: { run: () => Promise<ToolResult>; locked: ReadonlySet<string> }) {}

  /** Proposed content by path. base: the file as it was, or null for a new file. */
  private readonly proposed = new Map<string, { base: string | null; content: string }>();

  /** The proposals, for review. A file edited back to what it was isn't a change. */
  changes(): FileChange[] {
    return [...this.proposed].filter(([, p]) => p.content !== p.base).map(([path, p]) => ({ path, lang: '', content: p.content, base: p.base }));
  }

  /** Everything touched so far, changed or not, for saving to disk. */
  drafts(): { path: string; base: string | null; content: string }[] { return [...this.proposed].map(([path, p]) => ({ path, ...p })); }

  /** Where a proposal may be written, checked again at that moment; null if it isn't allowed any more. */
  async target(rel: string, isNew: boolean): Promise<string | null> {
    if (!editablePath(rel).ok) return null;
    if (isNew) return (await this.exists(rel)) === false ? path.join(await fs.realpath(this.root), ...rel.split('/')) : null;
    return this.inside(rel);
  }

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
    const all = [...new Set([...(await this.list()).map(clean), ...this.proposed.keys()])].filter((p) => !isSecretPath(p));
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
        const mine = this.proposed.get(rel);
        const full = mine ? null : await this.inside(rel);
        if (!mine && !full) continue;
        try {
          if (full && (await fs.stat(full)).size > TOOL_LIMITS.searchBytes) continue;
          const body = mine ? mine.content : await fs.readFile(full!, 'utf8');
          if (!body.toLowerCase().includes(needle)) continue;
          body.split(/\r?\n/).forEach((l, n) => { if (hits.length < TOOL_LIMITS.matches && l.toLowerCase().includes(needle)) { hits.push(`${rel}:${n + 1}: ${l.trim().slice(0, TOOL_LIMITS.line)}`); inFiles.add(rel); } });
        } catch { /* unreadable: skip */ }
      }
      return { ok: true, label: `Searched for “${text.slice(0, 60)}” (${hits.length}${hits.length >= TOOL_LIMITS.matches ? '+' : ''} lines in ${inFiles.size} files)`, content: hits.length ? this.out(hits.join('\n') + (hits.length >= TOOL_LIMITS.matches ? '\n… more matches: narrow the search' : '')) : 'No matches.' };
    }

    if (call.name === 'read_file') {
      const rel = typeof a.path === 'string' ? clean(a.path) : '';
      const mine = this.proposed.get(rel);
      const full = mine ? null : await this.inside(rel);
      if (!mine && !full) return refuse("That file can't be read: it doesn't exist, is outside the workspace, or may hold secrets.", `Not allowed or not found: ${rel.slice(0, 120) || 'no path'}`);
      try {
        if (full) {
          const st = await fs.stat(full);
          if (!st.isFile()) return refuse('That is a folder. Use list_files.', `${rel} is a folder`);
          if (st.size > TOOL_LIMITS.fileBytes) return refuse('That file is too large to read.', `${rel} is too large`);
        }
        const body = mine ? mine.content : await fs.readFile(full!, 'utf8');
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
    if (this.fix && call.name === 'run_tests') return this.fix.run();
    if (this.canEdit && (call.name === 'edit_file' || call.name === 'create_file')) return this.propose(call.name, a);
    return refuse('There is no such tool.', `Refused an unknown tool: ${String(call.name).slice(0, 40)}`);
  }

  /** Keep an edit or a new file in memory. Nothing is written. */
  private async propose(kind: 'edit_file' | 'create_file', a: Record<string, unknown>): Promise<ToolResult> {
    const checked = editablePath(typeof a.path === 'string' ? a.path : '');
    if (!checked.ok) return refuse(`That path can't be changed: ${checked.reason}.`, `Not allowed: ${String(a.path).slice(0, 120)} (${checked.reason})`);
    let rel = checked.path;
    // These decide what the approved test command does, so they stay as the developer approved them.
    if (this.fix?.locked.has(rel.split('/').pop()!.toLowerCase())) return refuse('That file sets how the tests run, so it stays as it is in this mode. Tell the user if it needs changing.', `Not allowed: ${rel} (sets how tests run)`);
    const no = (why: string, label = why) => refuse(why, `${label}: ${rel}`);
    if (!this.proposed.has(rel) && this.proposed.size >= MAX_FILES) return no(`One task can change at most ${MAX_FILES} files. Finish with what you have.`, 'Too many files');

    if (kind === 'create_file') {
      const content = typeof a.content === 'string' ? a.content : null;
      if (content === null || content.length > MAX_FILE_CHARS) return no('The content is missing or too large.', 'Not created');
      if (content.match(MASK)) return no('The content holds a [removed] privacy placeholder. Read the value from configuration instead.', 'Not created');
      const mine = this.proposed.get(rel);
      if (mine && mine.base !== null) return no('That file already exists. Use edit_file.', 'Already exists');
      if (!mine && (await this.exists(rel)) !== false) return no('That file already exists or is outside the workspace. Use edit_file for existing files.', 'Not created');
      this.proposed.set(rel, { base: null, content });
      return { ok: true, label: `Proposed new file ${rel} (${lf(content).split('\n').length} lines)`, content: 'Proposed. The user will review it.' };
    }

    if (!this.proposed.has(rel)) {
      const full = await this.inside(rel);
      if (!full) return no("That file doesn't exist, is outside the workspace, or may hold secrets.", 'Not found or not allowed');
      // The file's real name: on Windows, a different upper/lower case is the same file.
      const real = editablePath(path.relative(await fs.realpath(this.root), full).replace(/\\/g, '/'));
      if (!real.ok) return no(`That path can't be changed: ${real.reason}.`, 'Not allowed');
      rel = real.path;
      if (!this.proposed.has(rel)) {
        try {
          const bytes = await fs.readFile(full);
          const text = bytes.toString('utf8');
          if (bytes.length > MAX_FILE_CHARS || text.includes('\u0000') || !Buffer.from(text, 'utf8').equals(bytes)) return no("That file is too large, or isn't plain UTF-8 text, so it can't be edited safely.", "Can't edit");
          this.proposed.set(rel, { base: text, content: text });
        } catch { return no("That file couldn't be read.", "Couldn't read"); }
      }
    }
    const cur = this.proposed.get(rel)!;
    const oldText = typeof a.old_text === 'string' ? lf(a.old_text) : '';
    const newText = typeof a.new_text === 'string' ? lf(a.new_text) : null;
    if (!oldText || newText === null) return no('old_text and new_text are both needed.', 'Edit not understood');
    const had = new Set(oldText.match(MASK) ?? []);
    if ((newText.match(MASK) ?? []).some((m) => !had.has(m))) return no('new_text holds a [removed] privacy placeholder, which would overwrite a real value. Leave that line out of the edit.', 'Edit refused');
    const text = lf(cur.content);
    const at = text.indexOf(oldText);
    if (at < 0) return no("old_text isn't in the file exactly as written. Read that part again; lines with masked values can't be matched, so edit around them.", "Edit didn't match");
    if (text.indexOf(oldText, at + 1) >= 0) return no('old_text appears more than once. Include more surrounding lines.', 'Edit was ambiguous');
    const next = text.slice(0, at) + newText + text.slice(at + oldText.length);
    if (next.length > MAX_FILE_CHARS) return no('The file would be too large.', 'Edit too large');
    // Keep the file's own line endings.
    const crlf = (cur.content.match(/\r\n/g)?.length ?? 0) * 2 > (cur.content.match(/\n/g)?.length ?? 0);
    const st = lineStats(text, next);
    cur.content = crlf ? next.replace(/\n/g, '\r\n') : next;
    return { ok: true, label: `Proposed an edit to ${rel} (+${st.added} −${st.removed})`, content: 'Proposed. The user will review it.' };
  }

  /** true = something is there, false = free and inside the workspace, null = not allowed. */
  private async exists(rel: string): Promise<boolean | null> {
    const root = await fs.realpath(this.root);
    const parts = rel.split('/');
    try { await fs.lstat(path.join(root, ...parts)); return true; } catch { /* free */ }
    // The nearest folder that exists must really be inside the workspace, not a link out of it.
    for (let n = parts.length - 1; n >= 0; n--) {
      try {
        const real = path.relative(root, await fs.realpath(path.join(root, ...parts.slice(0, n)))).replace(/\\/g, '/');
        if (real.startsWith('..') || path.isAbsolute(real)) return null;
        return editablePath([real, ...parts.slice(n)].filter(Boolean).join('/')).ok ? false : null;
      } catch { /* not made yet: look further up */ }
    }
    return null;
  }
}
