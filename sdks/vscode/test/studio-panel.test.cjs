// Studio tests with a fake VS Code and a fake Mnueron server. Run: npm run build && npm run test:studio
const Module = require('module'); const assert = require('assert/strict'); const http = require('http');
const posted = []; let quickPickItems = null; const globalState = new Map(); const infos = [];
let editorSel = 'function add(a,b){ return a+b }';
const vscode = {
  EventEmitter: class { constructor(){ this.l=[]; this.event=(f)=>{this.l.push(f); return {dispose(){}}}; } fire(){ this.l.forEach(f=>f()); } dispose(){} },
  StatusBarAlignment: { Right: 2 },
  workspace: { getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d }), workspaceFolders: [{ name: 'ai-boilerplate-pro' }], asRelativePath: () => 'src/math.ts', onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }) },
  window: {
    activeTextEditor: { selection: { isEmpty: false, active: 0 }, document: { getText: () => editorSel, languageId: 'typescript', uri: {} }, edit: async (f) => { f({ insert: (p, t) => infos.push('insert:' + t), replace: (s, t) => infos.push('replace:' + t) }); return true; } },
    registerWebviewViewProvider: () => ({ dispose(){} }), onDidChangeActiveTextEditor: () => ({ dispose(){} }),
    createOutputChannel: () => ({ appendLine(){}, show(){} }), withProgress: (o, f) => f(), createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){}, text: '' }),
    showQuickPick: async (items) => { quickPickItems = items; return items[1]; },
    showErrorMessage: async (m) => { infos.push('ERR ' + m); }, showWarningMessage: async (m) => { infos.push('WARN ' + m); }, showInformationMessage: async (m) => { infos.push(m); },
  },
  commands: { registerCommand: (id, f) => { vscode._cmds[id] = f; return { dispose(){} }; }, executeCommand: () => {} },
  env: { clipboard: { writeText: async () => {} }, openExternal: () => {} }, Uri: { parse: (u) => u }, _cmds: {},
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
let lastBody = null;
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
    assert.equal(req.headers.authorization, 'Bearer mnu_test');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/studio/chat') {
      lastBody = JSON.parse(b);
      if (lastBody.messages.at(-1).content.startsWith('fail')) { res.statusCode = 409; return res.end(JSON.stringify({ error: 'No model can take this request right now.', why: ['openai/gpt-x: legal_not_approved'] })); }
      return res.end(JSON.stringify({ text: 'Here:\n\n```ts\nconst x = 1 < 2;\n```', model: { provider: 'openai', modelId: 'gpt-6.1-terra' }, costMicros: 1234, billing: 'byok', context: { used: 3 } }));
    }
    if (req.url === '/api/studio/models') return res.end(JSON.stringify({ mode: 'own_key', autoRouting: true, models: [{ provider: 'openai', modelId: 'gpt-6.1-terra', tier: 'balanced', priceInPerMTok: 1, priceOutPerMTok: 5 }] }));
    if (req.url === '/api/studio/usage') return res.end(JSON.stringify({ period: { end: '2026-12-31' }, totals: { spentMicros: 0, budgetMicros: 5000000, usedPct: 0, byokRequests: 2, byokCostMicros: 3200 } }));
    res.statusCode = 404; res.end('{}');
  });
});
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const dist = require('path').resolve(process.argv[2] || './dist');
  const auth = require(dist + '/auth.js');
  const store = new Map([['mnueron.apiToken', 'mnu_test']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: (k) => globalState.get(k), update: async (k, v) => globalState.set(k, v) }, secrets: { get: async (k) => store.get(k), store: async (k, v) => store.set(k, v), delete: async (k) => store.delete(k), onDidChange: () => ({ dispose(){} }) } };
  vscode.workspace.getConfiguration = ((orig) => () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }))();
  await auth.initAuth(ctx);
  const { registerStudio, renderAnswer } = require(dist + '/studio.js');
  // render safety
  const h = renderAnswer('Use **this**:\n\n```ts\nconst a = 1 < 2;\n```\nThen `run` it.\n\n<script>alert(1)</script>');
  assert.match(h, /<strong>this<\/strong>/); assert.match(h, /const a = 1 &lt; 2;/); assert.ok(!h.includes('<script>'));
  const p = registerStudio(ctx);
  p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  await p.send('Explain this function', true);
  assert.equal(lastBody.client, 'vscode'); assert.equal(lastBody.task, 'code'); assert.equal(lastBody.repository, 'ai-boilerplate-pro');
  assert.match(lastBody.messages[0].content, /Selected code from src\/math.ts \(typescript\):\n```typescript\nfunction add/);
  const a = posted.find((m) => m.type === 'assistant'); assert.match(a.html, /class="code"/); assert.match(a.meta, /on your OpenAI account · 3 notes/);
  await p.send('fail please', false);
  const e = posted.find((m) => m.type === 'error'); assert.match(e.text, /Why: openai\/gpt-x: legal_not_approved/);
  assert.equal(p.history.length, 2, 'failed message removed from history');
  await vscode._cmds['mnueron.studio.pickModel']();
  assert.equal(quickPickItems[0].label, 'Auto'); assert.equal(globalState.get('mnueron.studio.model'), 'gpt-6.1-terra');
  await p.send('again', false); assert.equal(lastBody.model, 'gpt-6.1-terra');
  await vscode._cmds['mnueron.studio.usage'](); assert.ok(infos.some((m) => /2 on your own key/.test(m)));
  p.reset(); assert.equal(p.history.length, 0);
  console.log('vscode studio: ok'); server.close();
});
