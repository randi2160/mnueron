/**
 * Message times on imported Cowork chunks: each chunk gets metadata.said_at
 * (the time of the turn it starts in), so recall can show real dates for
 * "yesterday" etc. Chunk text and numbering must not change, or re-imports
 * would stop matching the chunks already stored.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkContent, chunkTimeMetadata, countRoleHeaders } from '../../src/store/chunking.js';
import { importFromCoworkSession } from '../../src/import/claude_cowork.js';
import { saidAtOf } from '../../src/tools.js';

function session(turns: Array<[string, string, string]>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cowork-'));
  const file = join(dir, 's.jsonl');
  writeFileSync(file, turns.map(([role, text, ts]) => JSON.stringify(
    role === 'user'
      ? { type: 'user', timestamp: ts, message: { content: text } }
      : { type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text }] } },
  )).join('\n'));
  return file;
}

const long = (w: string) => `${w} `.repeat(1800); // ~13k chars: forces several sub-chunks

describe('Cowork import: time per chunk', () => {
  const file = session([
    ['user', 'Can you fix the build? I broke it yesterday.', '2026-05-25T10:00:00Z'],
    ['assistant', 'Fixed. ' + long('detail'), '2026-05-25T10:05:00Z'],
    ['user', 'ok', '2026-05-27T09:00:00Z'],
    ['assistant', 'We shipped it last Friday, all good. The build is green again and the deploy went out without any errors.', '2026-05-27T09:01:00Z'],
  ]);
  const [item] = importFromCoworkSession(file, 'ns', { sessionId: 'abc', title: 'Build', cwd: '/x' });

  it('lists one time per turn, lined up with the speaker headers', () => {
    expect(countRoleHeaders(item.content)).toBe(4);
    expect(item.metadata!.turn_times).toEqual([
      '2026-05-25T10:00:00Z', '2026-05-25T10:05:00Z', '2026-05-27T09:00:00Z', '2026-05-27T09:01:00Z',
    ]);
  });

  it('gives each chunk the time of the turn it starts in, and never stores the list', () => {
    const chunks = chunkContent(item.content);
    const metas = chunks.map(c => chunkTimeMetadata(item.metadata, c));
    for (const m of metas) expect(m).not.toHaveProperty('turn_times');
    const byText = (s: string) => metas[chunks.findIndex(c => c.content.includes(s))].said_at;
    expect(byText('I broke it yesterday')).toBe('2026-05-25T10:00:00Z');
    expect(byText('last Friday')).toBe('2026-05-27T09:01:00Z');
    // every sub-chunk of the long reply keeps that reply's time
    const reply = chunks.filter(c => c.content.includes('detail detail') && c.turnEnd == null);
    expect(reply.length).toBeGreaterThan(1);
    for (const c of reply) expect(chunkTimeMetadata(item.metadata, c).said_at).toBe('2026-05-25T10:05:00Z');
  });

  it('keeps chunk text, numbering and roles independent of the times', () => {
    // Times live only in metadata, so re-imports still match stored chunks.
    const withTimes = chunkContent(item.content);
    const again = chunkContent(item.content);
    expect(withTimes.map(c => [c.index, c.role, c.content])).toEqual(again.map(c => [c.index, c.role, c.content]));
    expect(withTimes.every(c => !c.content.includes('2026-05-27T'))).toBe(true);
  });

  it('gives no time to a chunk that merged in a short turn from another day', () => {
    // "ok" (27 May) is too short to stand alone and is merged into the end of
    // the 25 May reply: that chunk must not claim either date.
    const chunks = chunkContent(item.content);
    const merged = chunks.find(c => /\nok$/.test(c.content) || c.content.includes('\n**User:** ok'));
    expect(merged).toBeDefined();
    expect(chunkTimeMetadata(item.metadata, merged)).not.toHaveProperty('said_at');
  });

  it('adds no times when a message quotes a speaker header itself', () => {
    const f = session([
      ['user', 'Here is a transcript: **User:** hi **Claude:** hello', '2026-05-25T10:00:00Z'],
      ['assistant', 'Thanks.', '2026-05-25T10:01:00Z'],
    ]);
    const [it2] = importFromCoworkSession(f, 'ns', { sessionId: 'q', cwd: '/x' });
    expect(it2.metadata).not.toHaveProperty('turn_times');
    expect(chunkTimeMetadata(it2.metadata)).not.toHaveProperty('said_at');
  });
});

describe('saidAtOf for imported chats', () => {
  it('uses the session time when it started and ended on the same day', () => {
    expect(saidAtOf({ source: 'claude-cowork', created_at: 0,
      metadata: { first_timestamp: '2026-05-25T10:00:00Z', last_timestamp: '2026-05-25T18:00:00Z' } }))
      .toBe(Date.parse('2026-05-25T10:00:00Z'));
  });
  it('does not guess for a session that ran over several days', () => {
    expect(saidAtOf({ source: 'claude-cowork', created_at: 5,
      metadata: { first_timestamp: '2026-05-25T10:00:00Z', last_timestamp: '2026-05-27T09:00:00Z' } }))
      .toBeUndefined();
  });
  it("prefers the chunk's own time", () => {
    expect(saidAtOf({ source: 'claude-cowork', created_at: 0,
      metadata: { said_at: '2026-05-27T09:01:00Z', first_timestamp: '2026-05-25T10:00:00Z', last_timestamp: '2026-05-27T09:01:00Z' } }))
      .toBe(Date.parse('2026-05-27T09:01:00Z'));
  });
});
