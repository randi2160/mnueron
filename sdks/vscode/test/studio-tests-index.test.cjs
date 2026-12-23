// Test runner + repository index (local runtime) with a fake VS Code; runTests starts real processes.
const Module = require('module'); const assert = require('assert/strict'); const path = require('path'); const os = require('os'); const fs = require('fs');
const dist = path.resolve(process.argv[2] || './dist');
const files = new Map(Object.entries({
  'src/lib/billing/invoice.ts': 'export function parseInvoice(raw: string) { return raw.split(","); }\nexport class InvoiceStore {}\n',
  'src/lib/__tests__/invoice.test.ts': 'import { parseInvoice } from "../billing/invoice";\ntest("x", () => parseInvoice("a"));\n',
  'docs/notes.md': 'parseInvoice parseInvoice parseInvoice is mentioned a lot here\n',
  'src/app/page.tsx': 'export default function Page() { return null }\n',
  '.env': 'SECRET=1\n',
  'package.json': JSON.stringify({ scripts: { test: 'node --test', 'test:unit': 'node --test src' } }),
}));
const uriOf = (p) => ({ path: p, fsPath: '/w/' + p, toString: () => 'file:///w/' + p });
let watcher = {}; const prompts = []; let modalAnswer = 'Run'; let errorAnswer = 'Ask Studio to fix'; const sent = [];
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 }, ProgressLocation: { Notification: 15 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  Uri: { parse: (u) => u, from: (o) => o, joinPath: (root, ...p) => uriOf(p.join('/')) },
  workspace: {
    isTrusted: true, workspaceFolders: [{ name: 'proj', uri: { ...uriOf(''), fsPath: process.env.TMPROOT } }],
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: 'http://127.0.0.1:1' })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    asRelativePath: (u) => (typeof u === 'string' ? u : u.path), onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }),
    findFiles: async () => [...files.keys()].map(uriOf),
    createFileSystemWatcher: () => ({ onDidChange: (f) => (watcher.change = f), onDidCreate: (f) => (watcher.create = f), onDidDelete: (f) => (watcher.del = f), dispose(){} }),
    fs: { stat: async (u) => ({ size: (files.get(u.path) ?? '').length }), readFile: async (u) => { if (!files.has(u.path)) throw new Error('ENOENT'); return new TextEncoder().encode(files.get(u.path)); } },
    textDocuments: [],
  },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose(){} }), registerWebviewViewProvider: () => ({ dispose(){} }),
    createWebviewPanel: () => ({ webview: { postMessage: async () => {}, onDidReceiveMessage: () => ({}) }, reveal(){}, onDidDispose: () => ({}) }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), createOutputChannel: () => ({ appendLine(){}, append(){}, clear(){}, show(){} }),
    withProgress: (o, f) => f({}, { onCancellationRequested: () => {} }),
    showWarningMessage: async (m, opts, ...b) => { prompts.push(m); return b.length ? modalAnswer : undefined; },
    showErrorMessage: async () => errorAnswer, showInformationMessage: async (m) => { prompts.push(m); }, showInputBox: async () => undefined, showQuickPick: async () => undefined },
  commands: { registerCommand: (id, f) => { (vscode._cmds ||= {})[id] = f; return { dispose(){} }; }, executeCommand: async () => {} },
  env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };

