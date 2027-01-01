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
function contentScript(conversation, site = 'claude', tab = TAB) {
  let handler;
  const ctx = {
    console: { log() {}, warn() {}, debug() {} },
    location: { href: tab.url, pathname: new URL(tab.url).pathname },
    document: { title: 'Test - Claude', querySelector: () => null, querySelectorAll: () => [] },
    chrome: { runtime: { onMessage: { addListener: (f) => (handler = f) } } },
    fetch: async (p, o) => {
      if (site === 'chatgpt') return chatgptApi(p, o, conversation());
      const json = (v) => ({ ok: true, json: async () => v });
      if (p === '/api/organizations') return json([{ uuid: 'org-a' }, { uuid: 'org-b' }]);
      // The chat lives in the second organization.
      if (conversation && p.includes('/org-b/')) return json(conversation);
      return { ok: false, status: 404, statusText: 'Not Found' };
    },
  };
  vm.runInNewContext(readFileSync(`${EXT}/scrapers/${site}.js`, 'utf8'), ctx);
  return (msg) => new Promise((r) => handler(msg, {}, r));
}

const GPT = { id: 9, url: `https://chatgpt.com/c/${CHAT}` };

/** ChatGPT's own endpoints: a session token, then the chat as a tree. */
function chatgptApi(p, o, texts) {
  const json = (v) => ({ ok: true, json: async () => v });
  if (p === '/api/auth/session') return json({ accessToken: 'page-token' });
  if (p !== `/backend-api/conversation/${CHAT}` || o?.headers?.Authorization !== 'Bearer page-token' || !texts) {
    return { ok: false, status: 404 };
  }
  const mapping = {
    root: { parent: null, message: null },
    sys: { parent: 'root', message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['hidden rules'] } } },
    other: { parent: 'sys', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['abandoned edit'] } } },
  };
  let last = 'sys';
  texts.forEach((t, i) => {
    mapping[`n${i}`] = { parent: last, message: { author: { role: i % 2 ? 'assistant' : 'user' }, recipient: 'all', content: { content_type: 'text', parts: [t] } } };
    last = `n${i}`;
  });
  return json({ title: 'Verification', mapping, current_node: last });
}

async function browser({ settings: given, conversation, server, site, tab = TAB }) {
  let onMessage;
  const settings = { ...given };
  const local = {};
  const page = contentScript(conversation, site, tab);
  globalThis.chrome = {
    storage: {
      sync: {
        get: async () => ({ ...settings }),
        set: async (v) => { Object.assign(settings, v); },
        remove: async (keys) => { for (const k of keys) delete settings[k]; },
      },
      local: { get: async (k) => (k === null ? { ...local } : Object.fromEntries([k].flat().map((x) => [x, local[x]]))), remove: async () => {}, set: async (v) => Object.assign(local, v) },
    },
    tabs: { query: async () => [], sendMessage: async (_id, m) => page(m) }, // worker has no "current window"
    runtime: { getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener: (f) => (onMessage = f) }, onInstalled: { addListener() {} } },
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
    return { ok: r.status < 300, status: r.status, statusText: '', headers: new Headers(r.headers), json: async () => r.body };
  };
  await import(`${pathToFileURL(`${EXT}/background.js`)}?v=${n++}`);
  const send = (msg, sender = {}) => new Promise((r) => onMessage(msg, sender, r));
  return {
    calls, send, local, synced: settings,
    save: () => send({ type: 'mnueron:capture' }, { tab }),
    auto: () => send({ type: 'mnueron:auto_capture_event' }, { tab }),
    posts: () => calls.filter((c) => c.path === '/api/memories' && c.body),
  };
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
  if (!c.body) return { status: 200, body: { id: 'm1' } };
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
  const saved = b.posts();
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
  assert.match((await offline.save()).error, /Use hosted backend/);
});

test('ChatGPT: saves the chat on screen, without hidden or abandoned messages', async () => {
  const texts = ['Test ID: MNR-ALPHA', 'Codename Sapphire Falcon'];
  const b = await browser({ settings: HOSTED, site: 'chatgpt', tab: GPT, conversation: () => texts, server: cloud });
  const r = await b.save();
  assert.equal(r.ok, true, r.error);
  const { body } = b.posts()[0];
  assert.match(body.content, /\*\*User:\*\* Test ID: MNR-ALPHA[\s\S]*\*\*Assistant:\*\* Codename Sapphire Falcon/);
  assert.doesNotMatch(body.content, /hidden rules|abandoned edit|page-token/);
  assert.equal(body.source, 'chatgpt-extension');
  assert.ok(b.calls.every((c) => !JSON.stringify(c).includes('page-token')));
});

