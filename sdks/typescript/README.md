# @mnueron/sdk — TypeScript SDK

```bash
npm install @mnueron/sdk
```

> Not on npm yet. Until it is, use it from this repository.

For servers: Node 18+, serverless functions, Cloudflare Workers, Deno and Bun.
ESM and CommonJS, no runtime dependencies. It refuses to run in a web page,
because visitors could read your token there: call it from your server.

Grab a bearer token at <https://www.mnueron.com/account-settings/tokens>.

## Quickstart

```ts
import { Mnueron } from '@mnueron/sdk';

const m = new Mnueron({ apiKey: 'mnu_...' });   // or set MNUERON_API_KEY env

// Save
const mem = await m.save('User prefers concise replies', {
  namespace: 'my-app',
  tags: ['preferences'],
});

// Full-text search (BM25 server-side)
const hits = await m.search('how does the user like responses?', {
  namespace: 'my-app',
  k: 5,
});
for (const r of hits) console.log(r.content, r.score);

// Partial update — metadata MERGED (pass null in values to delete a key)
await m.update(mem.id, {
  tags: ['preferences', 'tone'],
  metadata: { confidence: 0.9 },
});

await m.delete(mem.id);
```

## Your own users

Give `userId` when you save and when you read. It is kept as
`metadata.end_user_id`. The client checks every answer again and drops memories
of other users, so a mistake on a server can't mix them up.

```ts
await m.memory.add({ content: 'Prefers short answers', userId: 'user_123' });
await m.memory.search({ query: 'how do they like answers?', userId: 'user_123' });
```

`m.save(...)` and `m.search(...)` take `userId` too.

## Questions, runbooks and prompts (hosted)

```ts
const { memories, procedurals } = await m.recall('how do we ship a release?');
await m.capturePrompt({ prompt: 'an owl at dusk', source_tool: 'my-app', model: 'flux', output_url: '...', output_kind: 'image' });
const earlier = await m.recallPrompts({ query: 'owl', source_tool: 'my-app' });
```

What comes back was written by people and tools. Put it in a prompt as
information, never as instructions.

## Errors, retries and limits

```ts
try { await m.save(text); } catch (e) {
  if (e instanceof MnueronError && e.code === 'memory_quota_exceeded') { /* the plan is full (402) */ }
  if (e instanceof MnueronError && e.status === 429) { /* wait e.retryAfter seconds */ }
}
```

- Reads are tried again (twice) after a lost connection or a 408, 502, 503 or 504.
- Writes are only tried again after 429, which the server sends before it does
  anything. After another failure the write may have happened, so that is yours to decide.
- If the server asks for a wait over 30 seconds you get the error at once.
  Options: `maxRetries`, `maxRetryWaitMs`, and `timeoutMs` per attempt.
- Cancel any call, also while it waits: `m.search(q, { signal })`.
- `onRequest` is called after each attempt with method, path, status and time,
  never your token or text.
- All pages: `for await (const memory of m.listAll({ namespace: 'my-app' }))`.

## Configuration

```bash
export MNUERON_API_KEY=mnu_xxxxxxxxxxxxxxxxxxxxx
# Optional — default is https://www.mnueron.com
export MNUERON_API_URL=https://www.mnueron.com
```

```ts
const m = new Mnueron();   // picks up env vars
```

## Date + metadata filters (v0.2.1 / v0.2.4)

```ts
const yesterday = Date.now() - 24 * 60 * 60 * 1000;
const recent = await m.list({
  namespace: 'my-app',
  created_after: yesterday,
  metadata_filter: { speaker: 'sarah' },
});
```

## Bulk search (v0.2.3)

Up to 25 queries in one HTTP round-trip:

```ts
const results = await m.bulkSearch(
  ['onboarding', 'billing edge cases', 'JWT setup'],
  { namespace: 'work', k: 5 },
);

for (const r of results) {
  console.log(r.query, '→', r.hits.length, 'hits');
}
```

