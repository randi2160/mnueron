// Streaming answers in the Studio panel: SSE parsing, progress, live text, Stop, and JSON fallback.
const Module = require('module'); const assert = require('assert/strict'); const http = require('http'); const path = require('path');
const dist = path.resolve(process.argv[2] || './dist');
const posted = [];
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  Uri: { parse: (u) => u, from: (o) => o, joinPath: (...p) => p.join('/') },
  workspace: { isTrusted: false, workspaceFolders: [{ name: 'proj', uri: {} }], getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    asRelativePath: () => 'a', onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }), createFileSystemWatcher: () => ({ onDidChange(){}, onDidCreate(){}, onDidDelete(){}, dispose(){} }), findFiles: async () => [] },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose(){} }), registerWebviewViewProvider: () => ({ dispose(){} }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), createOutputChannel: () => ({ appendLine(){}, append(){}, clear(){}, show(){} }), withProgress: (o, f) => f(),
    showErrorMessage: async () => {}, showWarningMessage: async () => {}, showInformationMessage: async () => {} },
  commands: { registerCommand: () => ({ dispose(){} }), executeCommand: async () => {} }, env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
let mode = 'sse'; let lastBody;
const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', async () => {
  lastBody = JSON.parse(b);
  const final = { text: 'Deploy with **npm run deploy**.', model: { provider: 'openai', modelId: 'gpt-x' }, costMicros: 12, billing: 'byok', context: { used: 2 }, notes: [], conversation_id: null };
  if (mode === 'json') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(final)); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (e, d) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
  ev('status', { type: 'status', stage: 'context', notes: 2 });
  ev('ping', {});
  ev('status', { type: 'status', stage: 'model', model: 'openai/gpt-x' });
  if (mode === 'slow') { ev('delta', { type: 'delta', text: 'Deploy ' }); return; } // never finishes
  // Split a frame across writes to test buffering.
  res.write('event: delta\ndata: {"type":"delta","te'); await new Promise((r) => setTimeout(r, 20)); res.write('xt":"Deploy with "}\n\n');
  ev('delta', { type: 'delta', text: '**npm run deploy**.' });
  if (mode === 'error') { ev('error', { status: 409, error: 'No model can take this request right now.', why: ['x: y'] }); return res.end(); }
  ev('done', { status: 200, ...final });
  res.end();
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const store = new Map([['mnueron.apiToken', 't']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: () => undefined, update: async () => {} }, secrets: { get: async (k) => store.get(k), store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const p = require(dist + '/studio.js').registerStudio(ctx);
  p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  await p.send('how do we deploy?', false);
  assert.equal(lastBody.stream, true, 'asks for a stream');
  assert.deepEqual(posted.filter((m) => m.type === 'progress').map((m) => m.text), ['Searched memory: 2 notes…', 'Writing with openai/gpt-x…']);
  assert.equal(posted.filter((m) => m.type === 'live').map((m) => m.text).join(''), 'Deploy with **npm run deploy**.', 'live text, including a frame split across writes');
  const a = posted.find((m) => m.type === 'assistant'); assert.match(a.html, /<strong>npm run deploy<\/strong>/); assert.match(a.meta, /on your OpenAI account/);
  assert.ok(posted.indexOf(a) > posted.findIndex((m) => m.type === 'live'), 'final answer after the live text');
  // Screenshots: sent with the newest message only; bad items filtered.
  const { cleanImages } = require(dist + '/studio.js');
  assert.deepEqual(cleanImages([{ mime: 'image/png', data: 'iVBORw0KGgo=' }, { mime: 'image/svg+xml', data: 'x' }, { mime: 'image/png', data: 'bad data!' }, null]).length, 1);
  posted.length = 0;
  await p.send('what is wrong in this screenshot?', false, { images: [{ mime: 'image/png', data: 'iVBORw0KGgo=' }] });
  assert.equal(lastBody.messages.at(-1).images.length, 1);
  assert.ok(lastBody.messages.slice(0, -1).every((m) => !m.images), 'earlier messages carry no images');
  assert.ok(posted.some((m) => m.type === 'user' && m.images === 1));
  await p.send('and now?', false);
  assert.ok(lastBody.messages.every((m) => !m.images), 'images are not resent');

  // Error event: shown, history rolled back.
  mode = 'error'; posted.length = 0;
  await p.send('again', false);
  assert.ok(posted.some((m) => m.type === 'error' && /No model can take/.test(m.text) && /Why: x: y/.test(m.text)));
  // Server that doesn't stream: JSON fallback still works.
  mode = 'json'; posted.length = 0;
  await p.send('plain', false);
  assert.ok(posted.some((m) => m.type === 'assistant'));
  // Stop: aborts an answer that would never finish.
  mode = 'slow'; posted.length = 0;
  const sending = p.send('slow one', false);
  await new Promise((r) => setTimeout(r, 150));
  p.abort.abort();
  await sending;
  assert.ok(posted.some((m) => m.type === 'live' && m.text === 'Deploy '));
  assert.ok(posted.some((m) => m.type === 'error' && /Stopped/.test(m.text)), 'stopped cleanly');
  assert.ok(posted.some((m) => m.type === 'busy' && m.on === false), 'ready for the next question');
  console.log('streaming answers: ok'); server.close(); process.exit(0);
});
