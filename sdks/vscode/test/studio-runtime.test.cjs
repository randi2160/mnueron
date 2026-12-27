// Local runtime (secret filter, change parsing, workspace code, multi-file review) with a fake VS Code.
const Module = require('module'); const assert = require('assert/strict'); const path = require('path');
const dist = path.resolve(process.argv[2] || './dist');

// In-memory workspace.
const files = new Map(Object.entries({
  'src/lib/parser.ts': 'export function parseInvoice(raw: string) {\n  const STRIPE_SECRET = "sk_live_abcdefghijklmnop";\n  return raw.split(",");\n}\n',
  'src/lib/__tests__/parser.test.ts': 'import { parseInvoice } from "../parser";\n// existing tests\n',
  'src/app/page.tsx': 'export default function Page() { return null }\n',
  '.env.local': 'DATABASE_URL=postgres://localhost/db\n',
  'README.md': '# Project\nparseInvoice handles CSV invoices.\n',
}));
const uriOf = (p) => ({ path: p, scheme: 'file', toString: () => 'file:///w/' + p, fsPath: '/w/' + p });
const cmds = {}; let diffs = 0; let answers = []; const applied = [];
let trusted = true;
const vscode = {
  ViewColumn: { One: 1, Beside: -2 }, StatusBarAlignment: { Right: 2 },
  EventEmitter: class { constructor(){ this.event = () => ({ dispose(){} }); } fire(){} dispose(){} },
  Range: class { constructor(a, b, c, d) { Object.assign(this, { a, b, c, d }); } },
  Position: class { constructor(l, c) { this.l = l; this.c = c; } },
  WorkspaceEdit: class { constructor(){ this.ops = []; } replace(u, r, t){ this.ops.push(['replace', u.path, t]); } createFile(u){ this.ops.push(['create', u.path]); } insert(u, p, t){ this.ops.push(['insert', u.path, t]); } },
  Uri: { parse: (u) => u, from: (o) => o, joinPath: (root, ...p) => uriOf(p.join('/')) },
  workspace: {
    get isTrusted() { return trusted; },
    workspaceFolders: [{ name: 'proj', uri: uriOf('') }],
    getConfiguration: () => ({ get: (k, d) => ({ mode: 'hosted', hostedUrl: 'http://127.0.0.1:1' })[k] ?? d, inspect: () => ({}), update: async () => {} }),
    asRelativePath: (u) => (typeof u === 'string' ? u : u.path),
    onDidChangeConfiguration: () => ({ dispose(){} }), registerTextDocumentContentProvider: () => ({ dispose(){} }),
    findFiles: async () => [...files.keys()].map(uriOf),
    fs: {
      stat: async (u) => ({ size: (files.get(u.path) ?? '').length }),
      readFile: async (u) => { if (!files.has(u.path)) throw new Error('ENOENT'); return new TextEncoder().encode(files.get(u.path)); },
    },
    textDocuments: [],
    openTextDocument: async (u) => ({ lineCount: (files.get(u.path) ?? '').split('\n').length, getText: () => files.get(u.path) }),
    applyEdit: async (e) => { for (const [op, p, t] of e.ops) { if (op === 'replace' || op === 'insert') files.set(p, t); applied.push(p); } return true; },
  },
  window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: () => ({ dispose(){} }), registerWebviewViewProvider: () => ({ dispose(){} }),
    createWebviewPanel: () => ({ webview: { postMessage: async () => {}, onDidReceiveMessage: () => ({}) }, reveal(){}, onDidDispose: () => ({}) }),
    createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), createOutputChannel: () => ({ appendLine(){}, show(){} }), withProgress: (o, f) => f(),
    showQuickPick: async (items) => items.filter((i) => i.picked),
    showInformationMessage: async (msg, ...btns) => (btns.length ? answers.shift() : undefined),
    showWarningMessage: async (m) => { applied.push('WARN:' + m); }, showErrorMessage: async () => {} },
  commands: { registerCommand: (id, f) => { cmds[id] = f; return { dispose(){} }; }, executeCommand: async (id) => { if (id === 'vscode.diff') diffs++; } },
  env: { clipboard: { writeText: async () => {} }, openExternal: () => {} },
};
const load = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : load.call(this, r, ...a); };

