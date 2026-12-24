// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Co-work loop: ask the model, run the tools it asks
 * for, send the results back, until it answers. Stops at the step or cost
 * limit with one closing answer; the server enforces the same limits from its
 * own ledger. No VS Code dependency, so it can be tested on its own.
 */
import { randomUUID } from 'node:crypto';

import type { ToolCall, WorkspaceTools } from './agent-tools.js';

export interface AgentReply {
  text: string;
  model: { provider: string; modelId: string };
  costMicros: number;
  billing: string;
  finishReason?: string;
  notes?: { n: number; kind: string; source: string; date?: string; preview: string }[];
  toolCalls?: ToolCall[];
  reasoning?: { id: string; encrypted: string }[];
  contextBlock?: string;
  conversation_id?: string | null;
}
type Step = (body: Record<string, unknown>) => Promise<{ ok: true; data: AgentReply } | { ok: false; status: number; error: string; detail?: string }>;
export type AgentOutcome =
  | { ok: true; reply: AgentReply; costMicros: number; steps: number; limited: boolean; notes: NonNullable<AgentReply['notes']> }
  | { ok: false; status: number; error: string; costMicros: number };

export const MAX_STEPS = 40;
/** A dropped connection or a server hiccup: worth another try. A refusal (sign-in, plan, limits, switched off) is not. */
const RETRY_AFTER_MS = [1_000, 4_000];
const passing = (r: { status: number; detail?: string }) => [0, 500, 502, 503, 504].includes(r.status) && !/reason=(kill_switch|gateway_disabled|global_ceiling|no_compliant_endpoint|misconfigured)/.test(r.detail ?? '');
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((done) => { const end = () => { clearTimeout(t); signal.removeEventListener('abort', end); done(); }; const t = setTimeout(end, ms); signal.addEventListener('abort', end, { once: true }); });

/** Added to an answer in the history, so a follow-up task doesn't look for the same files again. */
export function workNote(steps: readonly string[], proposed: readonly string[]): string {
  const looked = [...new Set(steps.filter((s) => /^Read /.test(s)))].slice(-30).map((s) => `- ${s.replace(/^Read /, '')}`);
  const bits = [looked.length ? `Files already looked at:\n${looked.join('\n')}` : '', proposed.length ? `Changes proposed then (they may or may not have been saved, so read the file before editing): ${proposed.join(', ')}` : ''].filter(Boolean);
  return bits.length ? `\n\n[${bits.join('\n')}]` : '';
}

export async function investigate(o: {
  question: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  step: Step;
  tools: Pick<WorkspaceTools, 'run'>;
  onActivity: (label: string, costMicros: number) => void;
  signal: AbortSignal;
  budgetMicros: number;
  model?: string;
  /** "cowork" may also propose edits; the default only reads. */
  kind?: 'investigate' | 'cowork' | 'fix';
  /** Waits before trying a failed step again; tests pass zeros. */
  retryAfterMs?: readonly number[];
}): Promise<AgentOutcome> {
  const taskId = randomUUID();
  const messages: Record<string, unknown>[] = [...o.history, { role: 'user', content: o.question }];
  let cost = 0, steps = 0, cutOff = 0, tries = 0, finish = false;
  const waits = o.retryAfterMs ?? RETRY_AFTER_MS;
  let model = o.model, block: string | undefined;
  let notes: NonNullable<AgentReply['notes']> = [];
  for (;;) {
    if (o.signal.aborted) return { ok: false, status: 499, error: 'Stopped.', costMicros: cost };
    const r = await o.step({
      request_id: randomUUID(), task_id: taskId, kind: o.kind ?? 'investigate', task_budget_micros: o.budgetMicros, messages, finish,
      ...(model ? { model } : {}),
      // Memory is searched once; later steps send back what the first one found.
      ...(steps > 0 ? { use_memory: false } : {}), ...(block ? { context_block: block } : {}),
    });
    if (!r.ok) {
      if (!finish && steps > 0 && r.detail?.includes('reason=task_limit')) { finish = true; continue; }
      // Everything read so far is still here, so one hiccup doesn't throw the task away.
      if (passing(r) && tries < waits.length) { o.onActivity('Connection problem, trying again', cost); await pause(waits[tries++], o.signal); continue; }
      return { ok: false, status: r.status, error: r.error, costMicros: cost };
    }
    steps++; tries = 0;
    cost += r.data.costMicros;
    if (steps === 1) { block = r.data.contextBlock; notes = r.data.notes ?? []; }
    // Stay on one model: its reasoning can't be handed to another.
    model = r.data.model.modelId;
    const calls = finish ? [] : r.data.toolCalls ?? [];
    // Cut off in the middle of a large edit: nothing ran. Ask for smaller pieces, twice at most.
    if (!calls.length && !finish && r.data.finishReason === 'length' && !r.data.text.trim() && cutOff++ < 2) {
      messages.push({ role: 'user', content: 'Your last reply was cut off because it was too long, and nothing in it was used. Continue in smaller edits.' });
      if (steps >= MAX_STEPS || cost >= o.budgetMicros) finish = true;
      continue;
    }
    if (!calls.length) {
      if (!r.data.text.trim()) return { ok: false, status: 502, error: 'The model stopped without an answer. Try a narrower question.', costMicros: cost };
      return { ok: true, reply: r.data, costMicros: cost, steps, limited: finish, notes };
    }
    if (r.data.text.trim()) o.onActivity(r.data.text.trim().slice(0, 300), cost);
    messages.push({ role: 'assistant', content: r.data.text, toolCalls: calls, ...(r.data.reasoning ? { reasoning: r.data.reasoning } : {}) });
    for (const c of calls) {
      if (o.signal.aborted) return { ok: false, status: 499, error: 'Stopped.', costMicros: cost };
      const t = await o.tools.run(c, o.signal);
      o.onActivity(t.label, cost);
      messages.push({ role: 'tool', toolCallId: c.id, content: t.content });
    }
    if (steps >= MAX_STEPS || cost >= o.budgetMicros) finish = true;
  }
}
