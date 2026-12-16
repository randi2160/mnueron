// Run: node --test tests/extension/save.mjs   (node test runner, not vitest)
// Loads the real background.js and claude.js with a fake browser + server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const EXT = process.env.EXT_DIR ?? new URL('../../extension', import.meta.url).pathname;
const CHAT = '11111111-2222-3333-4444-555555555555';
const TAB = { id: 7, url: `https://claude.ai/chat/${CHAT}` };
let n = 0;

/** claude.ai content script on a page whose markup we don't recognise. */
function contentScript(conversation) {
  let handler;
  const ctx = {
    console: { log() {}, warn() {}, debug() {} },
    location: { href: TAB.url, pathname: `/chat/${CHAT}` },
    document: { title: 'Test - Claude', querySelector: () => null, querySelectorAll: () => [] },
    chrome: { runtime: { onMessage: { addListener: (f) => (handler = f) } } },
    fetch: async (p) => {
      const json = (v) => ({ ok: true, json: async () => v });
      if (p === '/api/organizations') return json([{ uuid: 'org-a' }, { uuid: 'org-b' }]);
      // The chat lives in the second organization.
      if (conversation && p.includes('/org-b/')) return json(conversation);
      return { ok: false, status: 404, statusText: 'Not Found' };
    },
  };
  vm.runInNewContext(readFileSync(`${EXT}/scrapers/claude.js`, 'utf8'), ctx);
  return (msg) => new Promise((r) => handler(msg, {}, r));
}

async function browser({ settings, conversation, server }) {
  let onMessage;
  const local = {};
  const page = contentScript(conversation);
  globalThis.chrome = {
    storage: {
      sync: { get: async () => settings, set: async () => {} },
      local: { get: async (k) => ({ [k]: local[k] }), set: async (v) => Object.assign(local, v) },
    },
    tabs: { query: async () => [], sendMessage: async (_id, m) => page(m) }, // worker has no "current window"
    runtime: { onMessage: { addListener: (f) => (onMessage = f) }, onInstalled: { addListener() {} } },
  };
  const calls = [];
  globalThis.fetch = async (url, o = {}) => {
    const u = new URL(url);
    const headers = { ...o.headers };
    if (u.hostname === 'mnueron.com') delete headers.Authorization; // redirect to www drops it
    const c = { url, path: u.pathname, auth: headers.Authorization, body: o.body && JSON.parse(o.body) };
    calls.push(c);
    const r = server(c);
    if (r instanceof Error) throw r;
    return { ok: r.status < 300, status: r.status, statusText: '', json: async () => r.body };
  };
  await import(`${pathToFileURL(`${EXT}/background.js`)}?v=${n++}`);
  const send = (msg, sender = {}) => new Promise((r) => onMessage(msg, sender, r));
  return { calls, send, save: () => send({ type: 'mnueron:capture' }, { tab: TAB }) };
}

const HOSTED = { prefer_hosted: true, hosted_token: 'mnu_good', hosted_url: 'https://mnueron.com' };
const conv = (texts) => ({
  name: 'My chat',
  chat_messages: texts.map((text, i) => ({
    sender: i % 2 ? 'assistant' : 'human',
    content: [{ type: 'text', text }],
  })),
});
const cloud = (c) => {
  if (c.path === '/api/health') return { status: 200, body: { ok: true } };
  if (c.auth !== 'Bearer mnu_good') return { status: 401, body: { error: 'not signed in' } };
  if (c.path === '/api/namespaces') return { status: 200, body: [] };
  if (c.body.content.length > 262144) return { status: 413, body: { error: 'memory_too_large' } };
  return { status: 201, body: { id: 'm1' } };
};

test('saves the open chat even when the page markup changed', async () => {
  const b = await browser({ settings: HOSTED, conversation: conv(['Hi there', 'Hello!']), server: cloud });
  const r = await b.save();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result.message_count, 2);
  assert.match(b.calls.at(-1).body.content, /\*\*User:\*\* Hi there[\s\S]*\*\*Assistant:\*\* Hello!/);
  assert.equal(b.calls.at(-1).body.namespace, 'web-claude');
});

test('a very long chat is saved in parts, with nothing lost', async () => {
  const texts = Array.from({ length: 60 }, (_, i) => `msg${i} ` + 'x'.repeat(10_000));
  const b = await browser({ settings: HOSTED, conversation: conv(texts), server: cloud });
  const r = await b.save();
  assert.equal(r.ok, true, r.error);
  const saved = b.calls.filter((c) => c.path === '/api/memories');
  assert.ok(saved.length > 1);
  const all = saved.map((c) => c.body.content).join('');
  for (let i = 0; i < 60; i++) assert.ok(all.includes(`msg${i} `), `msg${i} missing`);
  assert.equal((all.match(/x/g) ?? []).length, 600_000);
});

test('"connected" means the token works, not just that the site is up', async () => {
  const good = await browser({ settings: HOSTED, server: cloud });
  assert.equal((await good.send({ type: 'mnueron:ping' })).status.ok, true);
  const bad = await browser({ settings: { ...HOSTED, hosted_token: 'mnu_old' }, server: cloud });
  const s = (await bad.send({ type: 'mnueron:ping' })).status;
  assert.equal(s.ok, false);
  assert.match(s.error, /token/);
});

test('failures say what to do', async () => {
  const chat = conv(['Hi there', 'Hello!']);
  const full = await browser({
    settings: HOSTED, conversation: chat,
    server: () => ({ status: 402, body: { error: 'memory_quota_exceeded', message: "You've used your 500 free memories." } }),
  });
  assert.match((await full.save()).error, /500 free memories/);
  const offline = await browser({ settings: {}, conversation: chat, server: () => new TypeError('Failed to fetch') });
  assert.match((await offline.save()).error, /Prefer hosted/);
});
