/**
 * Repeat-context savings — the honest version of "tokens saved".
 *
 * The original recall_events baseline assumes that without mnueron the
 * user would paste their ENTIRE namespace into every prompt. Nobody does
 * that, so it overstates savings. This module measures two things a
 * buyer can check instead:
 *
 *   1. Carried-over context (time). A recalled memory that was saved in
 *      an EARLIER session is context the user would otherwise have had to
 *      find and re-paste. Each source counts once per session; memories
 *      created in this same session count as nothing (nothing repeated).
 *
 *   2. Precision (tokens). Without mnueron, the realistic alternative to
 *      a recalled chunk is pasting the whole source it came from (all
 *      memories sharing its namespace + source_ref, e.g. a full document).
 *      Savings = source tokens (once per session) minus everything
 *      actually returned from that source across the session's recalls.
 *      Memories with no source_ref have source = itself, so they save
 *      time but no tokens, and repeated recalls of them cost tokens.
 *
 * Note: recalled text reaches the model either way (pasted or recalled),
 * so returning a memory is NOT a token saving by itself. Only the gap
 * between "whole source" and "relevant parts" is.
 *
 * Same design rules as recall-event.ts: fail-open, and no raw query or
 * memory text is stored, only ids, keys and token counts.
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { approximateTokens } from './recall-event.js';
import { tokensToDollars } from './pricing.js';

/** Default seconds a user spends finding + re-pasting one piece of context. */
export const DEFAULT_SECONDS_PER_REPEAT = 20;

export function secondsPerRepeat(): number {
  const v = Number(process.env.MNUERON_SECONDS_PER_REPEAT);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_SECONDS_PER_REPEAT;
}

export const REPEAT_EVENTS_DDL = `
  CREATE TABLE IF NOT EXISTS repeat_events (
    id               TEXT PRIMARY KEY,
    created_at       INTEGER NOT NULL,
    session_id       TEXT NOT NULL,
    namespace        TEXT,
    memory_id        TEXT,
    source_key       TEXT NOT NULL,
    first_in_session INTEGER NOT NULL,
    tokens_returned  INTEGER NOT NULL,
    tokens_baseline  INTEGER NOT NULL,
    model_id         TEXT,
    client           TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_repeat_events_created_at
    ON repeat_events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_repeat_events_session
    ON repeat_events(session_id);
`;

/** The parts of a recalled memory this module needs. All optional: fail-open. */
export interface RepeatMemory {
  id?: string | null;
  namespace?: string | null;
  content?: string | null;
  source_ref?: string | null;
  created_at?: number | null;
}

export interface RepeatEventRow {
  id: string;
  created_at: number;
  session_id: string;
  namespace: string | null;
  memory_id: string | null;
  source_key: string;
  first_in_session: 0 | 1;
  tokens_returned: number;
  tokens_baseline: number;
  model_id: string | null;
  client: string | null;
}

export interface SessionState {
  session_id: string;
  started_at: number;
  /** Source keys already counted in this session. */
  counted: Set<string>;
}

export function newSession(now: number = Date.now()): SessionState {
  return { session_id: randomUUID(), started_at: now, counted: new Set() };
}

export function sourceKeyFor(m: RepeatMemory): string | null {
  if (m.source_ref) return `${m.namespace ?? ''}|${m.source_ref}`;
  if (m.id) return `id:${m.id}`;
  return null;
}

/**
 * Pure: turn one recall's results into repeat_events rows and update the
 * session's counted set. `sourceTokens` returns the token size of a whole
 * source (namespace + source_ref), or null if unknown.
 */
export function buildRepeatEvents(
  session: SessionState,
  returned: RepeatMemory[],
  sourceTokens: (namespace: string | null, sourceRef: string) => number | null,
  opts: { model_id?: string | null; client?: string | null; now?: number } = {},
): RepeatEventRow[] {
  const now = opts.now ?? Date.now();
  const rows: RepeatEventRow[] = [];
  for (const m of returned) {
    // Saved during this session (or unknown age): nothing was repeated.
    if (typeof m.created_at !== 'number' || m.created_at >= session.started_at) continue;
    const key = sourceKeyFor(m);
    if (!key) continue;

    const tokens_returned = approximateTokens(m.content ?? '');
    const first = !session.counted.has(key);
    let tokens_baseline = 0;
    if (first) {
      session.counted.add(key);
      const whole = m.source_ref ? sourceTokens(m.namespace ?? null, m.source_ref) : null;
      tokens_baseline = Math.max(tokens_returned, whole ?? 0);
    }
    rows.push({
      id: randomUUID(),
      created_at: now,
      session_id: session.session_id,
      namespace: m.namespace ?? null,
      memory_id: m.id ?? null,
      source_key: key,
      first_in_session: first ? 1 : 0,
      tokens_returned,
      tokens_baseline,
      model_id: opts.model_id ?? null,
      client: opts.client ?? null,
    });
  }
  return rows;
}