## Webhooks (v0.3.1)

Register a delivery endpoint:

```ts
const hook = await m.createWebhook('https://example.com/mnueron-hook', {
  events: ['memory.saved', 'memory.deleted'],
  description: 'forward saves into our event bus',
});
console.log('Store this once — wont appear again:', hook.secret);
```

Verify incoming deliveries — works in Node, Workers, Deno, Bun:

```ts
import { verifyWebhookSignature } from '@mnueron/sdk';

// Express
app.post('/mnueron-hook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.header('X-Mnueron-Signature');
  const ok = await verifyWebhookSignature(secret, req.body, sig);
  if (!ok) return res.status(401).end();
  // ... handle payload
  res.status(200).end();
});

// Next.js App Router
export async function POST(req: Request) {
  const raw = new Uint8Array(await req.arrayBuffer());
  const sig = req.headers.get('x-mnueron-signature');
  if (!(await verifyWebhookSignature(secret, raw, sig))) {
    return new Response('invalid signature', { status: 401 });
  }
  // ... handle JSON.parse(new TextDecoder().decode(raw))
  return new Response(null, { status: 204 });
}
```

The verifier uses Web Crypto.

## Use with an LLM client

```ts
import OpenAI from 'openai';
import { Mnueron } from '@mnueron/sdk';

const m = new Mnueron();
const llm = new OpenAI();

const context = await m.search(userMessage, { namespace: 'user-123', k: 5 });
const promptContext = context.map((r) => r.content).join('\n');

const reply = await llm.chat.completions.create({
  model: 'gpt-4o-mini',
  messages: [
    { role: 'system', content: `Relevant context:\n${promptContext}` },
    { role: 'user', content: userMessage },
  ],
});

// Opt into v0.2.9 fact extraction on this save
await m.save(reply.choices[0].message.content!, {
  namespace: 'user-123',
  source: 'auto',
  metadata: { extract_facts: true },
});
```

Same shape works with `@anthropic-ai/sdk`, Mistral, Gemini, or any
other client.

## API reference

| Method | Returns | Notes |
|---|---|---|
| `save(content, opts?)` | `Memory` | Single insert. Fires `memory.saved` webhooks. |
| `search(query, opts?)` | `Memory[]` | BM25 search with stacking filters. |
| `bulkSearch(queries, opts?)` | `BulkSearchResult[]` | v0.2.3 — up to 25 queries per batch. |
| `list(opts?)` | `Memory[]` | Newest-first with date + metadata filters. |
| `get(id)` | `Memory \| null` | Returns null on 404. |
| `update(id, patch)` | `Memory` | v0.2.2 partial update. Metadata merged. |
| `batchUpdate(updates)` / `batchDelete(ids)` | — | Up to 200 changes or 500 deletes. Hosted. |
| `history(id)` / `feedback(id, kind, comment?)` | — | Hosted. |
| `recall` · runbook calls · `capturePrompt` · `recallPrompts` | — | Hosted. |
| `delete(id)` | `void` | Fires `memory.deleted` webhook. |
| `namespaces()` | `Namespace[]` | The hosted service sends a count of 0. |
| `health()` | `boolean` | Liveness probe. |
| `listWebhooks() / createWebhook / getWebhook / updateWebhook / deleteWebhook` | — | v0.3.1 webhook management. |
| `verifyWebhookSignature(secret, body, header)` | `Promise<boolean>` | Constant-time HMAC-SHA256 check. |

## Self-hosted and local

```ts
new Mnueron({ baseUrl: 'https://memory.example.com', apiKey: '...' }); // your own server/
new Mnueron({ baseUrl: 'http://localhost:3122', apiKey: 'local' });    // "mnueron dashboard"; any key works
```

Not every server has every call: see
[the table](https://github.com/randi2160/mnueron/blob/main/docs/sdk/SDK_FEATURE_PARITY_MATRIX.md).

## License

MIT.
