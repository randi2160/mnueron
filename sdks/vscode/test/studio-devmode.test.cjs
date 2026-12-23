// Studio tests with a fake VS Code and a fake Mnueron server. Run: npm run build && npm run test:studio
const Module = require('module'); const assert = require('assert/strict'); const http = require('http');
const posted = []; const panelPosted = []; let diffCall = null; let infoAnswer = 'Apply'; const applied = [];
let docText = 'const a = 1;\nfunction add(a,b){ return a-b }\nexport {}\n';
const selStart = 13, selEnd = 13 + 'function add(a,b){ return a-b }'.length;
const doc = { uri: { fsPath: '/w/src/math.ts', toString: () => 'file:///w/src/math.ts' }, languageId: 'typescript', getText: (r) => r ? docText.slice(r.s, r.e) : docText, offsetAt: (p) => p };
const range = { s: selStart, e: selEnd, start: selStart, end: selEnd, isEmpty: false, active: selStart };
const editor = { document: doc, selection: range };
const cmds = {}; let contentProvider = null;
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  WorkspaceEdit: class { constructor(){ this.ops = []; } replace(u, r, t){ this.ops.push({ u, r, t }); } },
  Uri: { parse: (u) => u, from: (o) => o, joinPath: (...p) => p.join('/') },
  workspace: {
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    workspaceFolders: [{ name: 'proj' }], asRelativePath: () => 'src/math.ts', onDidChangeConfiguration: () => ({ dispose(){} }),
    registerTextDocumentContentProvider: (sch, p) => { contentProvider = p; return { dispose(){} }; },
    openTextDocument: async () => doc,
    applyEdit: async (e) => { for (const o of e.ops) { docText = docText.slice(0, o.r.s) + o.t + docText.slice(o.r.e); applied.push(o.t); } return true; },
  },
  window: {
    activeTextEditor: editor,
    onDidChangeActiveTextEditor: () => ({ dispose(){} }),
    registerWebviewViewProvider: () => ({ dispose(){} }),
    createWebviewPanel: () => ({ webview: { options: {}, html: '', onDidReceiveMessage: () => ({}), postMessage: async (m) => panelPosted.push(m) }, reveal(){}, onDidDispose: () => ({}) }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }),
    createOutputChannel: () => ({ appendLine(){}, show(){} }), withProgress: (o, f) => f(),
    showInformationMessage: async () => infoAnswer, showWarningMessage: async () => {}, showErrorMessage: async () => {},
    showTextDocument: async () => {}, showInputBox: async () => 'q', showQuickPick: async () => undefined,
  },
  commands: { registerCommand: (id, f) => { cmds[id] = f; return { dispose(){} }; }, executeCommand: async (id, l, r) => { if (id === 'vscode.diff') diffCall = { l, r }; } },
  env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
let last;
const server = http.createServer((req, res) => { let b=''; req.on('data', c => b+=c); req.on('end', () => {
  last = JSON.parse(b); res.setHeader('content-type','application/json');
  res.end(JSON.stringify({ text: 'Fixed:\n\n```ts\nfunction add(a,b){ return a+b }\n```', model: { provider: 'openai', modelId: 'm' }, costMicros: 10, billing: 'byok', context: { used: 1 } }));
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const dist = require('path').resolve(process.argv[2] || './dist');
  const store = new Map([['mnueron.apiToken','mnu_t']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: () => undefined, update: async () => {} }, secrets: { get: async k => store.get(k), store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const { registerStudio } = require(dist + '/studio.js');
  const p = registerStudio(ctx);
  // focus moves to the panel: no active editor, but the last editor is remembered
  vscode.window.activeTextEditor = undefined;
  await cmds['mnueron.studio.fix']();
  assert.match(last.messages[0].content, /^Find and fix bugs/); assert.equal(last.task, 'code');
  assert.match(last.messages[0].content, /return a-b/);
  const ans = panelPosted.find(m => m.type === 'assistant'); assert.ok(ans, 'answer shown in the full panel'); assert.match(ans.html, /data-act="apply"/);
  // Apply: diff first, then replace exactly the selection
  await p.apply('function add(a,b){ return a+b }');
  assert.ok(diffCall, 'diff shown'); assert.match(contentProvider.provideTextDocumentContent(diffCall.r) || 'gone', /gone|a\+b/);
  assert.equal(docText, 'const a = 1;\nfunction add(a,b){ return a+b }\nexport {}\n');
  // Discard leaves the file alone
  docText = 'const a = 1;\nfunction add(a,b){ return a-b }\nexport {}\n';
  await cmds['mnueron.studio.fix'](); infoAnswer = 'Discard';
  await p.apply('XXX'); assert.ok(!docText.includes('XXX'));
  // File changed during review: refuse
  infoAnswer = 'Apply';
  const realGet = doc.getText; let calls = 0;
  doc.getText = (r) => { calls++; return calls > 1 && !r ? docText + '// edited' : realGet(r); };
  await p.apply('YYY'); assert.ok(!docText.includes('YYY'), 'not applied over user edits');
  console.log('developer mode: ok'); server.close();
});
