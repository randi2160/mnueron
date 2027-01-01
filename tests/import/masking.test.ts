import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { importClaudeExport } from '../../src/import/claude.js';
import { planDocImport } from '../../src/import/file.js';
import { importOpenAIExport } from '../../src/import/openai.js';
import { LocalProvider } from '../../src/store/local.js';
import { RemoteProvider } from '../../src/store/remote.js';

const PW = 'Corr3ct!Horse'; // made up
const LINE = `Host=db.example.com;Username=app;Password=${PW};Port=5432`;

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'mnueron-mask-')); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

const file = async (name: string, data: unknown) => {
  const path = join(dir, name);
  await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data));
  return path;
};
const claude = (text: string, name = 'chat') => [{ uuid: 'c1', name, chat_messages: [{ sender: 'human', text }] }];

/** Everything the hosted store sends out. */
function hosted() {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
    sent.push(String(init?.body ?? ''));
    return Response.json({ id: 'x' });
  });
  return { sent, store: new RemoteProvider('https://mnueron.example', 't') };
}

describe('imported chats never keep a password', () => {
  it('hosted: masked before it leaves the computer, also in the title', async () => {
    const items = await importClaudeExport(await file('a.json', claude(`my settings: ${LINE}`, `fix DB_PASSWORD=${PW}`)), 'n');
    const { sent, store } = hosted();
    await store.bulkSave(items);
    expect(sent.join()).toContain('[REDACTED:password]');
    expect(sent.join()).not.toContain(PW);
    sent.length = 0;
    await store.save({ content: LINE, namespace: 'n' } as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain(PW);
  });

  it('hosted: a password on the edge between two chunks is masked too', async () => {
    for (let pad = 0; pad < 40; pad += 4) {
      const { sent, store } = hosted();
      (store as unknown as { saveOneThrottled: (i: unknown) => Promise<unknown> }).saveOneThrottled = async (i) => { sent.push(JSON.stringify(i)); return {}; };
      const text = Array.from({ length: 400 }, (_, i) => `${'x'.repeat(pad)} line ${i} ${LINE}`).join(' ');
      await store.bulkSave([{ content: text, namespace: 'n' } as never]);
      expect(sent.length).toBeGreaterThan(1);
      expect(sent.join().includes('Corr3')).toBe(false);
    }
  });

  it('a long chat that is cut off keeps no half password', async () => {
    for (const cut of [7990, 7980, 7970, 7960]) {
      const text = 'a'.repeat(cut - 60) + ' ' + LINE + ' ' + 'b '.repeat(4000);
      const [a] = await importClaudeExport(await file('b.json', claude(text)), 'n');
      const [b] = await importOpenAIExport(await file('c.json', [{ id: 'o', title: 't', current_node: 'm', mapping: { m: { message: { author: { role: 'user' }, content: { content_type: 'text', parts: [text] } } } } }]), 'n');
      for (const m of [a, b]) { expect(m.content).toContain('[truncated'); expect(m.content).not.toContain('Corr'); }
    }
  });

  it('a document is masked before it is cut into chunks', async () => {
    const plan = await planDocImport(await file('n.md', `# Title\n${(`some words ${LINE}\n`).repeat(80)}`), { chunkSize: 200, overlap: 20 });
    expect(plan.chunkCount).toBeGreaterThan(5);
    expect(JSON.stringify(plan.items)).not.toContain('Corr3');
  });

  it('local: masked in the database', async () => {
    const store = new LocalProvider(join(dir, 'm.db'));
    try {
      await store.bulkSave(await importClaudeExport(await file('d.json', claude(`my settings: ${LINE}`)), 'n'));
      const all = JSON.stringify(await store.list({ namespace: 'n', limit: 10 } as never));
      expect(all).toContain('[REDACTED:password]');
      expect(all).not.toContain(PW);
    } finally { await (store as { close?: () => unknown }).close?.(); }
  });
});
