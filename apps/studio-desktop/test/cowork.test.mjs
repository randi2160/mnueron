// Co-work in the desktop app: request checks, folder limits, review, undo and the approved test command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { Cowork, cleanRequest } = require('../dist/cowork.js');
const { diffLines } = require('../dist/diff.js');
const { listCodeFiles } = require('../dist/files.js');
const { isStudioPage } = require('../dist/nav.js');

const BUG = 'exports.sum = (a, b) => a - b;\r\n', TEST = "require('assert').strictEqual(require('./sum.js').sum(2, 3), 5);\n";
let n = 0;
const call = (name, a = {}) => ({ id: `c${++n}`, name, arguments: JSON.stringify(a) });
const edit = (p, o, w) => call('edit_file', { path: p, old_text: o, new_text: w });
function setup(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-'))); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'proj'); fs.mkdirSync(path.join(root, 'node_modules/x'), { recursive: true });
  const w = (p, s) => fs.writeFileSync(path.join(root, p), s), rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  w('sum.js', BUG); w('sum.test.js', TEST); w('package.json', '{"scripts":{"test":"node sum.test.js"}}'); w('.env', 'S=TOPSECRET'); w('node_modules/x/i.js', 'x'); fs.writeFileSync(path.join(tmp, 'outside.js'), 'OUT');
  const s = { script: [], bodies: [], approve: null, pick: null, asked: [], seen: null };
  const make = () => new Cowork({ backupDir: path.join(tmp, 'undo'), onActivity() {}, approveCommand: async (f, c) => { s.asked.push(c); return s.approve; }, review: async (f, files) => { s.seen = files; return s.pick; },
    step: async (b, signal) => { s.bodies.push(structuredClone(b)); const x = s.script.shift(); if (x === 'hang') { await new Promise((r) => signal.addEventListener('abort', r)); return { ok: false, status: 499, error: 'Stopped.' }; } return { ok: true, data: { model: { provider: 'o', modelId: 'm' }, costMicros: 10, billing: 'byok', text: typeof x === 'string' ? x : '', toolCalls: Array.isArray(x) ? x : undefined } }; } });
  return { tmp, root, w, rd, s, make, req: (kind) => cleanRequest({ kind, question: 'q' }) };
}

test('only /studio on Mnueron may ask', () => {
  for (const u of ['https://www.mnueron.com/studio', 'https://www.mnueron.com/studio/?x=1']) assert.ok(isStudioPage(u), u);
  for (const u of ['https://www.mnueron.com/dashboard', 'https://www.mnueron.com/studio/evil', 'https://mnueron.com.evil.io/studio', 'https://evil.io/studio', 'https://a:b@www.mnueron.com/studio', 'file:///studio', '']) assert.ok(!isStudioPage(u), u);
});

test('requests from the page are checked', () => {
  for (const bad of [null, 'x', {}, { kind: 'rm', question: 'q' }, { kind: 'cowork', question: ' ' }, { kind: 'cowork' }]) assert.equal(cleanRequest(bad), null);
  const r = cleanRequest({ kind: 'fix', question: ' q ', history: [{ role: 'system', content: 'x' }, { role: 'user', content: 'ok' }, null], conversationId: "1' OR 1", folder: '/etc', command: 'rm -rf /', budgetMicros: 9e9 });
  assert.deepEqual(r, { kind: 'fix', question: 'q', history: [{ role: 'user', content: 'ok' }], model: undefined, conversationId: undefined, projectId: undefined, useMemory: true }, 'a page cannot name a folder, command or budget');
});