test('saving again sends only what is new; a deleted memory is saved in full', async () => {
  const texts = ['first question', 'first answer'];
  let deleted = false;
  const server = (c) => (deleted && c.path === '/api/memories/m1' ? { status: 404, body: {} } : cloud(c));
  const b = await browser({ settings: { ...HOSTED, auto_capture: true }, site: 'chatgpt', tab: GPT, conversation: () => texts, server });
  await b.auto();
  assert.equal((await b.save()).result.unchanged, true);
  assert.equal(b.posts().length, 1);
  texts.push('second question', 'second answer');
  // Button and automatic save at the same moment: still one copy.
  await Promise.all([b.auto(), b.save()]);
  assert.equal(b.posts().length, 2);
  assert.doesNotMatch(b.posts()[1].body.content, /first question/);
  assert.match(b.posts()[1].body.content, /second question[\s\S]*second answer/);
  deleted = true;
  await b.save();
  assert.match(b.posts()[2].body.content, /first question[\s\S]*second answer/);
});

test('automatic capture: off means off, and temporary chats are left alone', async () => {
  const texts = ['a question', 'an answer'];
  const off = await browser({ settings: HOSTED, site: 'chatgpt', tab: GPT, conversation: () => texts, server: cloud });
  assert.equal((await off.auto()).skipped, true);
  const temp = await browser({ settings: { ...HOSTED, auto_capture: true }, site: 'chatgpt', tab: { id: 1, url: 'https://chatgpt.com/?temporary-chat=true' }, conversation: () => texts, server: cloud });
  assert.equal((await temp.auto()).skipped, true);
});

test('when a chat cannot be read, the message says why', async () => {
  const b = await browser({ settings: HOSTED, site: 'chatgpt', tab: GPT, conversation: () => null, server: cloud });
  assert.match((await b.save()).error, /chatgpt page \(chat 404\)/);
});

test('the token moves out of synced storage, and still works', async () => {
  const b = await browser({ settings: HOSTED, conversation: conv(['Hi there', 'Hello!']), server: cloud });
  assert.equal((await b.save()).ok, true);
  assert.equal(b.local.hosted_token, 'mnu_good');
  assert.equal('hosted_token' in b.synced, false);
  await b.send({ type: 'mnueron:set_settings', patch: { hosted_token: 'mnu_new', auto_capture: true } });
  assert.equal(b.local.hosted_token, 'mnu_new');
  assert.deepEqual([b.synced.auto_capture, 'hosted_token' in b.synced], [true, false]);
});

test('a script on a web page never gets the token and cannot change settings', async () => {
  const b = await browser({ settings: HOSTED, server: cloud });
  const page = { tab: TAB, url: TAB.url };
  assert.equal((await b.send({ type: 'mnueron:get_settings' }, page)).settings.hosted_token, '(hidden)');
  for (const type of ['mnueron:set_settings', 'mnueron:backfill_start', 'mnueron:list_namespaces']) {
    assert.equal((await b.send({ type, patch: { hosted_url: 'https://evil.example' } }, page)).ok, false, type);
  }
  assert.equal(b.synced.hosted_url, HOSTED.hosted_url);
  // The options page also runs in a tab, but at the extension's own address.
  const options = { tab: { id: 2 }, url: 'chrome-extension://test/options.html' };
  assert.equal((await b.send({ type: 'mnueron:get_settings' }, options)).settings.hosted_token, 'mnu_good');
});

test('over the limit: waits as long as the server says, then saves', async () => {
  let first = true;
  const server = (c) => {
    if (c.path === '/api/memories' && c.body && first) { first = false; return { status: 429, headers: { 'retry-after': '1' }, body: {} }; }
    return cloud(c);
  };
  const b = await browser({ settings: HOSTED, conversation: conv(['Hi there', 'Hello!']), server });
  assert.equal((await b.save()).ok, true);
  assert.equal(b.posts().length, 2);
});
