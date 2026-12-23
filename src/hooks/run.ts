/**
 * Always-on memory for Claude Code: the hook runtime. Each hook reads Claude
 * Code's JSON on stdin and must never break the session: any failure or
 * timeout ends quietly with exit 0 and no output.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig, makeProvider } from '../config.js';
import { redact } from '../store/redactor.js';
import type { Memory } from '../store/provider.js';
import {
  coverage, digestTranscript, formatRecall, hookSettings, hooksStatus, installOurHooks, MEMORY_GUIDANCE,
  projectKey, rankSessionStart, removeOurHooks, shouldRecallForPrompt, type ClaudeSettings, type RecallItem,
} from './claude-code.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, '..', 'cli.js');
/** Hooks call the small, fast entry point (see src/hook.ts), not the full CLI. */
const HOOK_ENTRY = resolve(HERE, '..', 'hook.js');

interface HookInput {
  session_id?: string; transcript_path?: string; cwd?: string; prompt?: string;
  source?: string; trigger?: string; reason?: string; last_assistant_message?: string;
}

async function readStdin(limitMs = 2000): Promise<HookInput> {
  if (process.stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  const done = new Promise<void>((res) => {
    process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
    process.stdin.on('end', () => res());
    process.stdin.on('error', () => res());
  });
  await Promise.race([done, new Promise((r) => setTimeout(r, limitMs))]);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as HookInput; } catch { return {}; }
}

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

const toItem = (m: Memory): RecallItem => ({ id: m.id, content: m.content, namespace: m.namespace, tags: m.tags ?? [], created_at: m.created_at });

function emitContext(event: 'SessionStart' | 'UserPromptSubmit', text: string): void {
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

/** Memory ids already shown in this session, so the per-prompt hook never repeats one. */
function seenFile(session: string): string {
  const dir = join(tmpdir(), 'mnueron-hooks');
  mkdirSync(dir, { recursive: true });
  return join(dir, `${session.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'unknown'}.json`);
}
function loadSeen(session: string): Set<string> {
  try { return new Set(JSON.parse(readFileSync(seenFile(session), 'utf8')) as string[]); } catch { return new Set(); }
}
function saveSeen(session: string, ids: Set<string>): void {
  try { writeFileSync(seenFile(session), JSON.stringify([...ids].slice(-500))); } catch { /* best effort */ }
}

async function sessionStart(input: HookInput): Promise<void> {
  const project = projectKey(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const provider = makeProvider(loadConfig());
  try {
    const [plans, summaries, related] = await Promise.all([
      provider.search({ query: `${project} plan status next steps`, tags: ['master-plan'], k: 2 }).catch(() => []),
      provider.list({ tags: ['session-summary'], metadata_filter: { project }, limit: 3 }).catch(() => []),
      provider.search({ query: `${project} decisions status next steps`, k: 6 }).catch(() => []),
    ]);
    const relevant = related.filter((m) => coverage(project, m.content) > 0 || m.tags.includes('decision'));
    const items = rankSessionStart([...plans, ...summaries, ...relevant].map(toItem)).slice(0, 8);
    const seen = loadSeen(input.session_id ?? '');
    items.forEach((m) => seen.add(m.id));
    saveSeen(input.session_id ?? '', seen);
    emitContext('SessionStart', formatRecall(items, {
      title: `Recalled for project "${project}" at session start.`,
      budgetChars: 7000,
      footer: MEMORY_GUIDANCE,
    }) || `<mnueron_memory>\nNo saved notes for "${project}" yet.\n${MEMORY_GUIDANCE}\n</mnueron_memory>`);
  } finally {
    await provider.close().catch(() => {});
  }
}

async function promptRecall(input: HookInput): Promise<void> {
  const prompt = input.prompt ?? '';
  if (!shouldRecallForPrompt(prompt)) return;
  const provider = makeProvider(loadConfig());
  try {
    const hits = await provider.search({ query: prompt.slice(0, 500), k: 6, client: 'claude-code-hook' });
    const seen = loadSeen(input.session_id ?? '');
    // Only clear matches, never one already shown this session.
    const picks = hits.filter((m) => !seen.has(m.id) && coverage(prompt, m.content) >= 0.34).slice(0, 3).map(toItem);
    if (!picks.length) return;
    picks.forEach((m) => seen.add(m.id));
    saveSeen(input.session_id ?? '', seen);
    emitContext('UserPromptSubmit', formatRecall(picks, { title: 'Possibly relevant notes for this request.', budgetChars: 3500, perItemChars: 1000 }));
  } finally {
    await provider.close().catch(() => {});
  }
}

/** Save a redacted digest of the session. Runs inline (PreCompact) or detached (SessionEnd). */
export async function saveSession(args: { transcript: string; session: string; event: string; cwd: string; lastAssistant?: string }): Promise<void> {
  if (!args.transcript || !existsSync(args.transcript)) return;
  const lines = readFileSync(args.transcript, 'utf8').split('\n').filter(Boolean);
  const project = projectKey(args.cwd);
  const d = digestTranscript(lines, { project, when: Date.now(), event: args.event, lastAssistant: args.lastAssistant });
  if (!d.worthSaving) return;
  const cfg = loadConfig();
  const provider = makeProvider(cfg);
  try {
    const { content, count } = redact(d.text);
    await provider.save({
      content,
      namespace: cfg.defaultNamespace,
      tags: ['session-summary', 'auto', 'claude-code'],
      source: 'hook',
      // One memory per session and event: a repeat run updates rather than duplicates where the store dedups by source_ref.
      source_ref: `claude-code:${args.session}:${args.event}:${d.prompts}`,
      metadata: { project, cwd: args.cwd, session_id: args.session, event: args.event, files_changed: d.files.length, prompts: d.prompts, commands: d.commands, redactions: count },
    });
  } finally {
    await provider.close().catch(() => {});
  }
}

export async function runHook(sub: string, argv: string[] = []): Promise<void> {
  const s = hookSettings(process.env);
  try {
    if (sub === 'save') {
      // Detached worker started by session-end.
      const get = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] ?? '' : ''; };
      await within(saveSession({ transcript: get('transcript'), session: get('session'), event: get('event') || 'SessionEnd', cwd: get('cwd') || process.cwd() }), 60_000);
      return;
    }
    const input = await readStdin();
    if (sub === 'session-start' && s.sessionStart) await within(sessionStart(input), 10_000);
    else if (sub === 'prompt' && s.promptRecall) await within(promptRecall(input), 5_000);
    else if (sub === 'pre-compact' && s.save) {
      await within(saveSession({ transcript: input.transcript_path ?? '', session: input.session_id ?? '', event: `PreCompact:${input.trigger ?? 'auto'}`, cwd: input.cwd ?? process.cwd() }), 25_000);
    } else if (sub === 'session-end' && s.save && input.transcript_path) {
      // SessionEnd hooks get ~1.5 s: hand the save to a detached process and return at once.
      const child = spawn(process.execPath, [CLI, 'hook', 'save', '--transcript', input.transcript_path, '--session', input.session_id ?? '', '--event', `SessionEnd:${input.reason ?? 'other'}`, '--cwd', input.cwd ?? process.cwd()], {
        detached: true, stdio: 'ignore', env: process.env, windowsHide: true,
      });
      child.unref();
    }
  } catch (e) {
    // Never break the user's session because memory is unavailable.
    process.stderr.write(`[mnueron hook ${sub}] skipped: ${(e as Error)?.message ?? e}\n`);
  }
}

