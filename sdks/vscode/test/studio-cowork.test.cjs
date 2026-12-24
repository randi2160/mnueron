// Co-work (Investigate): what the tools may read, the loop and its limits, the panel flow, and answer formatting.
const Module = require('module'); const assert = require('assert/strict'); const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const dist = path.resolve(process.argv[2] || './dist');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-'))); const root = path.join(tmp, 'proj');
const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
const fake = 'sk-' + 'proj-abcdefghijklmnopqrstuvwx';
w('src/billing.ts', `export function charge() {\n  const key = "${fake}";\n  return 1;\n}\n`); w('src/long.ts', Array.from({ length: 900 }, (_, i) => `line ${i + 1}`).join('\n'));
w('.env', 'TOP=SECRETENV'); w('.git/config', 'GITSECRET'); w('src/bin.ts', 'a\0b'); fs.writeFileSync(path.join(tmp, 'outside.ts'), 'OUTSIDE charge'); fs.mkdirSync(path.join(tmp, 'proj-evil')); fs.writeFileSync(path.join(tmp, 'proj-evil/x.ts'), 'EVIL');
let links = true; try { fs.symlinkSync(path.join(tmp, 'outside.ts'), path.join(root, 'src/link.ts')); fs.symlinkSync(path.join(root, '.env'), path.join(root, 'src/env.ts')); } catch { links = false; }
const FILES = ['src/billing.ts', 'src/long.ts', 'src/bin.ts', '.env', '../outside.ts', ...(links ? ['src/link.ts', 'src/env.ts'] : [])];
const posted = []; const state = new Map(); let trusted = true;
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 }, RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} }, Uri: { parse: (u) => u, from: (o) => o, joinPath: (...p) => p.join('/') },
  workspace: { get isTrusted() { return trusted; }, workspaceFolders: [{ name: 'proj', uri: { scheme: 'file', fsPath: root } }], findFiles: async () => FILES, asRelativePath: (u) => (typeof u === 'string' ? u : 'x'),
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }), onDidChangeConfiguration: () => ({ dispose() {} }), registerTextDocumentContentProvider: () => ({ dispose() {} }), createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }) },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose() {} }), registerWebviewViewProvider: () => ({ dispose() {} }), createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createOutputChannel: () => ({ appendLine() {}, append() {}, clear() {}, show() {} }), withProgress: (o, f) => f(), showErrorMessage: async () => {}, showWarningMessage: async () => {}, showInformationMessage: async () => {} },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} }, env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
const { WorkspaceTools } = require(dist + '/runtime/agent-tools.js'); const { investigate, MAX_STEPS, workNote } = require(dist + '/runtime/agent.js'); const { markdown } = require(dist + '/runtime/markdown.js'); const { renderAnswer } = require(dist + '/studio.js');
const call = (name, a, id = 'c1') => ({ id, name, arguments: typeof a === 'string' ? a : JSON.stringify(a) });

