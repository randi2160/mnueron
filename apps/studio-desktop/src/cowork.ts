/**
 * Co-work in the desktop app: Investigate, Co-work and Fix until tests pass
 * on a folder the person picked. The web page can only ask for a task, a
 * review or an undo. What it may touch is decided here and in the app's own
 * windows (passed in as deps), never by the page.
 *
 * No Electron import, so all of it can be tested with plain Node.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { diffLines, type DiffLine } from './diff';
import { listCodeFiles } from './files';
import { investigate, type AgentReply } from './runtime/agent';
import { WorkspaceTools } from './runtime/agent-tools';
import { lineStats, type FileChange } from './runtime/changes';
import { ConflictError, Fixer, type SavedFile } from './runtime/fixer';
import { DETECT_FILES, detectTestCommand, runTests } from './runtime/tests';

export type Kind = 'investigate' | 'cowork' | 'fix';
export interface TaskRequest { kind: Kind; question: string; history: { role: 'user' | 'assistant'; content: string }[]; model?: string; conversationId?: string; projectId?: string; useMemory: boolean }
export interface ChangeInfo { path: string; added: number; removed: number; isNew: boolean }
export interface ReviewFile extends ChangeInfo { lines: DiffLine[] }
export interface TaskResult {
  ok: boolean; error?: string; text?: string; model?: string; billing?: string; costMicros: number; filesRead: number; masked: number; limited?: boolean;
  conversationId?: string | null; notes?: AgentReply['notes'];
  changes: ChangeInfo[]; tested?: { ok: boolean; text: string; files: string[]; tests: string[] };
}
type StepReply = { ok: true; data: AgentReply } | { ok: false; status: number; error: string; detail?: string };
export interface Deps {
  step(body: Record<string, unknown>, signal: AbortSignal): Promise<StepReply>;
  onActivity(text: string, costMicros: number): void;
  /** The app's own window: the command as approved or edited, or null for no. */
  approveCommand(folder: string, command: string): Promise<string | null>;
  /** The app's own window: the paths the person ticked, or null for no. */
  review(folder: string, files: ReviewFile[]): Promise<string[] | null>;
  /** Where originals are kept, so Undo works after a restart. */
  backupDir: string;
}

const BUDGET_MICROS = 500_000;
const LOCKED: ReadonlySet<string> = new Set([...DETECT_FILES.map((f) => f.toLowerCase()), 'package-lock.json', 'makefile']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the page sent, checked. Null if it isn't a task. Pure. */
export function cleanRequest(raw: unknown): TaskRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== 'investigate' && r.kind !== 'cowork' && r.kind !== 'fix') return null;
  const question = typeof r.question === 'string' ? r.question.trim().slice(0, 20_000) : '';
  if (!question) return null;
  const history = (Array.isArray(r.history) ? r.history : []).filter((m): m is { role: 'user' | 'assistant'; content: string } => !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && !!m.content.trim()).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 40_000) }));
  const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : undefined);
  return { kind: r.kind, question, history, model: typeof r.model === 'string' && r.model ? r.model.slice(0, 120) : undefined, conversationId: id(r.conversationId), projectId: id(r.projectId), useMemory: r.useMemory !== false };
}

const info = (c: { path: string; base?: string | null; content: string }): ChangeInfo => ({ path: c.path, isNew: c.base == null, ...lineStats(c.base ?? '', c.content) });
const same = (a: Buffer | null, text: string | null) => (a === null ? text === null : text !== null && a.toString('utf8') === text);
const readOrNull = async (p: string) => { try { return await fs.readFile(p); } catch { return null; } };

export class Cowork {
  folder: string | null = null;
  private abort: AbortController | null = null;
  private tools: WorkspaceTools | null = null;
  private pending: FileChange[] = [];
  /** What the last task saved, with the original bytes. */
  private saved: SavedFile[] = [];
  private acting = false;

  constructor(private readonly d: Deps) {}

  get busy(): boolean { return this.abort !== null || this.acting; }
  state() { return { folder: this.folder ? path.basename(this.folder) : null, busy: this.busy, canUndo: this.saved.length > 0, pending: this.pending.map(info) }; }

  private backupFile(): string { return path.join(this.d.backupDir, Buffer.from(this.folder!.toLowerCase()).toString('base64url').slice(-120) + '.json'); }
  private async keep(files: SavedFile[]): Promise<void> {
    if (!files.length) { await fs.rm(this.backupFile(), { force: true }); return; }
    await fs.mkdir(this.d.backupDir, { recursive: true });
    await fs.writeFile(this.backupFile(), JSON.stringify(files.map((f) => ({ ...f, before: f.before?.toString('base64') ?? null }))));
  }

  /** Called only with a folder picked in the system dialog. */
  async open(folder: string): Promise<void> {
    if (this.busy) throw new Error('A task is running.');
    this.folder = await fs.realpath(folder);
    this.tools = null; this.pending = []; this.saved = [];
    try { this.saved = (JSON.parse(await fs.readFile(this.backupFile(), 'utf8')) as { path: string; before: string | null; after: string }[]).map((f) => ({ path: f.path, before: f.before === null ? null : Buffer.from(f.before, 'base64'), after: f.after })); } catch { /* nothing to undo */ }
  }

  stop(): void { this.abort?.abort(); }

  private async testCommand(): Promise<string> {
    const files: Record<string, string | undefined> = {};
    for (const n of DETECT_FILES) { const b = await readOrNull(path.join(this.folder!, n)); if (b) files[n] = b.toString('utf8'); }
    return detectTestCommand(files)?.command ?? '';
  }