/** DB-backed tracker. One per MCP server process = one session. */
export class RepeatTracker {
  private session = newSession();
  private insertStmt: Database.Statement | null = null;
  private sourceStmt: Database.Statement | null = null;

  constructor(db: Database.Database) {
    db.exec(REPEAT_EVENTS_DDL);
    this.insertStmt = db.prepare(
      `INSERT INTO repeat_events
         (id, created_at, session_id, namespace, memory_id, source_key,
          first_in_session, tokens_returned, tokens_baseline, model_id, client)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    try {
      // memories table only exists locally in local mode; hosted mode falls
      // back to "source = the memory itself".
      this.sourceStmt = db.prepare(
        `SELECT COALESCE(SUM(LENGTH(content)), 0) AS chars
           FROM memories WHERE namespace = ? AND source_ref = ?`,
      );
    } catch {
      this.sourceStmt = null;
    }
  }

  track(
    returned: RepeatMemory[],
    opts: { model_id?: string | null; client?: string | null } = {},
  ): RepeatEventRow[] {
    const rows = buildRepeatEvents(
      this.session,
      returned,
      (ns, ref) => {
        if (!this.sourceStmt) return null;
        try {
          const r = this.sourceStmt.get(ns ?? 'default', ref) as { chars?: number } | undefined;
          return r?.chars ? Math.ceil(r.chars / 4) : null;
        } catch {
          return null;
        }
      },
      opts,
    );
    for (const r of rows) {
      this.insertStmt?.run(
        r.id, r.created_at, r.session_id, r.namespace, r.memory_id, r.source_key,
        r.first_in_session, r.tokens_returned, r.tokens_baseline, r.model_id, r.client,
      );
    }
    return rows;
  }
}

export interface RepeatSavingsSummary {
  /** Pieces of earlier-session context delivered without re-pasting. */
  context_carried_over: number;
  sessions: number;
  tokens_whole_sources: number;
  tokens_returned: number;
  /** max(0, whole sources - returned). Precision savings only. */
  tokens_saved: number;
  dollars_saved: number;
  seconds_per_repeat: number;
  minutes_saved_estimate: number;
  method: string;
}

export function summarizeRepeatRows(
  rows: Array<Pick<RepeatEventRow, 'session_id' | 'first_in_session' | 'tokens_returned' | 'tokens_baseline' | 'model_id'>>,
  defaultModelId: string,
  perRepeatSeconds: number = secondsPerRepeat(),
): RepeatSavingsSummary {
  let carried = 0, whole = 0, returnedTok = 0;
  const sessions = new Set<string>();
  // Net tokens per model so dollars use the right price.
  const netByModel = new Map<string, number>();
  for (const r of rows) {
    sessions.add(r.session_id);
    if (r.first_in_session) carried++;
    whole += r.tokens_baseline;
    returnedTok += r.tokens_returned;
    const model = r.model_id ?? defaultModelId;
    netByModel.set(model, (netByModel.get(model) ?? 0) + r.tokens_baseline - r.tokens_returned);
  }
  let dollars = 0;
  for (const [model, net] of netByModel) dollars += tokensToDollars(Math.max(0, net), model);
  return {
    context_carried_over: carried,
    sessions: sessions.size,
    tokens_whole_sources: whole,
    tokens_returned: returnedTok,
    tokens_saved: Math.max(0, whole - returnedTok),
    dollars_saved: Math.round(dollars * 100) / 100,
    seconds_per_repeat: perRepeatSeconds,
    minutes_saved_estimate: Math.round((carried * perRepeatSeconds) / 60),
    method:
      'Estimate. Counts each earlier-session source once per session. Tokens saved = ' +
      'whole source size minus what mnueron actually returned. Time = carried-over ' +
      `context x ${perRepeatSeconds}s (MNUERON_SECONDS_PER_REPEAT).`,
  };
}

export function getRepeatSavingsSummary(
  db: Database.Database,
  sinceMs: number,
  defaultModelId: string,
): RepeatSavingsSummary {
  let rows: Parameters<typeof summarizeRepeatRows>[0] = [];
  try {
    rows = db.prepare(
      `SELECT session_id, first_in_session, tokens_returned, tokens_baseline, model_id
         FROM repeat_events WHERE created_at >= ?`,
    ).all(sinceMs) as typeof rows;
  } catch {
    rows = [];
  }
  return summarizeRepeatRows(rows, defaultModelId);
}
