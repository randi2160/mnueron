/**
 * Local runtime: the repository index. A per-workspace list of files and the
 * symbols each defines (functions, classes, types, constants), plus a capped
 * slice of their text, so Studio can find the files a question is about
 * without re-reading the workspace on every request. Stays on the machine;
 * kept current by a file watcher. Secret files are never read.
 */
import * as vscode from 'vscode';

import { isSecretPath } from './secrets.js';

export const CODE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,kt,cs,rb,php,swift,sql,md,json,yml,yaml,toml,sh,ps1,css,scss,html,vue,svelte}';
export const EXCLUDE_GLOB = '**/{node_modules,.git,dist,build,out,.next,coverage,.venv,venv,__pycache__,target,vendor,.turbo}/**';
export const INDEX_LIMITS = { files: 3000, fileBytes: 200_000, textPerFile: 40_000, totalText: 24_000_000 };

const SYMBOL_PATTERNS: RegExp[] = [
  /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
  /\b(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/g,
  /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
  /^\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/gm,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/gm,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm,
  /^\s*(?:pub\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_]\w*)/gm,
  /^\s*CREATE\s+(?:TABLE|FUNCTION|VIEW|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w.]+)/gim,
];

/** Names a file defines. Pure. */
export function extractSymbols(text: string): string[] {
  const out = new Set<string>();
  for (const re of SYMBOL_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) if (m[1] && m[1].length >= 3) out.add(m[1]);
    if (out.size > 400) break;
  }
  return [...out];
}

export interface IndexedFile { path: string; symbols: string[]; text: string; size: number }

/** Score a file for a set of search terms. Pure. */
export function scoreFile(f: Pick<IndexedFile, 'path' | 'symbols' | 'text'>, terms: string[]): number {
  const path = f.path.toLowerCase();
  const syms = f.symbols.map((s) => s.toLowerCase());
  const text = f.text.toLowerCase();
  let score = 0;
  for (const t of terms) {
    const lt = t.toLowerCase();
    const base = lt.split('/').pop()!.replace(/\.[a-z0-9]+$/, '');
    if (path === lt || path.endsWith('/' + lt)) score += 12;
    else if (path.includes(base) && base.length >= 4) score += 5;
    if (syms.includes(lt)) score += 8;
    else if (syms.some((s) => s.includes(lt) || (lt.length >= 6 && lt.includes(s) && s.length >= 6))) score += 3;
    if (text.includes(lt)) score += 1 + Math.min(4, text.split(lt).length - 2);
  }
  // Tests and docs mentioning a symbol are useful, but the defining file first.
  if (score > 0 && /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\./.test(path)) score -= 1;
  return score;
}

export class RepoIndex implements vscode.Disposable {
  private files = new Map<string, IndexedFile>();
  private building: Promise<void> | null = null;
  private watcher?: vscode.FileSystemWatcher;
  private textBudget = INDEX_LIMITS.totalText;
  builtAt = 0;

  get size(): number { return this.files.size; }

  /** Build once (later calls wait for the same build). */
  ready(): Promise<void> {
    if (!this.building) this.building = this.build();
    return this.building;
  }

  private rel(uri: vscode.Uri): string {
    return vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
  }

  private async add(uri: vscode.Uri): Promise<void> {
    const path = this.rel(uri);
    if (isSecretPath(path) || /(^|\/)(node_modules|\.git|dist|build|out|\.next|coverage)\//.test(path)) return;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > INDEX_LIMITS.fileBytes) { this.files.set(path, { path, symbols: [], text: '', size: stat.size }); return; }
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      const prev = this.files.get(path);
      if (prev) this.textBudget += prev.text.length;
      const keep = Math.min(text.length, INDEX_LIMITS.textPerFile, Math.max(0, this.textBudget));
      this.textBudget -= keep;
      this.files.set(path, { path, symbols: extractSymbols(text), text: text.slice(0, keep), size: stat.size });
    } catch { /* unreadable: skip */ }
  }

  private async build(): Promise<void> {
    if (!vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.length) return;
    const uris = await vscode.workspace.findFiles(CODE_GLOB, EXCLUDE_GLOB, INDEX_LIMITS.files);
    for (let i = 0; i < uris.length; i += 25) await Promise.all(uris.slice(i, i + 25).map((u) => this.add(u)));
    this.builtAt = Date.now();
    if (!this.watcher) {
      this.watcher = vscode.workspace.createFileSystemWatcher(CODE_GLOB);
      this.watcher.onDidChange((u) => void this.add(u));
      this.watcher.onDidCreate((u) => void this.add(u));
      this.watcher.onDidDelete((u) => {
        const p = this.rel(u);
        const prev = this.files.get(p);
        if (prev) this.textBudget += prev.text.length;
        this.files.delete(p);
      });
    }
  }

  /** The best-matching files for the terms, best first. */
  async search(terms: string[], limit = 6, exclude: string[] = []): Promise<{ path: string; score: number }[]> {
    await this.ready();
    if (terms.length === 0) return [];
    return [...this.files.values()]
      .filter((f) => !exclude.includes(f.path))
      .map((f) => ({ path: f.path, score: scoreFile(f, terms) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, limit);
  }

  dispose(): void { this.watcher?.dispose(); this.files.clear(); }
}