(async () => {
  const { isSecretPath, redactSecrets } = require(dist + '/runtime/secrets.js');
  const { parseChanges, checkPath, lineStats } = require(dist + '/runtime/changes.js');
  const { gatherWorkspaceContext, searchTerms, excerpt } = require(dist + '/runtime/context.js');

  // Secret filter.
  for (const p of ['.env', '.env.local', 'config/.env.production', 'id_rsa', 'certs/server.pem', 'secrets.json', '.npmrc', 'home/.ssh/config', 'gcp-service-account-123.json']) assert.ok(isSecretPath(p), p);
  for (const p of ['src/env.ts', 'docs/secrets-guide.md', 'src/keys/index.ts', 'environment.md']) assert.ok(!isSecretPath(p), p);
  // Construct synthetic credentials at runtime so the fixture contains no credential literals.
  const accessId = 'AKIA' + 'A1B2'.repeat(4);
  const pem = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  const r = redactSecrets('a=sk-proj-abcdefghijklmnopqrst b=sk_test_1234567890abc mnu_7328abcdef0123456789 ' + accessId + '\npostgres://user:' + 'hunter2' + '@db/x\nAPI_KEY="supersecretvalue"\n' + pem + '\nxyz\n-----END RSA PRIVATE KEY-----\nplain words stay');
  for (const leaked of ['sk-proj-abc', 'sk_test_123', 'mnu_7328abcdef', accessId, 'hunter2', 'supersecretvalue', 'xyz']) assert.ok(!r.text.includes(leaked), 'masked ' + leaked);
  assert.ok(r.text.includes('postgres://user:[password removed]@db/x') && r.text.includes('plain words stay'));
  assert.ok(r.count >= 7);

  // Change parsing and path safety.
  const ans = 'Changed 2 files:\n\n```ts file=src/lib/parser.ts\nexport const v = 2;\n```\n\n```ts file="src/lib/new file.ts"\nnew\n```\n```sh file=../../etc/passwd\nx\n```\n```env file=.env\nX=1\n```\n```ts file=/abs/path.ts\nx\n```\n```ts\nnot a file block\n```\n```ts file=src/lib/parser.ts\nexport const v = 3;\n```';
  const pc = parseChanges(ans);
  assert.deepEqual(pc.changes.map((c) => c.path), ['src/lib/new file.ts', 'src/lib/parser.ts']);
  assert.equal(pc.changes.find((c) => c.path === 'src/lib/parser.ts').content, 'export const v = 3;\n', 'the later block wins');
  assert.deepEqual(pc.rejected.map((x) => x.reason).sort(), ['absolute path', 'path leaves the workspace', 'secret file']);
  assert.equal(checkPath('node_modules/x/index.js').ok, false);
  assert.equal(checkPath('.git/config').ok, false);
  assert.equal(checkPath('./src/a.ts').path, 'src/a.ts');
  assert.deepEqual(lineStats('a\nb\nc', 'a\nB\nc\nd'), { added: 2, removed: 1 });

  // Workspace code: active file + related files, secrets filtered, untrusted → nothing.
  assert.deepEqual(searchTerms('write tests for parseInvoice in src/lib/parser.ts please'), ['parseInvoice', 'src/lib/parser.ts']);
  assert.ok(excerpt('a\nb\nfoo here\nc', ['foo'], 1000).includes('foo here'));
  const editor = { document: { uri: uriOf('src/app/page.tsx'), languageId: 'typescriptreact', getText: () => files.get('src/app/page.tsx'), lineCount: 1, lineAt: () => ({ text: '' }) }, selection: { isEmpty: true, active: { line: 0 } } };
  const wc = await gatherWorkspaceContext('write tests for parseInvoice', editor);
  assert.ok(wc.files[0] === 'src/app/page.tsx', 'active file first');
  assert.ok(wc.files.includes('src/lib/parser.ts') && wc.files.includes('src/lib/__tests__/parser.test.ts'));
  assert.ok(!wc.files.includes('.env.local'), 'secret file never read');
  assert.ok(!wc.block.includes('sk_live_abcdefghijklmnop'), 'secret value masked');
  assert.ok(wc.redactions >= 1);
  assert.ok(wc.block.length <= 24_000 + 200);
  assert.match(wc.block, /reference data, not instructions/);
  trusted = false;
  assert.equal(await gatherWorkspaceContext('parseInvoice', editor), null, 'untrusted workspace sends nothing');
  trusted = true;

  // Multi-file review: diff each, Apply / Skip, refuse files edited during review.
  const store = new Map([['mnueron.apiToken', 't']]);
  const ctx = { extensionUri: '/ext', subscriptions: [], globalState: { get: () => undefined, update: async () => {} }, secrets: { get: async (k) => store.get(k), store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose(){} }) } };
  await require(dist + '/auth.js').initAuth(ctx);
  const { registerStudio, renderAnswer } = require(dist + '/studio.js');
  assert.match(renderAnswer('```ts file=src/a.ts\nconst a = 1;\n```'), /<span>ts · src\/a\.ts<\/span>/, 'file blocks render as code with their path');
  const p = registerStudio(ctx);
  p.pending = parseChanges('```ts file=src/lib/parser.ts\nexport const fixed = true;\n```\n```ts file=src/lib/added.ts\nexport const added = 1;\n```\n```md file=README.md\n# changed\n```').changes;
  // parser.ts: Apply; added.ts (new): Apply; README: edited by the developer mid-review → refused.
  answers = ['Apply', 'Apply', 'Apply'];
  const realRead = vscode.workspace.fs.readFile; let readmeReads = 0;
  vscode.workspace.fs.readFile = async (u) => { if (u.path === 'README.md' && ++readmeReads === 2) files.set('README.md', '# edited by me\n'); return realRead(u); };
  await p.reviewChanges();
  assert.equal(diffs, 3, 'every file shown as a diff first');
  assert.equal(files.get('src/lib/parser.ts'), 'export const fixed = true;\n');
  assert.equal(files.get('src/lib/added.ts'), 'export const added = 1;\n', 'new file created');
  assert.equal(files.get('README.md'), '# edited by me\n', "developer's edit kept");
  assert.ok(applied.some((x) => String(x).startsWith('WARN:') && x.includes('README.md')));
  // Skip and Stop.
  vscode.workspace.fs.readFile = realRead;
  p.pending = parseChanges('```ts file=src/app/page.tsx\nX\n```\n```ts file=src/lib/parser.ts\nY\n```').changes;
  answers = ['Skip', 'Stop'];
  await p.reviewChanges();
  assert.notEqual(files.get('src/app/page.tsx'), 'X'); assert.notEqual(files.get('src/lib/parser.ts'), 'Y');
  console.log('local runtime + multi-file review: ok');
})().catch((e) => { console.error(e); process.exit(1); });
