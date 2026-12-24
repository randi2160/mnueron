// Fix until tests pass: asks first, really runs a small project's tests, reports the real result, and undoes exactly.
const Module = require('module'); const assert = require('assert/strict'); const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const dist = path.resolve(process.argv[2] || './dist');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fix-'))); const root = path.join(tmp, 'proj'); const store = path.join(tmp, 'store'); const at = (p) => path.join(root, p);
const w = (p, t) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), t); }; const rd = (p) => fs.readFileSync(at(p), 'utf8');
const BUG = 'exports.sum = (a, b) => a - b;\r\n', TEST = "const t = require('assert'); const { sum } = require('./sum.js'); t.strictEqual(sum(2, 3), 5); console.log('ok');\n", PKG = '{"scripts":{"test":"node sum.test.js"}}';
const reset = () => { w('sum.js', BUG); w('sum.test.js', TEST); w('package.json', PKG); fs.rmSync(at('extra.js'), { force: true }); }; reset();
const uri = (p) => ({ scheme: 'file', fsPath: p, toString: () => p }); const posted = []; const asked = []; let answer = 'Allow', dirty = [], warns = []; const state = new Map();
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 }, RelativePattern: class {}, Range: class {}, Position: class {}, WorkspaceEdit: class {},
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} }, Uri: { parse: (u) => u, from: (o) => o, joinPath: (u, ...p) => (typeof u === 'string' ? u : uri(path.join(u.fsPath, ...p))) },
  workspace: { isTrusted: true, workspaceFolders: [{ name: 'proj', uri: uri(root) }], get textDocuments() { return dirty; }, findFiles: async () => ['sum.js', 'sum.test.js', 'package.json'], asRelativePath: (u) => (typeof u === 'string' ? u : 'x'),
    fs: { readFile: async (u) => fs.readFileSync(u.fsPath), writeFile: async (u, b) => fs.writeFileSync(u.fsPath, b), delete: async (u) => fs.unlinkSync(u.fsPath), createDirectory: async (u) => fs.mkdirSync(u.fsPath, { recursive: true }) },
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }), onDidChangeConfiguration: () => ({ dispose() {} }), registerTextDocumentContentProvider: () => ({ dispose() {} }), createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }) },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose() {} }), registerWebviewViewProvider: () => ({ dispose() {} }), createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createOutputChannel: () => ({ appendLine() {}, append() {}, clear() {}, show() {} }), withProgress: (o, f) => f(), showErrorMessage: async () => {}, showWarningMessage: async (m, o) => { if (o && o.modal) { asked.push([m, o.detail]); return answer; } warns.push(m); }, showInformationMessage: async () => {}, showInputBox: async () => undefined },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} }, env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
let id = 0; const call = (name, a = {}) => ({ id: `c${++id}`, name, arguments: JSON.stringify(a) }); const run = () => call('run_tests'); const edit = (p, o, n) => call('edit_file', { path: p, old_text: o, new_text: n });
let script = []; const bodies = [];
const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
  const j = JSON.parse(b); bodies.push(j); const s = j.finish ? 'closing' : script.shift(); const x = typeof s === 'function' ? s(j) : s; res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ model: { provider: 'openai', modelId: 'm' }, costMicros: 100, billing: 'byok', text: typeof x === 'string' ? x : '', toolCalls: Array.isArray(x) ? x : undefined }));
}); });
const results = () => bodies.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content);
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const ctx = () => ({ extensionUri: '/ext', storageUri: uri(store), subscriptions: [], globalState: { get: (x) => state.get(x), update: async (x, v) => { state.set(x, v); } }, secrets: { get: async () => 't', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) } });
  const c = ctx(); await require(dist + '/auth.js').initAuth(c); const { registerStudio } = require(dist + '/studio.js'); const start = (x) => { const p = registerStudio(x); p.view = { webview: { postMessage: async (m) => posted.push(m) } }; return p; }; let p = start(c);
  const go = async (s) => { script = s; posted.length = 0; bodies.length = 0; warns = []; await p.send('fix the failing tests', false, { mode: 'fix' }); return posted.find((m) => m.type === 'tested'); };

  // ── Nothing happens without a yes to the exact command
  answer = undefined; assert.equal(await go([[run()]]), undefined); assert.equal(bodies.length, 0); assert.match(asked[0][0], /run "npm test"/); assert.match(asked[0][1], /haven't reviewed/); answer = 'Allow';

  // ── Fails, fixes, passes: for real
  let r = await go([[run()], [edit('sum.js', 'a - b', 'a + b')], [run()], 'Fixed the operator.']);
  assert.equal(bodies[0].kind, 'fix'); const [first, , second] = results(); assert.match(first, /^Failed \(exit 1\)[\s\S]*AssertionError/); assert.match(second, /^Passed/);
  assert.deepEqual([r.ok, r.text, r.files, r.tests], [true, 'Tests pass (2 test runs).', ['sum.js'], []]); assert.equal(rd('sum.js'), 'exports.sum = (a, b) => a + b;\r\n');
  assert.ok(fs.existsSync(path.join(store, 'studio-undo.json')));
  // ── Undo after a restart puts back the exact bytes
  p = start(ctx()); await new Promise((z) => setTimeout(z, 50)); await p.undoChanges(); assert.equal(rd('sum.js'), BUG); assert.ok(!fs.existsSync(path.join(store, 'studio-undo.json')), 'backup removed once used');

  // ── The result is the real one, whatever the model says
  r = await go([[run()], [edit('sum.js', 'a - b', 'a * b')], 'All tests pass now!']); assert.equal(r.ok, false); assert.equal(r.text, 'Tests still fail (2 test runs).', 'untested edits are tested before reporting'); await p.undoChanges(); assert.equal(rd('sum.js'), BUG);
  r = await go(['Nothing to do.']); assert.deepEqual([r.ok, r.text], [false, 'The tests were not run.']);
  // ── It can't change what the command does; changed tests are pointed out
  r = await go([[edit('package.json', 'node sum.test.js', 'true'), call('create_file', { path: 'conftest.py', content: 'x' })], [edit('sum.test.js', '5)', '-1)'), run()], 'done']); assert.ok(results().slice(0, 2).every((x) => /sets how the tests run/.test(x))); assert.equal(rd('package.json'), PKG); assert.deepEqual([r.ok, r.tests], [true, ['sum.test.js']]); await p.undoChanges(); assert.equal(rd('sum.test.js'), TEST);
  // ── New files are created and undone
  r = await go([[call('create_file', { path: 'extra.js', content: 'exports.x = 1;\n' }), edit('sum.js', 'a - b', 'a + b')], [run()], 'done']); assert.equal(r.files.length, 2); assert.ok(fs.existsSync(at('extra.js'))); await p.undoChanges(); assert.ok(!fs.existsSync(at('extra.js'))); assert.equal(rd('sum.js'), BUG);

  // ── The developer's own edits are never overwritten
  r = await go([[edit('sum.js', 'a - b', 'a * b')], () => { w('sum.js', BUG + '// mine\n'); return [run()]; }, 'x']); assert.ok(posted.some((m) => m.type === 'error' && /changed while Studio was working/.test(m.text))); assert.equal(rd('sum.js'), BUG + '// mine\n'); reset();
  r = await go([[edit('sum.js', 'a - b', 'a * b'), run()], () => { dirty = [{ isDirty: true, uri: uri(at('sum.js')) }]; return [edit('sum.js', 'a * b', 'a + b'), run()]; }, 'x']); dirty = []; assert.ok(posted.some((m) => m.type === 'error' && /changed while/.test(m.text))); assert.match(rd('sum.js'), /a \* b/); assert.equal(r.ok, false);
  fs.appendFileSync(at('sum.js'), '// later\n'); await p.undoChanges(); assert.match(rd('sum.js'), /\/\/ later/, 'undo leaves later edits alone'); reset(); p = start((() => { fs.rmSync(store, { recursive: true, force: true }); return ctx(); })());

  // ── Limits and Stop
  r = await go([...Array(8)].map(() => [run()]).concat(['done'])); assert.equal(results().filter((x) => /^Failed/.test(x)).length, 6); assert.match(results().at(-1), /runs are used/); assert.equal(r.text, 'Tests still fail (6 test runs).');
  w('sum.test.js', 'setTimeout(() => {}, 60000)'); const t0 = Date.now(); script = [[run()], 'x']; posted.length = 0; const going = p.send('x', false, { mode: 'fix' }); setTimeout(() => p.abort.abort(), 1500); await going; assert.ok(Date.now() - t0 < 10000, 'Stop ends the running tests'); assert.ok(posted.some((m) => m.type === 'error' && /Stopped/.test(m.text))); assert.ok(!posted.some((m) => m.type === 'tested' && m.ok));
  console.log('fix until tests pass: ok'); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
});
process.on('unhandledRejection', (e) => { console.error(e); process.exit(1); });
