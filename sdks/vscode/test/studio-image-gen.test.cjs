// Image mode in the Studio panel: request, picture, Save, errors, Stop, and no code leaving the machine.
const Module = require('module'); const assert = require('assert/strict'); const http = require('http'); const path = require('path');
const dist = path.resolve(process.argv[2] || './dist');
const posted = []; const written = []; const commands = {}; const state = new Map([['mnueron.studio.mode', 'image']]);
const secretDoc = { uri: {}, languageId: 'js', getText: () => 'SECRET_CODE' };
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  Uri: { parse: (u) => u, from: (o) => o, joinPath: (...p) => p.join('/') },
  workspace: { isTrusted: true, workspaceFolders: [{ name: 'proj', uri: '/proj' }], fs: { writeFile: async (u, b) => { written.push([u, b]); } },
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: process.env.BASE })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    asRelativePath: () => 'a.js', onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }), createFileSystemWatcher: () => ({ onDidChange(){}, onDidCreate(){}, onDidDelete(){}, dispose(){} }), findFiles: async () => [] },
  window: { activeTextEditor: { document: secretDoc, selection: { isEmpty: false } }, onDidChangeActiveTextEditor: () => ({ dispose(){} }), registerWebviewViewProvider: () => ({ dispose(){} }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), createOutputChannel: () => ({ appendLine(){}, append(){}, clear(){}, show(){} }), withProgress: (o, f) => f(),
    showSaveDialog: async (o) => o.defaultUri, showErrorMessage: async () => {}, showWarningMessage: async () => {}, showInformationMessage: async () => {} },
  commands: { registerCommand: (id, f) => { commands[id] = f; return { dispose(){} }; }, executeCommand: async () => {} }, env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };
let mode = 'ok'; let last; let raw = '';
const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
  raw = b; last = { url: req.url, body: JSON.parse(b) };
  if (mode === 'slow') return;
  res.setHeader('content-type', 'application/json');
  if (mode === 'error') { res.statusCode = 402; return res.end(JSON.stringify({ error: 'Your OpenAI account has no credit left.', reason: 'byok_no_credit' })); }
  res.end(JSON.stringify({ image: { mime: mode === 'bad' ? 'image/svg+xml' : 'image/jpeg', data: '/9j/4AAQSkZJRg==' }, text: '[Image generated]', model: { provider: 'openai', modelId: 'img' }, costMicros: 24720, conversation_id: '11111111-1111-4111-8111-111111111111' }));
}); });
server.listen(0, async () => {
  process.env.BASE = `http://127.0.0.1:${server.address().port}`;
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v); } }, secrets: { get: async () => 't', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const p = require(dist + '/studio.js').registerStudio(ctx);
  p.view = { webview: { postMessage: async (m) => posted.push(m) } };
  await p.send(' a red bicycle ', true, { size: '1536x1024', quality: 'low' });
  assert.equal(last.url, '/api/studio/images');
  assert.deepEqual([last.body.prompt, last.body.size, last.body.quality, last.body.client], ['a red bicycle', '1536x1024', 'low', 'vscode']);
  assert.ok(!raw.includes('SECRET_CODE'), 'no code or selection is sent, even with Include selection ticked');
  const img = posted.find((m) => m.type === 'image');
  assert.equal(img.src, 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='); assert.match(img.meta, /\$0\.02 on your OpenAI account/);
  await p.saveImage(img.id);
  assert.equal(written[0][0], '/proj/a-red-bicycle.jpg'); assert.equal(written[0][1].toString('base64'), '/9j/4AAQSkZJRg==');
  // Bad options fall back; the chat continues in the same saved conversation.
  await p.send('again', false, { size: 'huge', quality: 'max' });
  assert.deepEqual([last.body.size, last.body.quality, last.body.conversation_id], ['1024x1024', 'medium', '11111111-1111-4111-8111-111111111111']);
  // Attached screenshots are refused before anything is sent.
  last = null; posted.length = 0;
  await p.send('edit this', false, { images: [{ mime: 'image/png', data: 'iVBORw0KGgo=' }] });
  assert.equal(last, null); assert.ok(posted.some((m) => m.type === 'error' && /text only/.test(m.text)));
  for (const [m, re] of [['error', /no credit/], ['bad', /usable image/]]) { mode = m; posted.length = 0; await p.send('x', false); assert.ok(posted.some((e) => e.type === 'error' && re.test(e.text))); assert.ok(!posted.some((e) => e.type === 'image')); }
  mode = 'slow'; posted.length = 0; const s = p.send('slow', false); await new Promise((r) => setTimeout(r, 100)); p.abort.abort(); await s;
  assert.ok(posted.some((e) => e.type === 'error' && /may still bill/.test(e.text))); assert.ok(posted.some((e) => e.type === 'busy' && e.on === false));
  assert.equal(typeof commands['mnueron.studio.image'], 'function');
  // The panel's own script must parse.
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(p.html())[1]; new Function(script);
  console.log('image mode: ok'); server.close(); process.exit(0);
});
