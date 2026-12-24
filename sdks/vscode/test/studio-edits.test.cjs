// Co-work edits: held in memory, refused when unsafe, applied only on a yes, skipped when stale, and undone exactly.
const Module = require('module'); const assert = require('assert/strict'); const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const dist = path.resolve(process.argv[2] || './dist');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edits-'))); const root = path.join(tmp, 'proj'); const at = (p) => path.join(root, p);
const w = (p, t) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), t); }; const rd = (p) => fs.readFileSync(at(p), 'utf8');
const fake = 'sk-' + 'proj-abcdefghijklmnopqrstuvwx';
const A = 'export function sum(a, b) {\n  return a - b;\n}\nconst x = 1;\nconst y = 1;\n', W = 'one\r\ntwo\r\nthree\r\n', K = `const key = "${fake}";\nconst n = 1;\n`;
w('src/a.ts', A); w('src/win.ts', W); w('src/key.ts', K); w('.env', 'S=1'); w('.vscode/tasks.json', '{}'); w('.github/workflows/ci.yml', 'on: push'); w('src/latin.ts', Buffer.from([0x63, 0xe9, 0x0a]));
fs.mkdirSync(path.join(tmp, 'out')); let links = true; try { fs.symlinkSync(path.join(tmp, 'out'), at('linked'), 'dir'); } catch { links = false; }
const FILES = ['src/a.ts', 'src/win.ts', 'src/key.ts'];
// A small VS Code whose documents are the files on disk.
class Range { constructor(a, b, c, d) { this.v = [a, b, c, d]; } } class Position { constructor(l, c) { this.l = l; this.c = c; } }
class WorkspaceEdit { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push(['set', u, t]); } createFile(u) { this.ops.push(['new', u]); } insert(u, p, t) { this.ops.push(['set', u, t]); } deleteFile(u) { this.ops.push(['del', u]); } }
const uri = (p) => ({ scheme: 'file', fsPath: p, toString: () => p }); let answers = [], warns = [], dirty = [], diffs = 0; const posted = []; const state = new Map();
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 }, RelativePattern: class {}, Range, Position, WorkspaceEdit,
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} }, Uri: { parse: (u) => u, from: (o) => o, joinPath: (u, ...p) => (typeof u === 'string' ? u : uri(path.join(u.fsPath, ...p))) },
  workspace: { isTrusted: true, workspaceFolders: [{ name: 'proj', uri: uri(root) }], get textDocuments() { return dirty; }, findFiles: async () => FILES, asRelativePath: (u) => (typeof u === 'string' ? u : 'x'),
    fs: { readFile: async (u) => fs.readFileSync(u.fsPath), writeFile: async () => {} }, openTextDocument: async (u) => { const t = fs.readFileSync(u.fsPath, 'utf8'); return { getText: () => t, lineCount: t.split('\n').length }; },
    applyEdit: async (e) => { for (const [op, u, t] of e.ops) { if (op === 'del') fs.unlinkSync(u.fsPath); else if (op === 'new') { fs.mkdirSync(path.dirname(u.fsPath), { recursive: true }); fs.writeFileSync(u.fsPath, ''); } else fs.writeFileSync(u.fsPath, t); } return true; },
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }), onDidChangeConfiguration: () => ({ dispose() {} }), registerTextDocumentContentProvider: () => ({ dispose() {} }), createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }) },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose() {} }), registerWebviewViewProvider: () => ({ dispose() {} }), createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createOutputChannel: () => ({ appendLine() {}, append() {}, clear() {}, show() {} }), withProgress: (o, f) => f(), showErrorMessage: async () => {}, showWarningMessage: async (m) => { warns.push(m); }, showInformationMessage: async (m, ...b) => (b.length ? answers.shift() : undefined), showQuickPick: async (i) => i },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async (c) => { if (c === 'vscode.diff') diffs++; } }, env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
const { WorkspaceTools } = require(dist + '/runtime/agent-tools.js'); const { investigate } = require(dist + '/runtime/agent.js');
const call = (name, a, id = 'c1') => ({ id, name, arguments: JSON.stringify(a) }); const edit = (p, o, n, id) => call('edit_file', { path: p, old_text: o, new_text: n }, id); const make = (p, c, id) => call('create_file', { path: p, content: c }, id);
let plan = []; const bodies = []; let stepFail = false;
const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
  const j = JSON.parse(b); bodies.push(j); res.setHeader('content-type', 'application/json'); const base = { model: { provider: 'openai', modelId: 'm' }, costMicros: 100, billing: 'byok' };
  if (j.messages.at(-1).role === 'user') return res.end(JSON.stringify({ ...base, text: '', toolCalls: plan }));
  if (stepFail) { res.statusCode = 502; return res.end(JSON.stringify({ error: 'provider down' })); }
  res.end(JSON.stringify({ ...base, text: 'Fixed the sum.' }));
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  // ── Editing is off unless asked for
  assert.equal((await new WorkspaceTools(root, async () => FILES).run(edit('src/a.ts', 'a - b', 'a + b'))).ok, false);
  const t = new WorkspaceTools(root, async () => FILES, true); const no = async (c, why) => { const r = await t.run(c); assert.equal(r.ok, false, why); return r; };
  assert.ok((await t.run(edit('src/a.ts', 'return a - b;', 'return a + b; // $& $1'))).ok);
  assert.equal(rd('src/a.ts'), A, 'nothing on disk'); assert.match((await t.run(call('read_file', { path: 'src/a.ts', start_line: null, end_line: null }))).content, /a \+ b; \/\/ \$& \$1/, 'reads show the proposal, text kept literally');
  assert.match((await t.run(call('search_code', { text: 'a + b', folder: null }))).content, /src\/a\.ts:2/);
  await no(edit('src/a.ts', '= 1;', '= 2;'), 'ambiguous'); await no(edit('src/a.ts', 'nope', 'x'), 'no match'); await no(edit('src/a.ts', '', 'x'), 'empty');
  assert.ok((await t.run(edit('src/win.ts', 'two\nthree', '2\n3\n4'))).ok); assert.equal(t.changes().find((c) => c.path === 'src/win.ts').content, 'one\r\n2\r\n3\r\n4\r\n', 'keeps Windows line endings');
  await no(edit('src/key.ts', 'const n = 1;', 'const key = "[api key removed]";'), 'never writes a mask over a real secret'); await no(make('src/m.ts', 'k = "[api key removed]"'), 'nor in a new file');
  assert.ok((await t.run(edit('src/key.ts', 'n = 1', 'n = 2'))).ok); assert.ok(t.changes().find((c) => c.path === 'src/key.ts').content.includes(fake), 'the real value survives an edit beside it');
  for (const p of ['.env', '../x.ts', path.join(tmp, 'x.ts'), 'C:\\x.ts', '.git/hooks/pre-commit', '.vscode/tasks.json', '.VSCODE/settings.json', '.github/workflows/ci.yml', '.husky/pre-commit', 'node_modules/a.js', 'a/../../x.ts', ...(links ? ['linked/x.ts', 'linked/deep/x.ts'] : [])]) { await no(make(p, 'x'), `create ${p}`); await no(edit(p, '{}', 'x'), `edit ${p}`); }
  await no(make('src/a.ts', 'x'), 'exists'); await no(edit('src/latin.ts', 'c', 'd'), 'not UTF-8: editing would corrupt it');
  assert.ok((await t.run(make('src/new/sum.py', 'def sum(a, b):\n    return a + b\n'))).ok); assert.ok((await t.run(edit('src/new/sum.py', 'a + b', 'b + a'))).ok); assert.match((await t.run(call('list_files', { folder: 'src/new' }))).content, /sum\.py/);
  assert.ok((await t.run(edit('src/win.ts', '2\n3\n4', 'two\nthree'))).ok); assert.deepEqual(t.changes().map((c) => c.path).sort(), ['src/a.ts', 'src/key.ts', 'src/new/sum.py'], 'an edit put back is not a change');
  const many = new WorkspaceTools(root, async () => FILES, true); for (let i = 0; i < 20; i++) assert.ok((await many.run(make(`n/${i}.ts`, 'x'))).ok); assert.equal((await many.run(make('n/20.ts', 'x'))).ok, false, 'file limit');
  // ── A reply cut off mid-edit is retried smaller, not run
  let k = 0; const cut = await investigate({ question: 'q', history: [], tools: t, onActivity() {}, signal: new AbortController().signal, budgetMicros: 1e9, kind: 'cowork', step: async (b) => ({ ok: true, data: { model: { modelId: 'm' }, costMicros: 1, ...(k++ ? { text: 'done' } : { text: '', finishReason: 'length' }) } }) }); assert.ok(cut.ok && k === 2);

  // ── Through the panel
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: (x) => state.get(x), update: async (x, v) => { state.set(x, v); } }, secrets: { get: async () => 't', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) } };
  await require(dist + '/auth.js').initAuth(ctx); const p = require(dist + '/studio.js').registerStudio(ctx); p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  plan = [edit('src/a.ts', 'a - b', 'a + b', 'e1'), edit('src/win.ts', 'two', '2', 'e2'), make('src/new/sum.py', 'def sum(): pass\n', 'e3')];
  const clean = () => { assert.equal(rd('src/a.ts'), A); assert.equal(rd('src/win.ts'), W); assert.ok(!fs.existsSync(at('src/new/sum.py'))); };
  const go = async () => { posted.length = 0; warns = []; await p.send('fix it', false, { mode: 'cowork' }); };
  dirty = [{ isDirty: true, uri: { scheme: 'file' } }]; await go(); assert.equal(bodies.length, 0, 'unsaved files: asks to save first'); dirty = [];
  await go(); assert.equal(bodies[0].kind, 'cowork'); assert.equal(posted.find((m) => m.type === 'changes').files.length, 3); clean();
  answers = ['Skip', 'Stop']; await p.reviewChanges(); clean();
  answers = [undefined]; await p.reviewChanges(); clean(); // closing the prompt is a no
  answers = ['Apply', 'Skip', 'Apply']; await p.reviewChanges(); assert.match(rd('src/a.ts'), /a \+ b/); assert.equal(rd('src/win.ts'), W); assert.ok(fs.existsSync(at('src/new/sum.py'))); assert.equal(posted.find((m) => m.type === 'applied').left, 1);
  await p.undoChanges(); clean(); assert.equal(posted.find((m) => m.type === 'undone').count, 2);
  await go(); answers = ['Apply all']; diffs = 0; await p.reviewChanges(); assert.equal(diffs, 1); assert.equal(rd('src/win.ts'), 'one\r\n2\r\nthree\r\n');
  fs.appendFileSync(at('src/a.ts'), '// mine\n'); await p.undoChanges(); assert.match(rd('src/a.ts'), /a \+ b[\s\S]*\/\/ mine/, "undo never discards the developer's later edit"); assert.equal(rd('src/win.ts'), W); assert.ok(warns.some((x) => /src\/a\.ts/.test(x)));
  w('src/a.ts', A); await go(); w('src/a.ts', A + '// newer\n'); answers = ['Apply', 'Apply', 'Apply']; await p.reviewChanges(); assert.equal(rd('src/a.ts'), A + '// newer\n', 'a file changed since Studio read it is skipped'); assert.ok(warns.some((x) => /changed since Studio read it/.test(x)));
  await p.undoChanges(); w('src/a.ts', A); clean();
  stepFail = true; await go(); clean(); assert.ok(posted.some((m) => m.type === 'error' && /incomplete/.test(m.text)) && posted.some((m) => m.type === 'changes'), 'a task that fails midway says its changes may be incomplete');
  await p.send('look', false, { mode: 'investigate' }); assert.equal(bodies.at(-1).kind, 'investigate');
  console.log(`co-work edits: ok${links ? '' : ' (links not tested here)'}`); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
});
process.on('unhandledRejection', (e) => { console.error(e); process.exit(1); });