(async () => {
  const { detectTestCommand, failureSummary, runTests } = require(dist + '/runtime/tests.js');
  const { extractSymbols, scoreFile, RepoIndex } = require(dist + '/runtime/repo-index.js');

  // Detection.
  assert.deepEqual(detectTestCommand({ 'package.json': JSON.stringify({ scripts: { test: 'vitest', 'test:unit': 'node --test' } }) }), { command: 'npm run test:unit', label: 'test:unit (package.json)' });
  assert.equal(detectTestCommand({ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }), 'pnpm-lock.yaml': '' }).command, 'pnpm test');
  assert.equal(detectTestCommand({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }), null);
  assert.equal(detectTestCommand({ 'pyproject.toml': '[tool.pytest.ini_options]\n' }).command, 'python -m pytest -q');
  assert.equal(detectTestCommand({ 'go.mod': '' }).command, 'go test ./...');
  assert.equal(detectTestCommand({ 'Cargo.toml': '' }).command, 'cargo test');
  assert.equal(detectTestCommand({ 'package.json': '{bad json' }), null);

  // Failure summary: keeps failures, masks secrets, falls back to the tail.
  const out = ['ok 1 - adds', 'not ok 2 - parses invoices', '  AssertionError: expected 3 got 2', '    at parse (src/a.ts:10:5)', 'token=sk_live_abcdefghijklmnop', ...Array(200).fill('ok line'), '# pass 1', '# fail 1'].join('\n');
  const s = failureSummary(out);
  assert.match(s, /not ok 2 - parses invoices/); assert.match(s, /AssertionError/); assert.match(s, /# fail 1/);
  assert.ok(!s.includes('sk_live_abcdefghijklmnop')); assert.ok(s.length < 2000);
  assert.ok(failureSummary('just text\nno markers').includes('no markers'));

  // A real run: exit codes, output, timeout and cancel.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mnu-tests-'));
  const ok = await runTests('node -e "console.log(\'hi\')"', tmp);
  assert.equal(ok.exitCode, 0); assert.match(ok.output, /hi/);
  const bad = await runTests('node -e "console.error(\'not ok 1 - boom\'); process.exit(3)"', tmp);
  assert.equal(bad.exitCode, 3); assert.match(bad.output, /boom/);
  const slow = await runTests('node -e "setTimeout(() => {}, 60000)"', tmp, { timeoutMs: 300 });
  assert.equal(slow.timedOut, true); assert.ok(slow.ms < 5000);
  const ac = new AbortController(); setTimeout(() => ac.abort(), 200);
  const cancelled = await runTests('node -e "setTimeout(() => {}, 60000)"', tmp, { signal: ac.signal, timeoutMs: 30000 });
  assert.ok(cancelled.ms < 5000 && cancelled.exitCode !== 0);

  // Index: symbols, ranking, secret files skipped, watcher keeps it current.
  assert.deepEqual(extractSymbols('export async function parseInvoice() {}\nclass Store {}\ndef load_rules(x):\nfunc Handle() {}\nCREATE TABLE IF NOT EXISTS studio_messages (').sort(), ['Handle', 'Store', 'load_rules', 'parseInvoice', 'studio_messages'].sort());
  assert.ok(scoreFile({ path: 'src/lib/billing/invoice.ts', symbols: ['parseInvoice'], text: 'parseInvoice' }, ['parseInvoice']) > scoreFile({ path: 'docs/notes.md', symbols: [], text: 'parseinvoice parseinvoice parseinvoice' }, ['parseInvoice']));
  const idx = new RepoIndex();
  const hits = await idx.search(['parseInvoice']);
  assert.equal(hits[0].path, 'src/lib/billing/invoice.ts', 'the defining file first');
  assert.ok(hits.some((h) => h.path === 'src/lib/__tests__/invoice.test.ts'));
  assert.ok(!(await idx.search(['SECRET'])).some((h) => h.path === '.env'), 'secret files never indexed');
  files.set('src/lib/rules/age.ts', 'export function checkAgeRule() {}\n');
  await watcher.create(uriOf('src/lib/rules/age.ts'));
  assert.equal((await idx.search(['checkAgeRule']))[0].path, 'src/lib/rules/age.ts', 'new files are indexed');
  watcher.del(uriOf('src/lib/rules/age.ts'));
  assert.equal((await idx.search(['checkAgeRule'])).length, 0, 'deleted files leave the index');

  // Workspace code uses the index.
  const { gatherWorkspaceContext } = require(dist + '/runtime/context.js');
  const wc = await gatherWorkspaceContext('fix parseInvoice', undefined, idx);
  assert.equal(wc.files[0], 'src/lib/billing/invoice.ts');

  // The Run tests command: confirm → run → failures → Debug.
  process.env.TMPROOT = tmp;
  vscode.workspace.workspaceFolders[0].uri.fsPath = tmp;
  files.set('package.json', JSON.stringify({ scripts: { test: 'node -e "console.error(\'not ok 1 - parses invoices\'); process.exit(1)"' } }));
  fs.writeFileSync(path.join(tmp, 'package.json'), files.get('package.json'));
  const store = new Map([['mnueron.apiToken', 't']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: () => undefined, update: async () => {} }, secrets: { get: async (k) => store.get(k), store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const provider = require(dist + '/studio.js').registerStudio(ctx);
  provider.send = async (text, sel, opts) => { sent.push({ text, opts }); };
  await vscode._cmds['mnueron.studio.runTests']();
  assert.ok(prompts.some((p) => /^Run "npm test" in proj\?$/.test(p)), 'asked before running, with the exact command');
  assert.equal(sent.length, 1); assert.equal(sent[0].opts.mode, 'debug');
  assert.match(sent[0].text, /These tests failed when I ran `npm test`/); assert.match(sent[0].text, /not ok 1 - parses invoices/);
  // Declining runs nothing.
  modalAnswer = undefined; sent.length = 0;
  await vscode._cmds['mnueron.studio.runTests']();
  assert.equal(sent.length, 0);
  // Untrusted workspace: refused before asking.
  vscode.workspace.isTrusted = false; prompts.length = 0; modalAnswer = 'Run';
  await vscode._cmds['mnueron.studio.runTests']();
  assert.ok(prompts.some((p) => /trust this workspace/.test(p)) && sent.length === 0);
  idx.dispose();
  console.log('test runner + repository index: ok');
})().catch((e) => { console.error(e); process.exit(1); });