// ─── install / uninstall ─────────────────────────────────────────────

export function claudeSettingsPath(scope: 'user' | 'project', cwd = process.cwd()): string {
  return scope === 'user' ? join(homedir(), '.claude', 'settings.json') : join(cwd, '.claude', 'settings.json');
}

/** How hooks call Mnueron: absolute node + dist/hook.js, so it works without a global install. */
export function hookBaseCommand(): string {
  const q = (p: string) => (/[\s"]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);
  return `${q(process.execPath)} ${q(HOOK_ENTRY)}`;
}

function readSettings(path: string): ClaudeSettings {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, 'utf8');
  if (!raw.trim()) return {};
  return JSON.parse(raw) as ClaudeSettings; // throws on invalid JSON: we never overwrite a file we can't read
}

export function installClaudeHooks(opts: { scope?: 'user' | 'project'; uninstall?: boolean; dryRun?: boolean } = {}): { path: string; changed: boolean; status: ReturnType<typeof hooksStatus> } {
  const path = claudeSettingsPath(opts.scope ?? 'user');
  const before = readSettings(path);
  const after = opts.uninstall ? removeOurHooks(before) : installOurHooks(before, hookBaseCommand());
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (changed && !opts.dryRun) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) writeFileSync(`${path}.mnueron-backup`, JSON.stringify(before, null, 2));
    writeFileSync(path, JSON.stringify(after, null, 2) + '\n');
  }
  return { path, changed, status: hooksStatus(after) };
}

export function claudeHooksStatus(scope: 'user' | 'project' = 'user') {
  const path = claudeSettingsPath(scope);
  return { path, status: hooksStatus(readSettings(path)), settings: hookSettings(process.env) };
}
