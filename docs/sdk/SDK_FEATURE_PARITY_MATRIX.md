# SDK feature parity

Written by `contracts/parity.mjs` from the SDK sources and `openapi.yaml` 1.0.0. Don't edit it by hand: CI checks it.

"Yes" means the SDK has the call. Every SDK also passes the same fixtures (`contracts/fixtures/conformance.json`), so it sends the same request and reads the same answer.

| Call | Hosted | Self-hosted | Local | Python | TypeScript | .NET | Java | Go |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `batchDelete` (DELETE /memories/batch) | yes | – | – | yes | yes | yes | yes | yes |
| `batchUpdate` (PUT /memories/batch) | yes | – | – | yes | yes | yes | yes | yes |
| `bulkSearch` (POST /memories/search/bulk) | yes | yes | yes | yes | yes | yes | yes | yes |
| `capturePrompt` (POST /prompts/capture) | yes | – | – | yes | yes | yes | yes | yes |
| `createRunbook` (POST /procedural) | yes | – | – | yes | yes | yes | yes | yes |
| `createWebhook` (POST /webhooks) | yes | – | – | yes | yes | yes | yes | yes |
| `deleteMemory` (DELETE /memories/{id}) | yes | yes | yes | yes | yes | yes | yes | yes |
| `deleteRunbook` (DELETE /procedural/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `deleteWebhook` (DELETE /webhooks/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `getMemory` (GET /memories/{id}) | yes | yes | yes | yes | yes | yes | yes | yes |
| `getRunbook` (GET /procedural/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `getWebhook` (GET /webhooks/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `health` (GET /health) | yes | yes | yes | yes | yes | yes | yes | yes |
| `listMemories` (GET /memories) | yes | yes | yes | yes | yes | yes | yes | yes |
| `listNamespaces` (GET /namespaces) | yes | yes | yes | yes | yes | yes | yes | yes |
| `listRunbooks` (GET /procedural) | yes | – | – | yes | yes | yes | yes | yes |
| `listWebhooks` (GET /webhooks) | yes | – | – | yes | yes | yes | yes | yes |
| `memoryHistory` (GET /memories/{id}/history) | yes | – | – | yes | yes | yes | yes | yes |
| `recall` (GET /recall/unified) | yes | – | – | yes | yes | yes | yes | yes |
| `recallPrompts` (POST /prompts/recall) | yes | – | – | yes | yes | yes | yes | yes |
| `recordRunbookOutcome` (POST /procedural/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `resolveMediaUrl` (POST /media/resolve) | – | yes | – | yes | yes | yes | yes | yes |
| `saveMemory` (POST /memories) | yes | yes | yes | yes | yes | yes | yes | yes |
| `searchMemories` (POST /memories/search) | yes | yes | – | **no** | **no** | **no** | **no** | **no** |
| `sendFeedback` (POST /memories/feedback) | yes | – | – | yes | yes | yes | yes | yes |
| `updateMemory` (PATCH /memories/{id}) | yes | yes | yes | yes | yes | yes | yes | yes |
| `updateRunbook` (PATCH /procedural/{id}) | yes | – | – | yes | yes | yes | yes | yes |
| `updateWebhook` (PUT /webhooks/{id}) | yes | – | – | yes | yes | yes | yes | yes |

`searchMemories` is left out on purpose: each SDK's search uses `listMemories` with `q`, or `bulkSearch` when it filters on metadata, and those two give the same answer on every server.

Only in the API, on self-hosted servers: `createDoc`, `deleteDoc`, `getDoc`, `listDocs`, `updateDoc`.

## How each SDK behaves

| | Python | TypeScript | .NET | Java | Go |
| --- | --- | --- | --- | --- | --- |
| Status | beta | beta | beta | experimental | experimental |
| Async | yes (`AsyncMnueron`) | yes | yes | no, use virtual threads | goroutines |
| Cancel a call | asyncio | `AbortSignal` | `CancellationToken` | interrupt the thread | `context` |
| Retries: reads after a failure, anything after 429 | yes | yes | yes | yes | yes |
| Waits for `Retry-After` | yes | yes | yes | yes | yes |
| All pages | `list_all` | `listAll` | `ListAllAsync` | `listAll` | `ListAll` |
| Checks the user filter again on this side | yes | yes | yes | yes | yes |
| Webhook signature check | yes | yes | yes | yes | yes |
| Logs without token or text | `logging` "mnueron" | `onRequest` | your `HttpClient` | System.Logger | `WithRequestHook` |

## Not in the public API, so in no SDK

Team, member and role management, retention settings, audit log, usage and cost figures, meetings and decisions, memory expiry, and import and export jobs. The hosted app has routes for several of these, but they are for its own dashboard and can change without notice.