  async run(req: TaskRequest): Promise<TaskResult> {
    const no = (error: string): TaskResult => ({ ok: false, error, costMicros: 0, filesRead: 0, masked: 0, changes: [] });
    if (!this.folder) return no('Choose a folder first.');
    if (this.busy) return no('Studio is already working on a task.');
    const folder = this.folder;
    const ctl = (this.abort = new AbortController());
    try {
      let command = '';
      if (req.kind === 'fix') {
        command = (await this.d.approveCommand(folder, await this.testCommand()))?.trim() ?? '';
        if (!command || ctl.signal.aborted) return no('Not started: Studio needs your OK to change files and run the tests.');
      }
      let list: Promise<string[]> | undefined;
      let fixer: Fixer | null = null;
      const tools = new WorkspaceTools(folder, () => (list ??= listCodeFiles(folder)), req.kind !== 'investigate', req.kind === 'fix' ? { run: () => fixer!.runTests(), locked: LOCKED } : undefined);
      if (req.kind === 'fix') fixer = new Fixer(tools, { command, signal: ctl.signal, isDirty: () => false, backup: (f) => this.keep(f), run: () => { this.d.onActivity(`Running ${command}…`, -1); return runTests(command, folder, { signal: ctl.signal }); } });
      this.tools = tools; this.pending = [];
      const done = (r: Partial<TaskResult> & { ok: boolean; costMicros: number }): TaskResult => {
        if (fixer?.saved().length) this.saved = fixer.saved();
        if (req.kind === 'cowork') this.pending = tools.changes();
        const v = fixer && (r.ok || fixer.runs || fixer.saved().length) ? fixer.verdict() : null;
        return { filesRead: tools.filesRead.size, masked: tools.masked, changes: this.pending.map(info), ...(v ? { tested: { ...v, files: fixer!.saved().map((f) => f.path), tests: fixer!.changedTests() } } : {}), ...r };
      };
      let cost = 0;
      try {
        const r = await investigate({
          kind: req.kind, question: req.question, history: req.history, model: req.model, tools, signal: ctl.signal, budgetMicros: BUDGET_MICROS,
          onActivity: (label, c) => { cost = c; this.d.onActivity(label, c); },
          step: (body) => this.d.step({ ...body, client: 'web', repository: path.basename(folder), ...(req.useMemory ? {} : { use_memory: false }), ...(req.conversationId ? { conversation_id: req.conversationId } : {}), ...(req.projectId ? { project_id: req.projectId } : {}) }, ctl.signal),
        });
        if (!r.ok) return done({ ok: false, error: r.error, costMicros: r.costMicros });
        cost = r.costMicros;
        if (fixer) await fixer.finish();
        return done({ ok: true, text: r.reply.text, model: r.reply.model.modelId, billing: r.reply.billing, costMicros: r.costMicros, limited: r.limited, conversationId: r.reply.conversation_id ?? null, notes: r.notes });
      } catch (e) {
        return done({ ok: false, error: e instanceof ConflictError ? e.message : `Studio failed: ${(e as Error).message}`, costMicros: cost });
      }
    } finally { this.abort = null; }
  }

  /** Show the proposals in the app's own window, then save only what the person ticked. */
  async review(): Promise<{ applied: string[]; skipped: string[]; left: number }> {
    const none = { applied: [], skipped: [], left: this.pending.length };
    if (this.busy || !this.folder || !this.tools || !this.pending.length) return none;
    this.acting = true;
    try {
      const picked = await this.d.review(this.folder, this.pending.map((c) => ({ ...info(c), lines: diffLines(c.base ?? '', c.content) })));
      if (!picked) return none;
      const applied: string[] = [], skipped: string[] = [];
      const ready: { c: FileChange; full: string; before: Buffer | null }[] = [];
      for (const c of this.pending.filter((x) => picked.includes(x.path))) {
        const full = await this.tools.target(c.path, c.base === null);
        const before = full ? await readOrNull(full) : null;
        // Changed since Studio read it: never build on a different version.
        if (!full || !same(before, c.base ?? null)) { skipped.push(c.path); continue; }
        ready.push({ c, full, before });
      }
      if (ready.length) {
        const next = [...ready.map(({ c, before }) => ({ path: c.path, before, after: c.content }))];
        await this.keep(next);
        this.saved = next;
        for (const { c, full } of ready) { await fs.mkdir(path.dirname(full), { recursive: true }); await fs.writeFile(full, c.content, 'utf8'); applied.push(c.path); }
      }
      this.pending = this.pending.filter((c) => !applied.includes(c.path));
      return { applied, skipped, left: this.pending.length };
    } finally { this.acting = false; }
  }

  /** Put back what the last task changed, except files edited since. */
  async undo(): Promise<{ undone: string[]; kept: string[] }> {
    if (this.busy || !this.folder) return { undone: [], kept: [] };
    this.acting = true;
    try {
      const undone: string[] = [], kept: SavedFile[] = [];
      const tools = this.tools ?? new WorkspaceTools(this.folder, async () => [], true);
      for (const f of [...this.saved].reverse()) {
        const full = await tools.target(f.path, false);
        const now = full ? await readOrNull(full) : null;
        if (!full || !same(now, f.after)) { kept.push(f); continue; }
        try { if (f.before === null) await fs.rm(full); else await fs.writeFile(full, f.before); undone.push(f.path); } catch { kept.push(f); }
      }
      this.saved = kept.reverse();
      await this.keep(this.saved);
      return { undone, kept: this.saved.map((f) => f.path) };
    } finally { this.acting = false; }
  }
}
