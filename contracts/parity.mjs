// Which SDK has which call, read from the SDK sources: a call counts when the
// client uses that operation. Writes docs/sdk/SDK_FEATURE_PARITY_MATRIX.md.
//   node parity.mjs          write it        node parity.mjs --check   fail if it is out of date
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { load } from './spec.mjs';

const P = (s) => s[0].toUpperCase() + s.slice(1);
const src = (...f) => f.map((x) => readFileSync(new URL(`../sdks/${x}`, import.meta.url), 'utf8')).join('\n');
const SDKS = {
  Python: [src('python/mnueron/_sync.py', 'python/mnueron/_core.py'), (id) => `"${id}"`],
  TypeScript: [src('typescript/src/index.ts'), (id) => `OPERATIONS.${id}`],
  '.NET': [src('csharp/MnueronClient.cs'), (id) => `Operations.${P(id)}`],
  Java: [src('java/src/main/java/com/mnueron/MnueronClient.java'), (id) => `Operation.${id.replace(/([A-Z])/g, '_$1').toUpperCase()}`],
  Go: [src('go/client.go'), (id) => `op${P(id)}`],
};
const { version, operations } = load();
const has = (sdk, id) => { const [text, name] = SDKS[sdk]; return new RegExp(`${name(id).replace(/[.]/g, '\\.')}(?![A-Za-z_])`).test(text); };
const names = Object.keys(SDKS);
const docs = operations.filter((o) => /Docs?$/.test(o.id));
const rows = operations.filter((o) => !docs.includes(o));
const missing = rows.flatMap((o) => names.filter((n) => !has(n, o.id)).map((n) => `${n}: ${o.id}`));

const text = `# SDK feature parity

Written by \`contracts/parity.mjs\` from the SDK sources and \`openapi.yaml\` ${version}. Don't edit it by hand: CI checks it.

"Yes" means the SDK has the call. Every SDK also passes the same fixtures (\`contracts/fixtures/conformance.json\`), so it sends the same request and reads the same answer.

| Call | Hosted | Self-hosted | Local | ${names.join(' | ')} |
| --- | --- | --- | --- | ${names.map(() => '---').join(' | ')} |
${rows.map((o) => `| \`${o.id}\` (${o.method} ${o.path}) | ${['hosted', 'self-hosted', 'local'].map((s) => (o.servers.includes(s) ? 'yes' : '–')).join(' | ')} | ${names.map((n) => (has(n, o.id) ? 'yes' : '**no**')).join(' | ')} |`).join('\n')}

\`searchMemories\` is left out on purpose: each SDK's search uses \`listMemories\` with \`q\`, or \`bulkSearch\` when it filters on metadata, and those two give the same answer on every server.

Only in the API, on self-hosted servers: ${docs.map((o) => `\`${o.id}\``).join(', ')}.

## How each SDK behaves

| | Python | TypeScript | .NET | Java | Go |
| --- | --- | --- | --- | --- | --- |
| Status | beta | beta | beta | experimental | experimental |
| Async | yes (\`AsyncMnueron\`) | yes | yes | no, use virtual threads | goroutines |
| Cancel a call | asyncio | \`AbortSignal\` | \`CancellationToken\` | interrupt the thread | \`context\` |
| Retries: reads after a failure, anything after 429 | yes | yes | yes | yes | yes |
| Waits for \`Retry-After\` | yes | yes | yes | yes | yes |
| All pages | \`list_all\` | \`listAll\` | \`ListAllAsync\` | \`listAll\` | \`ListAll\` |
| Checks the user filter again on this side | yes | yes | yes | yes | yes |
| Webhook signature check | yes | yes | yes | yes | yes |
| Logs without token or text | \`logging\` "mnueron" | \`onRequest\` | your \`HttpClient\` | System.Logger | \`WithRequestHook\` |

## Not in the public API, so in no SDK

Team, member and role management, retention settings, audit log, usage and cost figures, meetings and decisions, memory expiry, and import and export jobs. The hosted app has routes for several of these, but they are for its own dashboard and can change without notice.
`;
const file = new URL('../docs/sdk/SDK_FEATURE_PARITY_MATRIX.md', import.meta.url);
if (process.argv.includes('--check')) {
  let now = ''; try { now = readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch { /* not there yet */ }
  if (now !== text) { console.error('The parity matrix is out of date. Run "npm run generate" in contracts/.'); process.exit(1); }
} else { mkdirSync(new URL('.', file), { recursive: true }); writeFileSync(file, text); }
console.log(`${rows.length} calls in ${names.length} SDKs, missing: ${missing.join(', ') || 'none'}`);
