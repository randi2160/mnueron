#!/usr/bin/env node
// Uses a running Mnueron server the way a customer would, through the
// TypeScript SDK. Made-up data only; it deletes what it saved.
//
//   MNUERON_TEST_URL=http://localhost:3111 MNUERON_TEST_TOKEN_A=... MNUERON_TEST_TOKEN_B=... node contracts/live.mjs
//
// A and B must be tokens of two different workspaces made for testing. Without
// B the workspace checks are left out, and it says so. For "mnueron dashboard"
// set MNUERON_TEST_LOCAL=1 and any token.
import assert from 'node:assert/strict';
import { Mnueron, MnueronError } from '../sdks/typescript/dist/index.js';

const { MNUERON_TEST_URL: baseUrl, MNUERON_TEST_TOKEN_A: a, MNUERON_TEST_TOKEN_B: b } = process.env;
if (!baseUrl || !a) { console.error('Set MNUERON_TEST_URL and MNUERON_TEST_TOKEN_A.'); process.exit(2); }
const A = new Mnueron({ baseUrl, apiKey: a });
const ns = `sdk-live-test-${Date.now()}`;
const raw = (path, init = {}, token = a) => fetch(`${baseUrl}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
let failed = 0;
const step = async (name, f) => {
  const t = performance.now();
  try { await f(); console.log(`ok      ${name} (${Math.round(performance.now() - t)} ms)`); }
  catch (e) { failed++; console.log(`FAILED  ${name}: ${e.message.split('\n')[0]}`); }
};

let one, two;
await step('health', async () => assert.equal(await A.health(), true));
if (process.env.MNUERON_TEST_LOCAL) console.log('left out: tokens, which a local server does not use');
else await step('a wrong token is refused', async () => assert.rejects(new Mnueron({ baseUrl, apiKey: 'mnu_wrong' }).list(), { status: 401 }));
await step('save for two end users', async () => {
  one = await A.save('The made-up cat likes tuna', { namespace: ns, userId: 'u_1', tags: ['pets'] });
  two = await A.save('The made-up cat likes salmon', { namespace: ns, userId: 'u_2', metadata: { old: 1, keep: { deep: true } } });
  assert.ok(one.id && two.id);
});
await step('search finds both', async () => assert.equal((await A.search('cat', { namespace: ns })).length, 2));
await step('search for one user', async () => assert.deepEqual((await A.search('cat', { namespace: ns, userId: 'u_1' })).map((m) => m.id), [one.id]));
await step('list for one user', async () => assert.deepEqual((await A.list({ namespace: ns, userId: 'u_2' })).map((m) => m.id), [two.id]));
// Past the SDK, which checks again by itself: the server must filter too.
const filter = encodeURIComponent('{"end_user_id":"u_1"}');
await step('the server itself filters a list', async () => assert.equal((await (await raw(`/api/memories?namespace=${ns}&metadata_filter=${filter}`)).json()).length, 1));
await step('the server itself filters a search', async () => assert.equal((await (await raw(`/api/memories?namespace=${ns}&q=cat&metadata_filter=${filter}`)).json()).length, 1));
await step('a broken filter is an error, not "no filter"', async () => {
  assert.equal((await raw(`/api/memories?namespace=${ns}&metadata_filter=nonsense`)).status, 400);
  assert.equal((await raw(`/api/memories?namespace=${ns}&metadata_filter=%5B1%5D`)).status, 400);
});
await step('dates', async () => {
  assert.equal((await A.list({ namespace: ns, created_after: Date.now() + 3_600_000 })).length, 0);
  assert.equal((await A.list({ namespace: ns, created_after: Date.now() - 3_600_000 })).length, 2);
});
await step('all pages', async () => { let n = 0; for await (const _ of A.listAll({ namespace: ns, pageSize: 1 })) n++; assert.equal(n, 2); });
await step('change, and remove a metadata key', async () => {
  const m = await A.update(two.id, { content: 'The made-up cat likes herring', metadata: { old: null, added: 2 } });
  assert.deepEqual([m.metadata.old, m.metadata.added, m.metadata.keep, m.metadata.end_user_id], [undefined, 2, { deep: true }, 'u_2']);
  assert.equal((await A.search('herring', { namespace: ns })).length, 1);
});
await step('namespaces', async () => assert.ok((await A.namespaces()).some((n) => n.name === ns)));
await step('a strange id does no harm', async () => {
  const r = await raw('/api/memories/not-an-id', { signal: AbortSignal.timeout(10_000) });
  assert.ok(r.status === 404 || r.status === 500, `status ${r.status}`);
  assert.equal(await A.health(), true, 'the server stopped');
});
if (b) {
  const B = new Mnueron({ baseUrl, apiKey: b });
  await step('another workspace sees nothing', async () => {
    assert.equal(await B.get(one.id), null);
    assert.equal((await B.search('cat', { namespace: ns })).length, 0);
    assert.equal((await B.list({ namespace: ns })).length, 0);
    assert.ok(!(await B.namespaces()).some((n) => n.name === ns));
  });
  await step('another workspace can change nothing', async () => {
    await assert.rejects(B.update(one.id, { content: 'taken over' }), (e) => e instanceof MnueronError && e.status === 404);
    await B.delete(one.id).catch(() => {});
    assert.equal((await A.get(one.id))?.content, 'The made-up cat likes tuna');
  });
} else console.log('left out: another workspace (set MNUERON_TEST_TOKEN_B)');
await step('delete', async () => { for (const m of [one, two]) { await A.delete(m.id); assert.equal(await A.get(m.id), null); } });
console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);
