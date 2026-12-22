#!/usr/bin/env node
/**
 * dedup-local.mjs — one-shot, NO-LLM cleanup of the local mnueron store.
 *
 * Why this exists
 * ---------------
 * Before the content-hash idempotency fix, re-importing/syncing a Cowork (or
 * any) transcript re-chunked it and inserted every chunk again under a fresh
 * id — so long-lived sessions accumulated byte-identical duplicate rows every
 * time their chunk_count metadata changed. This script removes those existing
 * duplicates and backfills the new `content_hash` column so the partial
 * UNIQUE index can keep them out for good.
 *
 * It is deterministic and uses ZERO language-model calls: duplicates are found
 * purely by hashing (namespace, source_ref, chunk_index, content) — exactly
 * the key the live write path now dedups on (see src/store/local.ts dedupHash).
 *
 * Safety
 * ------
 *   • DRY-RUN BY DEFAULT. Prints what it would delete and changes nothing.
 *     Pass --apply to actually delete + backfill.
 *   • Only rows that share an IDENTICAL hash are touched, and within each
 *     duplicate group the EARLIEST row (oldest created_at, id tiebreak) is
 *     always kept. Rows without a source_ref are never deduped.
 *   • A timestamped backup of the DB file is written before any --apply run.
 *
 * Usage
 * -----
 *   node scripts/dedup-local.mjs                 # dry run, default DB
 *   node scripts/dedup-local.mjs --apply         # actually clean + backfill
 *   node scripts/dedup-local.mjs --db /path/to/memories.db --apply
 *   MNUERON_DB_PATH=/path/to.db node scripts/dedup-local.mjs
 */

import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { copyFileSync, existsSync } from 'node:fs';

// ── args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dbFlagIdx = args.indexOf('--db');
const dbPath =
  (dbFlagIdx >= 0 ? args[dbFlagIdx + 1] : undefined) ??
  process.env.MNUERON_DB_PATH ??
  join(homedir(), '.mnueron', 'memories.db');

const DEDUP_SEP = '\x1e'; // ASCII record separator — must match src/store/local.ts

/**
 * MUST stay byte-for-byte in sync with dedupHash() in src/store/local.ts so
 * the script's notion of "duplicate" matches the live write path's. Returns
 * null when there's no source_ref (manual saves are never deduped).
 */
function dedupHash({ namespace, source_ref, content, chunkIndex }) {
  if (!source_ref) return null;
  const ns = namespace ?? 'default';
  const ci = Number.isInteger(chunkIndex) ? String(chunkIndex) : '';
  return createHash('sha256')
    .update([ns, source_ref, ci, content].join(DEDUP_SEP))
    .digest('hex');
}

function chunkIndexOf(metaJson) {
  if (!metaJson) return undefined;
  try {
    const m = JSON.parse(metaJson);
    return typeof m?.chunk_index === 'number' ? m.chunk_index : undefined;
  } catch {
    return undefined;
  }
}

// ── open ─────────────────────────────────────────────────────────────────────
if (!existsSync(dbPath)) {
  console.error(`✗ No database found at ${dbPath}`);
  console.error('  Pass --db <path> or set MNUERON_DB_PATH.');
  process.exit(1);
}

console.log(`mnueron local dedup ${apply ? '(APPLY)' : '(dry run)'} — ${dbPath}\n`);

if (apply) {
  const backup = `${dbPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(dbPath, backup);
  console.log(`• Backup written: ${backup}\n`);
}

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

// Ensure the column exists so a backfill has somewhere to write, even if this
// script runs before the app code that adds it. (Partial unique index is
// created at the very end, after the table is clean.)
const cols = db.prepare(`PRAGMA table_info(memories)`).all();
if (!cols.some((c) => c.name === 'content_hash')) {
  if (apply) db.exec(`ALTER TABLE memories ADD COLUMN content_hash TEXT`);
  console.log('• content_hash column missing — ' + (apply ? 'added.' : 'would add.'));
}
const hasVec = db
  .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories_vec'`)
  .get();

// ── scan ───────────────────────────────────────────────────────────────────
const rows = db
  .prepare(
    `SELECT id, namespace, content, source_ref, meta_json, created_at
       FROM memories
      WHERE source_ref IS NOT NULL`,
  )
  .all();

/** hash -> rows[] (only groups with >1 member are duplicates) */
const groups = new Map();
for (const r of rows) {
  const h = dedupHash({
    namespace: r.namespace,
    source_ref: r.source_ref,
    content: r.content,
    chunkIndex: chunkIndexOf(r.meta_json),
  });
  if (!h) continue;
  const g = groups.get(h);
  if (g) g.push(r);
  else groups.set(h, [r]);
}

const toDelete = []; // ids
let dupGroups = 0;
const perNamespace = new Map();
for (const [h, g] of groups) {
  if (g.length < 2) continue;
  dupGroups++;
  // Keep the earliest (oldest created_at; id as a stable tiebreak).
  g.sort((a, b) => a.created_at - b.created_at || String(a.id).localeCompare(String(b.id)));
  for (let i = 1; i < g.length; i++) {
    toDelete.push(g[i].id);
    perNamespace.set(g[i].namespace, (perNamespace.get(g[i].namespace) ?? 0) + 1);
  }
}

console.log(`Scanned ${rows.length} source_ref'd rows.`);
console.log(`Duplicate groups: ${dupGroups}`);
console.log(`Rows to delete:   ${toDelete.length}`);
if (perNamespace.size > 0) {
  console.log('  by namespace:');
  for (const [ns, n] of [...perNamespace.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${ns.padEnd(24)} ${n}`);
  }
}

// ── apply ────────────────────────────────────────────────────────────────────
if (!apply) {
  console.log('\nDry run only — nothing changed. Re-run with --apply to execute.');
  db.close();
  process.exit(0);
}

const delMem = db.prepare(`DELETE FROM memories WHERE id = ?`);
const delFts = db.prepare(`DELETE FROM memories_fts WHERE content_id = ?`);
const delVec = hasVec ? db.prepare(`DELETE FROM memories_vec WHERE memory_id = ?`) : null;

const runDelete = db.transaction((ids) => {
  for (const id of ids) {
    delFts.run(id);
    if (delVec) delVec.run(id);
    delMem.run(id);
  }
});
runDelete(toDelete);
console.log(`\n✓ Deleted ${toDelete.length} duplicate rows.`);

// Backfill content_hash on every surviving source_ref'd row so the unique
// index protects them. Done after deletion so no two survivors collide.
const survivors = db
  .prepare(
    `SELECT id, namespace, content, source_ref, meta_json
       FROM memories
      WHERE source_ref IS NOT NULL
        AND (content_hash IS NULL OR content_hash = '')`,
  )
  .all();
const setHash = db.prepare(`UPDATE memories SET content_hash = ? WHERE id = ?`);
let backfilled = 0;
const runBackfill = db.transaction((items) => {
  for (const r of items) {
    const h = dedupHash({
      namespace: r.namespace,
      source_ref: r.source_ref,
      content: r.content,
      chunkIndex: chunkIndexOf(r.meta_json),
    });
    if (h) {
      setHash.run(h, r.id);
      backfilled++;
    }
  }
});
runBackfill(survivors);
console.log(`✓ Backfilled content_hash on ${backfilled} rows.`);

// Create the partial unique index now that the table is clean.
db.exec(
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_content_hash
     ON memories(content_hash) WHERE content_hash IS NOT NULL`,
);
console.log('✓ Ensured partial UNIQUE index on content_hash.');

db.exec('VACUUM');
db.close();
console.log('\nDone. Future imports of the same content are now no-ops.');