let mode = 'ok'; const bodies = []; let raw = '';
const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
  raw += b; const j = JSON.parse(b); bodies.push({ url: req.url, ...j }); res.setHeader('content-type', 'application/json');
  if (mode === 'slow') return;
  const base = { model: { provider: 'openai', modelId: 'm1' }, costMicros: 20000, billing: 'byok', notes: [{ n: 1, kind: 'memory', source: 's', preview: 'p' }], contextBlock: 'NOTES' };
  if (j.messages.at(-1).role === 'user') return res.end(JSON.stringify({ ...base, text: '', toolCalls: [call('search_code', { text: 'charge', folder: null }), call('read_file', { path: 'src/billing.ts', start_line: null, end_line: null }, 'c2'), call('read_file', { path: '.env', start_line: null, end_line: null }, 'c3')], reasoning: [{ id: 'rs', encrypted: 'zz' }] }));
  res.end(JSON.stringify({ ...base, text: '## Found it\n\n`charge` is in src/billing.ts:1.', conversation_id: '11111111-1111-4111-8111-111111111111' }));
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  // ── What the tools may read
  const t = new WorkspaceTools(root, async () => FILES);
  const read = (p, a = null, b = null) => t.run(call('read_file', { path: p, start_line: a, end_line: b }));
  const ok = await read('src/billing.ts'); assert.ok(ok.ok); assert.match(ok.content, /1: export function charge/); assert.ok(!ok.content.includes(fake), 'secret values masked'); assert.ok(t.masked >= 1);
  assert.ok((await read('src\\billing.ts')).ok, 'Windows slashes');
  for (const p of ['.env', '../outside.ts', 'src/../../outside.ts', '../proj-evil/x.ts', path.join(tmp, 'outside.ts'), 'C:\\Windows\\win.ini', '.git/config', '.GIT/config', '', 'nope.ts', 'src/bin.ts', 'src', ...(links ? ['src/link.ts', 'src/env.ts'] : [])]) { const r = await read(p); assert.equal(r.ok, false, `refused: ${p}`); assert.ok(!/SECRETENV|GITSECRET|OUTSIDE|EVIL/.test(r.content)); }
  const long = await read('src/long.ts', 500, 900); assert.match(long.content, /lines 500-799 of 900/); assert.match((await read('src/long.ts', 99999)).content, /900: line 900/);
  const s = await t.run(call('search_code', { text: 'CHARGE', folder: null })); assert.match(s.content, /src\/billing\.ts:1:/); assert.ok(!/OUTSIDE/.test(s.content), 'search stays inside too');
  assert.ok(!/\.env/.test((await t.run(call('list_files', { folder: null }))).content));
  for (const c of [call('run_command', { cmd: 'rm' }), call('write_file', {}), call('read_file', '{bad'), call('read_file', 'null')]) assert.equal((await t.run(c)).ok, false);

  // ── The loop stops at its limits, with one closing answer
  const run = (o) => investigate({ question: 'q', history: [], tools: { run: async () => ({ ok: true, label: 'l', content: 'x' }) }, onActivity() {}, signal: new AbortController().signal, budgetMicros: 1e9, ...o });
  const forever = (cost, seen = []) => Object.assign(async (b) => { seen.push(b.finish); return { ok: true, data: { text: b.finish ? 'closing' : '', model: { provider: 'o', modelId: 'm' }, costMicros: cost, billing: 'byok', toolCalls: b.finish ? undefined : [call('list_files', {})] } }; }, { seen });
  let f = forever(1); let r = await run({ step: f }); assert.ok(r.ok && r.limited && r.steps === MAX_STEPS + 1); assert.equal(f.seen.filter(Boolean).length, 1);
  f = forever(300_000); r = await run({ step: f, budgetMicros: 500_000 }); assert.ok(r.ok && r.limited && r.steps === 3, 'cost limit');
  let n = 0; r = await run({ step: async (b) => (b.finish ? { ok: true, data: { text: 'done', model: { modelId: 'm' }, costMicros: 1 } } : ++n > 1 ? { ok: false, status: 409, error: 'limit', detail: 'reason=task_limit' } : { ok: true, data: { text: '', model: { modelId: 'm' }, costMicros: 1, toolCalls: [call('list_files', {})] } }) }); assert.ok(r.ok && r.reply.text === 'done', "the server's limit also ends in an answer");

  // ── A hiccup is tried again with everything read so far; a refusal isn't
  for (const [status, detail, wantOk, wantCalls] of [[503, undefined, true, 3], [0, undefined, true, 3], [402, 'reason=no_studio_entitlement', false, 2], [503, 'reason=kill_switch', false, 2]]) {
    let calls = 0; const seen = [];
    r = await run({ retryAfterMs: [0, 0], step: async (b) => { calls++; seen.push(b); if (calls === 2) return { ok: false, status, error: 'x', detail }; return { ok: true, data: { text: calls > 2 ? 'done' : '', model: { modelId: 'm' }, costMicros: 1, toolCalls: calls > 2 ? undefined : [call('list_files', {})] } }; } });
    assert.equal(r.ok, wantOk, `${status} ${detail}`); assert.equal(calls, wantCalls); if (wantOk) { assert.equal(seen[2].messages.length, seen[1].messages.length); assert.notEqual(seen[2].request_id, seen[1].request_id); assert.equal(seen[2].task_id, seen[1].task_id); }
  }
  let down = 0; r = await run({ retryAfterMs: [0, 0], step: async () => { down++; return { ok: false, status: 502, error: 'down' }; } }); assert.ok(!r.ok && down === 3, 'gives up after two more tries');
  assert.equal(workNote(['Listed src', 'Read a.ts (lines 1–9 of 9)', 'Read a.ts (lines 1–9 of 9)'], ['b.ts']).split('- a.ts').length, 2); assert.equal(workNote(['Listed src'], []), '');

  // ── Through the panel
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v); } }, secrets: { get: async () => 't', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) } };
  await require(dist + '/auth.js').initAuth(ctx); const p = require(dist + '/studio.js').registerStudio(ctx); p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  await p.send('where do we charge?', false, { mode: 'investigate' });
  assert.equal(bodies.length, 2); assert.equal(bodies[0].url, '/api/studio/agent'); assert.equal(bodies[0].task_id, bodies[1].task_id); assert.notEqual(bodies[0].request_id, bodies[1].request_id);
  assert.equal(bodies[0].task_budget_micros, 500_000); assert.equal(bodies[1].model, 'm1', 'stays on one model'); assert.equal(bodies[1].use_memory, false); assert.equal(bodies[1].context_block, 'NOTES');
  assert.deepEqual(bodies[1].messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'tool']); assert.equal(bodies[1].messages[1].reasoning[0].encrypted, 'zz');
  assert.ok(!raw.includes('SECRETENV') && !raw.includes(fake), 'no secret left the machine');
  assert.equal(posted.filter((m) => m.type === 'activity').length, 3);
  const a = posted.find((m) => m.type === 'assistant'); assert.match(a.html, /<h3>Found it<\/h3>/); assert.match(a.meta, /\$0\.04 on your OpenAI account · 1 files read · \d+ secret values masked/); assert.equal(a.steps.length, 3); assert.equal(a.notes.length, 1);
  await p.send('and then?', false, { mode: 'investigate' }); assert.equal(bodies[2].conversation_id, '11111111-1111-4111-8111-111111111111'); assert.deepEqual(bodies[2].messages.map((m) => m.role), ['user', 'assistant', 'user']);
  const count = bodies.length; posted.length = 0;
  await p.send('x', false, { mode: 'investigate', useCode: false }); trusted = false; await p.send('x', false, { mode: 'investigate' }); trusted = true;
  assert.equal(bodies.length, count, 'nothing sent without permission to read code'); assert.equal(posted.filter((m) => m.type === 'error').length, 2);
  mode = 'slow'; posted.length = 0; const going = p.send('x', false, { mode: 'investigate' }); await new Promise((z) => setTimeout(z, 100)); p.abort.abort(); await going; assert.ok(posted.some((m) => m.type === 'error' && /Stopped/.test(m.text)) && posted.at(-1).type === 'busy' && posted.at(-1).on === false);

  // ── Formatting
  const h = markdown('# T\n\n1. **a**\n   - sub `x<y`\n2. b\n\n| P | Q |\n|---|:-:|\n| 1 | **two** |\n\n> quote\n\n- [x] done\n\n---\nline *em* a*b*c snake_case_name');
  for (const x of ['<h2>T</h2>', '<ol><li><strong>a</strong><ul><li>sub <code>x&lt;y</code></li></ul></li><li>b</li></ol>', '<th>Q</th>', '<td><strong>two</strong></td>', '<blockquote><p>quote</p></blockquote>', '☑ done', '<hr>', '<em>em</em>', 'a*b*c', 'snake_case_name']) assert.ok(h.includes(x), `${x}\n${h}`);
  const evil = markdown('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://ok.example/"onmouseover="x) ![p](https://evil.example/x.png) `<script>`');
  assert.ok(!/<img|<script|href="javascript|"onmouseover="/.test(evil), evil);
  const li = renderAnswer('1. Do:\n\n   ```ts file=a.ts\n   if (x) {\n     go();\n   }\n   ```\n2. Next'); assert.ok(li.includes('<code>if (x) {\n  go();\n}\n</code>'), li); assert.match(li, /<ol start="2">/);
  const t0 = Date.now(); markdown('*'.repeat(20000)); markdown('`'.repeat(20000)); markdown('- '.repeat(5000)); markdown('[a'.repeat(10000)); markdown('**a '.repeat(8000)); assert.ok(Date.now() - t0 < 3000, `odd input stays fast (${Date.now() - t0} ms)`);
  new Function(/<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(p.html())[1]);
  console.log(`co-work: ok${links ? '' : ' (links not tested here)'}`); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
});
process.on('unhandledRejection', (e) => { console.error(e); process.exit(1); });
