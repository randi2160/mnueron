#!/usr/bin/env node
/**
 * One-off: list when each already-imported Cowork chunk was said, so stored
 * memories can get metadata.said_at (new imports get it automatically).
 *
 *   npm run build
 *   node scripts/cowork-chunk-times.mjs <output.csv>
 *
 * Reads the Cowork session files on this machine and re-creates their chunks
 * exactly as the importer does. Writes one CSV row per chunk:
 *   source_ref, chunk_index, md5 of the chunk text, said_at
 * No message text is written. A stored chunk is only updated when all three
 * of source_ref, chunk_index and the text fingerprint match.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { probeClaudeCowork, importFromCoworkSession } from '../dist/import/claude_cowork.js';
import { chunkContent, chunkTimeMetadata } from '../dist/store/chunking.js';

const out = process.argv[2];
if (!out) {
  console.error('usage: node scripts/cowork-chunk-times.mjs <output.csv>');
  process.exit(1);
}

const probe = probeClaudeCowork();
if (!probe.found) {
  console.error('No Cowork sessions found on this machine.');
  process.exit(1);
}

const rows = ['source_ref,chunk_index,content_md5,said_at'];
let sessions = 0, withTimes = 0, chunks = 0, timed = 0;
for (const s of probe.sessions) {
  let items;
  try {
    items = importFromCoworkSession(s.filePath, 'x', { sessionId: s.sessionId, title: s.title, cwd: s.cwd });
  } catch { continue; }
  if (!items.length) continue;
  sessions++;
  const it = items[0];
  if (!it.metadata?.turn_times) continue;
  withTimes++;
  const parts = chunkContent(it.content);
  // A session that fits in one memory is stored unchunked (chunk_index empty).
  const list = parts.length > 1 ? parts : [{ ...parts[0], content: it.content, index: null }];
  for (const c of list) {
    chunks++;
    const said = chunkTimeMetadata(it.metadata, c).said_at;
    if (!said) continue;
    timed++;
    const md5 = createHash('md5').update(c.content, 'utf8').digest('hex');
    rows.push([it.source_ref, c.index ?? '', md5, said].join(','));
  }
}
writeFileSync(out, rows.join('\n') + '\n');
console.log(`sessions ${sessions} · with message times ${withTimes} · chunks ${chunks} · chunks with a time ${timed}`);
console.log(`wrote ${out}`);
