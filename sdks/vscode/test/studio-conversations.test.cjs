// Studio tests with a fake VS Code and a fake Mnueron server. Run: npm run build && npm run test:studio
const Module = require('module'); const assert = require('assert/strict'); const http = require('http');
const posted = []; let titleAnswer, receive, modalAnswer; const memories = []; let remember; const runbooks = [], infos = [], errs = []; const cmds = {}; let pickIdx = 0; let lastChat = null; const panelPosted = [];
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  WorkspaceEdit: class {}, Uri: { parse: (u) => u, from: (o) => o, joinPath: (...p) => p.join('/') },
  workspace: { getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE, activeNamespace: process.env.NS })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    workspaceFolders: [{ name: 'proj' }], asRelativePath: () => 'a.ts', onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }) },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose(){} }), registerWebviewViewProvider: () => ({ dispose(){} }),
    createWebviewPanel: () => ({ webview: { options: {}, html: '', onDidReceiveMessage: (f) => { receive = f; return {}; }, postMessage: async (m) => panelPosted.push(m) }, reveal(){}, onDidDispose: () => ({}) }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), createOutputChannel: () => ({ appendLine(){}, show(){} }), withProgress: (o, f) => f(),
    showInformationMessage: async (m, o) => { infos.push(m); if (o && o.modal) { runbooks.modal = o; return modalAnswer; } }, showWarningMessage: async () => {}, showInputBox: async (o) => { runbooks.asked = o; return titleAnswer === undefined ? undefined : titleAnswer; }, showErrorMessage: async (m) => { if (!/(runbook|memory) wasn't saved/.test(m)) throw new Error('unexpected error: ' + m); errs.push(m); },
    showQuickPick: async (items) => items[pickIdx] },
  commands: { registerCommand: (id, f) => { cmds[id] = f; return { dispose(){} }; }, executeCommand: async () => {} },
  env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
const CONV = '11111111-2222-4333-8444-555555555555';
const server = http.createServer((req, res) => { let b=''; req.on('data', c => b+=c); req.on('end', () => {
  res.setHeader('content-type','application/json');
  if (req.url === '/api/studio/chat') { lastChat = JSON.parse(b); return res.end(JSON.stringify({ text: 'ok', model: { provider: 'openai', modelId: 'm' }, costMicros: 1, billing: 'byok', context: { used: 1 }, notes: [{ n: 1, kind: 'memory', source: 'memory:mnueron', preview: 'plan' }], ...(remember ? { remember } : {}), conversation_id: lastChat.conversation_id ?? CONV })); }
  if (req.url.startsWith('/api/studio/conversations?')) return res.end(JSON.stringify({ available: true, conversations: [{ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', title: 'From the web', client: 'web', updatedAt: new Date().toISOString(), messageCount: 2 }] }));
  if (req.url === '/api/studio/conversations/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee') return res.end(JSON.stringify({ conversation: { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', title: 'From the web' }, messages: [{ role: 'user', content: 'hi from web' }, { role: 'assistant', content: 'hello', model: 'gpt', costMicros: 50, billing: 'byok', notes: [{ n: 1 }] }] }));
  if (req.url === '/api/procedural' && req.method === 'POST') { const j = JSON.parse(b); if (j.title === 'Taken') { res.statusCode = 409; return res.end(JSON.stringify({ error: 'A runbook with that title already exists.' })); } runbooks.push(j); res.statusCode = 201; return res.end(JSON.stringify({ id: 'r1' })); }
  if (req.url === '/api/memories' && req.method === 'POST') { const j = JSON.parse(b); if (j.content === 'full') { res.statusCode = 402; return res.end(JSON.stringify({ error: 'memory_quota_exceeded', message: 'You have used your free memories.' })); } memories.push(j); res.statusCode = 201; return res.end(JSON.stringify({ id: 'm1' })); }
  res.statusCode = 404; res.end('{}');
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const dist = require('path').resolve(process.argv[2] || './dist'); const store = new Map([['mnueron.apiToken','mnu_t']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: () => undefined, update: async () => {} }, secrets: { get: async k => store.get(k), store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const p = require(dist + '/studio.js').registerStudio(ctx);
  p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  await p.send('first', false);
  assert.equal(lastChat.conversation_id, undefined, 'first message starts a new chat');
  assert.equal(lastChat.namespace, undefined, "no project when the active namespace is unset/default");
  assert.ok(posted.find((m) => m.type === 'assistant').notes.length === 1, 'notes passed to the panel');
  await p.send('follow up', false);
  assert.equal(lastChat.conversation_id, CONV, 'follow-ups continue the saved chat');
  p.reset();
  await p.send('fresh', false);
  assert.equal(lastChat.conversation_id, undefined, 'New starts a new chat');
  await cmds['mnueron.studio.openChat']();
  assert.ok(panelPosted.some((m) => m.type === 'user' && m.text === 'hi from web'), 'web chat loaded');
  assert.ok(panelPosted.some((m) => m.type === 'assistant' && /on your OpenAI account/.test(m.meta)));
  await p.send('continue in vscode', false);
  assert.equal(lastChat.conversation_id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.deepEqual(lastChat.messages.map((m) => m.content), ['hi from web', 'hello', 'continue in vscode'], 'history carried over');
  process.env.NS = 'default'; p.reset(); await p.send('x', false);
  assert.equal(lastChat.namespace, undefined, '"default" means all projects');
  process.env.NS = 'mnueron'; await p.send('y', false);
  assert.equal(lastChat.namespace, 'mnueron', 'the active namespace is the Studio project');
  // Save to runbook: the button's message reaches the server, once, with the text unchanged
  assert.ok(receive, 'the panel is listening');
  titleAnswer = undefined; await receive({ type: 'saveRunbook', text: 'Step one' }); assert.equal(runbooks.length, 0, 'cancel saves nothing');
  titleAnswer = ' Release '; await receive({ type: 'saveRunbook', text: 'Step one\n  two' });
  assert.deepEqual([...runbooks], [{ title: 'Release', steps: [{ description: 'Step one\n  two' }] }]); assert.ok(infos.some((m) => /saved .Release/.test(m)));
  titleAnswer = 'Taken'; await receive({ type: 'saveRunbook', text: 'x' }); assert.match(errs[0], /already exists/);
  await receive({ type: 'saveRunbook', text: '  ' }); await receive({ type: 'saveRunbook' }); assert.equal(runbooks.length, 1);
  // Save to memory: nothing without a yes, then once, in the active project
  assert.equal(lastChat.suggest_memory, true, 'asks the server for suggestions'); assert.equal(lastChat.browser_chats, true, 'browser chats are on unless the setting is off');
  remember = 'We release on Tuesdays.'; await p.send('z', false); assert.equal(panelPosted.filter((m) => m.type === 'assistant').at(-1).remember, remember); remember = undefined;
  titleAnswer = undefined; await receive({ type: 'saveMemory', text: 'We release on Tuesdays.' }); assert.equal(memories.length, 0, 'cancel saves nothing'); assert.equal(runbooks.asked.value, 'We release on Tuesdays.');
  titleAnswer = ' We release on Wednesdays. '; await receive({ type: 'saveMemory', text: 'We release on Tuesdays.' });
  assert.equal(memories.length, 1); assert.equal(memories[0].content, 'We release on Wednesdays.'); assert.equal(memories[0].namespace, 'mnueron'); assert.match(memories[0].source_ref, /^studio:[0-9a-f-]{36}$/);
  modalAnswer = undefined; await receive({ type: 'saveMemory', text: 'line one\nline two' }); assert.equal(memories.length, 1, 'closing the question saves nothing');
  modalAnswer = 'Save'; await receive({ type: 'saveMemory', text: 'line one\nline two' }); assert.equal(memories[1].content, 'line one\nline two');
  titleAnswer = 'full'; await receive({ type: 'saveMemory', text: 'x' }); assert.match(errs.at(-1), /used your free memories/);
  await receive({ type: 'saveMemory', text: '  ' }); await receive({ type: 'saveMemory' }); assert.equal(memories.length, 2);
  // Every message the panel's script sends is answered by the extension
  const fs = require('fs'), path = require('path'); const script = fs.readFileSync(path.join(__dirname, '../media/panel.js'), 'utf8'), ext = fs.readFileSync(path.join(dist, 'studio.js'), 'utf8');
  const sent = [...new Set([...script.matchAll(/post\('(\w+)'/g)].map((m) => m[1]))]; assert.ok(sent.length > 8);
  for (const t of sent) assert.ok(ext.includes(`m.type === '${t}'`), `nothing answers "${t}"`);
  console.log('vscode conversations: ok'); server.close();
});