test('nothing without a folder; reads stay inside it', async (t) => {
  const { root, tmp, s, make, req } = setup(t); const c = make();
  assert.match((await c.run(req('investigate'))).error, /folder/);
  await c.open(root);
  assert.deepEqual((await listCodeFiles(root)).sort(), ['package.json', 'sum.js', 'sum.test.js']);
  s.script = [[call('read_file', { path: '../outside.js', start_line: null, end_line: null }), call('read_file', { path: '.env', start_line: null, end_line: null }), call('read_file', { path: path.join(tmp, 'outside.js'), start_line: null, end_line: null }), edit('sum.js', 'a - b', 'a + b')], 'done'];
  const r = await c.run(req('investigate')); assert.ok(r.ok); assert.equal(r.changes.length, 0, 'Investigate cannot edit');
  assert.ok(!/TOPSECRET|"OUT/.test(JSON.stringify(s.bodies))); assert.deepEqual(s.bodies[1].messages.filter((m) => m.role === 'tool').length, 4);
});

test('co-work: saved only if ticked in the review, stale files skipped, undo exact and after a restart', async (t) => {
  const { root, s, make, req, rd, w } = setup(t); let c = make(); await c.open(root);
  const plan = () => { s.script = [[edit('sum.js', 'a - b', 'a + b'), call('create_file', { path: 'lib/new.js', content: 'x\n' })], 'done']; };
  plan(); const r = await c.run(req('cowork')); assert.deepEqual(r.changes.map((x) => [x.path, x.isNew]), [['sum.js', false], ['lib/new.js', true]]); assert.equal(rd('sum.js'), BUG);
  s.pick = null; assert.deepEqual((await c.review()).applied, []); assert.equal(rd('sum.js'), BUG); assert.ok(s.seen[0].lines.some((l) => l.t === '+' && /a \+ b/.test(l.s)));
  s.pick = ['sum.js', '../outside.js']; assert.deepEqual(await c.review(), { applied: ['sum.js'], skipped: [], left: 1 }); assert.match(rd('sum.js'), /a \+ b;\r\n$/); assert.ok(!fs.existsSync(path.join(root, 'lib')));
  c = make(); await c.open(root); assert.ok(c.state().canUndo); assert.deepEqual((await c.undo()).undone, ['sum.js']); assert.equal(rd('sum.js'), BUG);
  plan(); await c.run(req('cowork')); w('sum.js', BUG + '// mine\n'); s.pick = ['sum.js', 'lib/new.js']; assert.deepEqual(await c.review(), { applied: ['lib/new.js'], skipped: ['sum.js'], left: 1 }); assert.match(rd('sum.js'), /mine/);
  fs.appendFileSync(path.join(root, 'lib/new.js'), 'later'); assert.deepEqual(await c.undo(), { undone: [], kept: ['lib/new.js'] }); assert.match(rd('lib/new.js'), /later/);
});

test('fix: only the approved command runs, and the result is the real one', async (t) => {
  const { root, s, make, req, rd } = setup(t); const c = make(); await c.open(root);
  s.script = [[call('run_tests')], 'x']; assert.match((await c.run(req('fix'))).error, /Not started/); assert.equal(s.bodies.length, 0); assert.deepEqual(s.asked, ['npm test']);
  s.approve = 'node sum.test.js'; s.script = [[call('run_tests')], [edit('sum.js', 'a - b', 'a + b')], 'All good']; const r = await c.run(req('fix'));
  assert.deepEqual([r.ok, r.tested.ok, r.tested.text, r.tested.files], [true, true, 'Tests pass (2 test runs).', ['sum.js']]); await c.undo(); assert.equal(rd('sum.js'), BUG);
  s.script = [[edit('sum.js', 'a - b', 'a * b')], 'All tests pass!']; assert.equal((await c.run(req('fix'))).tested.ok, false); await c.undo();
  s.script = ['hang']; const going = c.run(req('investigate')); await new Promise((z) => setTimeout(z, 50)); assert.match((await c.run(req('investigate'))).error, /already/); await assert.rejects(c.open(root)); c.stop(); assert.match((await going).error, /Stopped/); assert.equal(c.busy, false);
});

test('diff shows changes with context and stays quick on large rewrites', () => {
  const a = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n'); const d = diffLines(a, a.replace('l25', 'NEW').replace('l45', 'l45\nadded'));
  assert.deepEqual(d.filter((l) => l.t !== ' ').map((l) => l.t + l.s), ['-l25', '+NEW', '…', '+added']); assert.equal(diffLines('a\n', 'a\n').length, 0); assert.deepEqual(diffLines('', 'x\ny\n').map((l) => l.t), ['+', '+']);
  const big = (p) => Array.from({ length: 20000 }, (_, i) => p + i).join('\n'); const t0 = Date.now(); assert.equal(diffLines(big('a'), big('b')).length, 40000); assert.ok(Date.now() - t0 < 2000);
});
