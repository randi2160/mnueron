import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// A made-up embedding, because the real model is a download: every text is
// equally close, so only the filters decide what meaning-search may return.
vi.mock('../../src/store/embeddings.js', async (original) => {
  const real = await original<typeof import('../../src/store/embeddings.js')>();
  const same = () => new Float32Array(real.EMBEDDING_DIM).fill(0.1);
  return { ...real, preload: () => {}, embed: async () => same(), embedBatch: async (t: string[]) => t.map(same) };
});
import { LocalProvider } from '../../src/store/local.js';

const dir = mkdtempSync(join(tmpdir(), 'mnueron-filter-'));
let p: LocalProvider;
beforeAll(async () => {
  p = new LocalProvider(join(dir, 'test.db'), 'default');
  await p.save({ content: 'The made-up cat likes tuna', metadata: { end_user_id: 'u_1', plan: { name: 'pro', seats: 2 }, 'a.b': 1, tags: ['x', 'y'] } });
  await p.save({ content: 'The made-up cat likes salmon', metadata: { end_user_id: 'u_2', plan: { name: 'free' } } });
  await p.save({ content: 'The made-up cat sleeps' });
});
afterAll(async () => { await p.close(); rmSync(dir, { recursive: true, force: true }); });

describe('metadata_filter in the local store', () => {
  const found = async (metadata_filter: Record<string, unknown>) => [
    (await p.list({ metadata_filter })).map((m) => m.content),
    (await p.search({ query: 'cat', metadata_filter })).map((m) => m.content),
  ];
  it('matches like Postgres: text, nested, lists, and keys with a dot', async () => {
    for (const f of [{ end_user_id: 'u_1' }, { plan: { name: 'pro' } }, { tags: ['y'] }, { 'a.b': 1 }, { end_user_id: 'u_1', plan: { seats: 2 } }]) {
      expect(await found(f), JSON.stringify(f)).toEqual([['The made-up cat likes tuna'], ['The made-up cat likes tuna']]);
    }
    expect(await found({ end_user_id: 'u_3' })).toEqual([[], []]);
    expect(await found({ plan: { name: 'pro' }, end_user_id: 'u_2' })).toEqual([[], []]);
  });

  it('also holds for search by meaning, and dates do too', async () => {
    const q = { query: 'feline breakfast' }; // no word in common: only meaning-search can find it
    expect(await p.search(q)).toHaveLength(3);
    expect((await p.search({ ...q, metadata_filter: { end_user_id: 'u_2' } })).map((m) => m.content)).toEqual(['The made-up cat likes salmon']);
    expect(await p.search({ ...q, created_after: Date.now() + 60_000 })).toEqual([]);
  });
});
