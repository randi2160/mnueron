// Runs the shared SDK fixtures (contracts/fixtures) against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as esm from '../dist/index.js';

const cjs = createRequire(import.meta.url)('../dist/cjs/index.js');
const DATA = JSON.parse(readFileSync(new URL('../../../contracts/fixtures/conformance.json', import.meta.url)));
const BASE = 'https://example.invalid';

function server(c, left) {
  return async (url, init) => {
    assert.ok(left.length, `unexpected extra request: ${init.method} ${url}`);
    const ex = left.shift();
    const [path, query = ''] = url.slice(BASE.length).split('?');
    assert.deepEqual([init.method, path], [ex.request.method, ex.request.path]);
    assert.equal(init.headers.Authorization, 'Bearer synthetic');
    if (ex.request.query) assert.deepEqual(Object.fromEntries(new URLSearchParams(query)), ex.request.query);
    if (ex.request.body) assert.deepEqual(JSON.parse(init.body), ex.request.body);
    if (ex.network_error) throw new TypeError('made-up failure');
    const { status, body, headers } = ex.response;
    return new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  };
}

const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };
const scoped = ({ user_id, ...a }) => (user_id === undefined ? a : { ...a, userId: user_id });
const calls = {
  health: (c) => c.health(),
  save: (c, { content, ...o }) => c.save(content, scoped(o)),
  search: (c, { query, ...o }) => c.search(query, scoped(o)),
  list: (c, o) => c.list(scoped(o)),
  list_all: (c, { page_size, ...o }) => collect(c.listAll({ ...scoped(o), pageSize: page_size })),
  get: (c, { id }) => c.get(id),
  update: (c, { id, ...p }) => c.update(id, p),
  delete: (c, { id }) => c.delete(id),
  bulk_search: (c, { queries, ...o }) => c.bulkSearch(queries, scoped(o)),
  recall: (c, { query, ...o }) => c.recall(query, o),
  history: (c, { id }) => c.history(id),
  batch_update: (c, { updates }) => c.batchUpdate(updates),
  batch_delete: (c, { ids }) => c.batchDelete(ids),
  feedback: (c, a) => c.feedback(a.memory_id, a.feedback, a.comment),
  namespaces: (c) => c.namespaces(),
  list_runbooks: (c, o) => c.listRunbooks(o),
  create_runbook: (c, a) => c.createRunbook(a),
  get_runbook: (c, { id }) => c.getRunbook(id),
  record_runbook_outcome: (c, a) => c.recordRunbookOutcome(a.id, a.outcome),
  delete_runbook: (c, { id }) => c.deleteRunbook(id),
  capture_prompt: (c, { user_id, ...a }) => c.capturePrompt(a),
  recall_prompts: (c, a) => c.recallPrompts(a),
  create_webhook: (c, { url, ...o }) => c.createWebhook(url, o),
  list_webhooks: (c) => c.listWebhooks(),
  get_webhook: (c, { id }) => c.getWebhook(id),
  update_webhook: (c, { id, ...p }) => c.updateWebhook(id, p),
  delete_webhook: (c, { id }) => c.deleteWebhook(id),
};

function subset(want, got, where = 'result') {
  if (Array.isArray(want)) {
    assert.equal(got?.length, want.length, `${where}: number of items`);
    want.forEach((w, i) => subset(w, got[i], `${where}[${i}]`));
  } else if (want && typeof want === 'object') {
    for (const k of Object.keys(want)) subset(want[k], got?.[k], `${where}.${k}`);
  } else assert.equal(got ?? null, want, where);
}

for (const [kind, sdk] of Object.entries({ esm, cjs })) {
  for (const c of DATA.cases) {
    test(`${kind}: ${c.id}`, async () => {
      const left = [...c.exchanges];
      const client = new sdk.Mnueron({ apiKey: 'synthetic', baseUrl: BASE, fetch: server(c, left), maxRetries: c.options?.max_retries });
      const run = calls[c.call](client, c.args);
      if (c.expect.error) {
        const e = await run.then(() => assert.fail('expected an error'), (x) => x);
        assert.ok(e instanceof sdk.MnueronError, String(e));
        const w = c.expect.error;
        assert.equal(e.status, w.status);
        if (w.code) assert.equal(e.code, w.code);
        if (w.retry_after) assert.equal(e.retryAfter, w.retry_after);
        if (w.message_contains) assert.ok(e.message.includes(w.message_contains), e.message);
      } else subset(c.expect.result, await run);
      assert.equal(left.length, 0, 'some requests were never made');
    });
  }
  for (const s of DATA.webhook_signatures) {
    test(`${kind}: signature, ${s.name}`, async () => assert.equal(await sdk.verifyWebhookSignature(s.secret, s.body, s.signature), s.ok));
  }
}

const reply = (body = []) => async () => new Response(JSON.stringify(body));

test('resource style', async () => {
  let sent;
  const c = new esm.Mnueron({ apiKey: 'synthetic', fetch: async (_u, i) => { sent = JSON.parse(i.body); return new Response('{"id":"m1"}', { status: 201 }); } });
  await c.memory.add({ content: 'x', userId: 'u_1' });
  assert.deepEqual(sent.metadata, { end_user_id: 'u_1' });
});

test('refuses to run in a web page', () => {
  globalThis.window = { document: {} };
  try {
    assert.throws(() => new esm.Mnueron({ apiKey: 'synthetic' }), /web page/);
    assert.ok(new esm.Mnueron({ apiKey: 'synthetic', dangerouslyAllowBrowser: true }));
  } finally { delete globalThis.window; }
});

test('the bare domain becomes www, so the token survives', async () => {
  let url;
  await new esm.Mnueron({ apiKey: 'synthetic', baseUrl: 'http://mnueron.com/', fetch: async (u) => { url = u; return new Response('[]'); } }).namespaces();
  assert.equal(url, 'https://www.mnueron.com/api/namespaces');
});

test('a call can be cancelled, also while waiting to retry', async () => {
  const ctrl = new AbortController();
  const c = new esm.Mnueron({ apiKey: 'synthetic', fetch: async () => new Response('{}', { status: 429, headers: { 'retry-after': '20' } }) });
  const run = c.namespaces({ signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 20);
  await assert.rejects(run, { name: 'AbortError' });
});

test('a slow answer times out, body included', async () => {
  const c = new esm.Mnueron({
    apiKey: 'synthetic', timeoutMs: 30, maxRetries: 0,
    fetch: async (_u, { signal }) => new Response(new ReadableStream({ start(s) { signal.addEventListener('abort', () => s.error(signal.reason)); } })),
  });
  await assert.rejects(c.namespaces(), { name: 'TimeoutError' });
});

test('the log hook never sees the token, the text or the query', async () => {
  const seen = [];
  const c = new esm.Mnueron({ apiKey: 'synthetic', fetch: reply(), onRequest: (i) => seen.push(i) });
  await c.search('private words');
  assert.deepEqual(Object.keys(seen[0]).sort(), ['attempt', 'method', 'ms', 'path', 'status']);
  assert.ok(!/synthetic|private/.test(JSON.stringify(seen)));
});
