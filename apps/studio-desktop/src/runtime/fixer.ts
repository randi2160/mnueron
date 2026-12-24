// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Fix until tests pass: saves the task's changes to disk, runs the one
 * command the developer approved, and reports what happened. It is the only
 * co-work code that writes files or starts a process.
 *
 *   - every file's original bytes are kept before its first write
 *   - a file that isn't as Studio left it is never overwritten: the task stops
 *   - test runs are counted, and the result shown to the developer comes from
 *     the last run here, not from what the model says
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import type { ToolResult, WorkspaceTools } from './agent-tools.js';
import { failureSummary, type TestRun } from './tests.js';

export const MAX_TEST_RUNS = 6;
export interface SavedFile { path: string; before: Buffer | null; after: string }
export class ConflictError extends Error {}

const TEST_FILE = /(^|\/)(__tests__|tests?|specs?)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$/i;

export class Fixer {
  runs = 0;
  /** The last run, and whether anything changed after it. */
  last: { ok: boolean; stale: boolean } | null = null;
  private readonly files = new Map<string, SavedFile>();

  constructor(private readonly tools: WorkspaceTools, private readonly o: {
    command: string;
    run: () => Promise<TestRun>;
    /** Called before the first write of each batch, so the backup is on disk before the files change. */
    backup: (files: SavedFile[]) => Promise<void>;
    /** True if the developer has unsaved edits in this file. */
    isDirty: (full: string) => boolean;
    signal: AbortSignal;
  }) {}

  /** Files that differ from how the task found them. */
  saved(): SavedFile[] { return [...this.files.values()].filter((f) => f.before === null || f.before.toString('utf8') !== f.after); }
  changedTests(): string[] { return this.saved().map((f) => f.path).filter((p) => TEST_FILE.test(p)); }

  /** Save proposals that aren't on disk yet. */
  private async flush(): Promise<number> {
    const todo: { rel: string; full: string; before: Buffer | null; content: string }[] = [];
    for (const p of this.tools.drafts()) {
      const prev = this.files.get(p.path);
      if (prev ? prev.after === p.content : p.content === p.base) continue;
      const full = await this.tools.target(p.path, !prev && p.base === null);
      if (!full) throw new ConflictError(`${p.path} can't be written there any more.`);
      const expected = prev ? prev.after : p.base;
      let now: Buffer | null = null;
      try { now = await fs.readFile(full); } catch { /* not there */ }
      if ((now === null) !== (expected === null) || (now && now.toString('utf8') !== expected) || this.o.isDirty(full)) throw new ConflictError(`${p.path} was changed while Studio was working, so it stopped.`);
      todo.push({ rel: p.path, full, before: prev ? prev.before : now, content: p.content });
    }
    if (!todo.length) return 0;
    const next = new Map(this.files);
    for (const t of todo) next.set(t.rel, { path: t.rel, before: t.before, after: t.content });
    await this.o.backup([...next.values()]);
    for (const t of todo) {
      if (this.o.signal.aborted) break;
      await fs.mkdir(path.dirname(t.full), { recursive: true });
      await fs.writeFile(t.full, t.content, 'utf8');
      this.files.set(t.rel, next.get(t.rel)!);
      if (this.last) this.last.stale = true;
    }
    return todo.length;
  }

  /** The run_tests tool. */
  async runTests(): Promise<ToolResult> {
    if (this.runs >= MAX_TEST_RUNS) return { ok: false, label: 'No test runs left', content: `All ${MAX_TEST_RUNS} test runs are used. Finish now and say what still fails.` };
    await this.flush();
    if (this.o.signal.aborted) return { ok: false, label: 'Stopped', content: 'Stopped by the user.' };
    this.runs++;
    const r = await this.o.run();
    if (this.o.signal.aborted) return { ok: false, label: 'Stopped the tests', content: 'Stopped by the user.' };
    const ok = r.exitCode === 0 && !r.timedOut;
    this.last = { ok, stale: false };
    const secs = `${(r.ms / 1000).toFixed(1)}s`, left = `${MAX_TEST_RUNS - this.runs} runs left.`;
    return ok
      ? { ok, label: `Ran ${this.o.command}: passed (${secs})`, content: `Passed (exit 0, ${secs}). ${left}` }
      : { ok, label: `Ran ${this.o.command}: ${r.timedOut ? 'timed out' : 'failed'} (${secs})`, content: `${r.timedOut ? 'Timed out' : `Failed (exit ${r.exitCode})`} after ${secs}. ${left}\n\n${failureSummary(r.output)}` };
  }

  /** The model has finished: save and test anything it changed after its last run. */
  async finish(): Promise<void> {
    const changed = await this.flush();
    if ((changed || (this.last?.stale ?? this.files.size > 0)) && this.runs < MAX_TEST_RUNS && !this.o.signal.aborted) await this.runTests();
  }

  verdict(): { ok: boolean; text: string } {
    const n = `${this.runs} test run${this.runs === 1 ? '' : 's'}`;
    if (!this.last) return { ok: false, text: 'The tests were not run.' };
    if (this.last.stale) return { ok: false, text: `Not confirmed: files changed after the last of ${n}.` };
    return this.last.ok ? { ok: true, text: `Tests pass (${n}).` } : { ok: false, text: `Tests still fail (${n}).` };
  }
}
