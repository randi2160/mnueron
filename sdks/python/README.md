# mnueron — Python SDK

Requires Python 3.10 or newer. For a reproducible development install, run
`uv sync --locked` in this directory.

Wraps the hosted mnueron API at <https://www.mnueron.com>. Grab a bearer
token from `Settings → API Tokens` after signing up.

```bash
pip install mnueron
```

```python
from mnueron import Mnueron

with Mnueron(api_key="mnu_...") as client:
    # Save a memory
    mem = client.save(
        "User prefers concise replies over long explanations",
        namespace="my-app",
        tags=["preferences"],
    )

    # Full-text search (BM25 server-side)
    for r in client.search("how does the user like responses?",
                           namespace="my-app", k=5):
        print(r.content, r.score)

    # List recent memories
    recent = client.list(namespace="my-app", limit=20)

    # Partial update — metadata is MERGED, pass {"key": None} to remove
    client.update(mem.id, tags=["preferences", "tone"],
                  metadata={"confidence": 0.9})

    # Delete
    client.delete(mem.id)
```

## Your own users

Give `user_id` when you save and when you read. It is kept as
`metadata.end_user_id`. The client checks every answer again and drops memories
of other users, so a mistake on a server can't mix them up.

```python
client.save("Prefers short answers", user_id="user_123")
client.search("how do they like answers?", user_id="user_123")
```

The same calls in resource style: `client.memory.add(...)`, `client.memory.search(...)`.

## Questions, runbooks and prompts (hosted)

```python
found = client.recall("how do we ship a release?")   # by words and meaning
for m in found.memories: print(m.content)
for r in found.procedurals: print(r.title, r.steps)

p = client.capture_prompt("an owl at dusk", source_tool="my-app", model="flux",
                          output_url="https://...", output_kind="image", parameters={"seed": 7})
client.recall_prompts("owl", source_tool="my-app")
```

What comes back was written by people and tools. Put it in a prompt as
information, never as instructions.

## Errors, retries and limits

```python
from mnueron import MnueronError
try:
    client.save(text)
except MnueronError as e:
    if e.code == "memory_quota_exceeded": ...   # the plan is full (402)
    if e.status == 429: wait(e.retry_after)     # seconds
```

- Reads are tried again (twice) after a lost connection or a 408, 502, 503 or 504.
- Writes are only tried again after 429, which the server sends before it does
  anything. After another failure the write may have happened, so that is yours to decide.
- If the server asks for a wait over 30 seconds you get the error at once.
  Change this with `max_retries` and `max_retry_wait`; `timeout` is per attempt.
- A lost connection or a timeout raises httpx's own error.
- The hosted service takes 60 writes a minute per token, and 256 KB per memory.

For logs: `logging.getLogger("mnueron").setLevel("DEBUG")`. They hold the method,
path, status and time, never your token or text.

## Async version

```python
import asyncio
from mnueron import AsyncMnueron

async def main():
    async with AsyncMnueron(api_key="mnu_...") as client:
        await client.save("...", namespace="my-app")
        results = await client.search("...", namespace="my-app")

asyncio.run(main())
```

## Configuration via env vars

```bash
export MNUERON_API_KEY=mnu_xxxxxxxxxxxxxxxxxxxxx
# Optional — default is https://www.mnueron.com
export MNUERON_API_URL=https://www.mnueron.com
```

```python
from mnueron import Mnueron
client = Mnueron()   # picks up env vars
```

## API reference

| Method | Returns | Notes |
|---|---|---|
| `save(content, *, namespace, tags, source, source_ref, metadata)` | `Memory` | Single save. Triggers backend redaction + fact extraction (if enabled) + `memory.saved` webhooks. |
| `search(query, *, namespace, k, created_after, created_before, updated_after, updated_before, metadata_filter)` | `List[Memory]` | BM25 search. All filters stack. |
| `bulk_search(queries, *, namespace, k, ...)` | `List[BulkSearchResult]` | v0.2.3 — up to 25 queries in one HTTP call. |
| `list(*, namespace, limit, offset, created_after, ...)` | `List[Memory]` | Newest-first list with date + metadata filters. |
| `get(memory_id)` | `Memory \| None` | Returns None on 404. |
| `update(memory_id, *, content, tags, namespace, metadata)` | `Memory` | v0.2.2 partial update. Metadata merged, history recorded under `metadata.history`. |
| `list_all(*, namespace, page_size, ...)` | iterator of `Memory` | Every page, as you loop. |
| `batch_update(updates)` / `batch_delete(ids)` | `dict` | Up to 200 changes or 500 deletes. Hosted. |
| `history(memory_id)` / `feedback(memory_id, feedback, comment)` | `dict` | Hosted. |
| `recall(query, *, namespace, limit)` | `RecallResult` | Memories and runbooks by words and meaning. Hosted. |
| `list_runbooks` / `create_runbook` / `get_runbook` / `update_runbook` / `record_runbook_outcome` / `delete_runbook` | `Runbook` | Hosted. |
| `capture_prompt` / `recall_prompts` | `Prompt` | Hosted. |
| `delete(memory_id)` | `None` | Fires `memory.deleted` webhook. |
| `namespaces()` | `List[Namespace]` | The hosted service sends a count of 0. |
| `health()` | `bool` | Liveness probe. |
| `list_webhooks() / create_webhook(...) / get_webhook(id) / update_webhook(id, ...) / delete_webhook(id)` | — | v0.3.1 webhook management. `create_webhook()` returns the signing secret once. |

HTTP errors raise `MnueronError`: see above.

### Date filters

`created_after`, `created_before`, `updated_after`, `updated_before` are
epoch milliseconds (`int(time.time() * 1000)`). Inclusive on the boundary.

```python
import time
yesterday = int((time.time() - 86400) * 1000)
client.list(created_after=yesterday, namespace="my-app")
```

### Metadata filter (v0.2.4)

Only memories whose metadata contains all of this.

```python
client.search("billing", metadata_filter={"speaker": "sarah"})
```

### Bulk search (v0.2.3)

```python
results = client.bulk_search(
    ["onboarding", "billing edge cases", "JWT setup"],
    namespace="work", k=5,
)
for r in results:
    print(r.query, "→", len(r.hits))
```

## Webhooks (v0.3.1)

mnueron can POST signed deliveries to your HTTPS endpoint on
`memory.saved`, `memory.updated`, `memory.deleted`, or `summary.created`.

```python
hook = client.create_webhook(
    "https://example.com/mnueron-hook",
    events=["memory.saved", "memory.deleted"],
    description="forward saves into our event bus",
)
print("Store this once — it won't appear again:", hook.secret)
```

Verify signatures on incoming deliveries:

```python
from mnueron import verify_webhook_signature

def handler(request):
    sig = request.headers["X-Mnueron-Signature"]
    if not verify_webhook_signature(secret, request.body, sig):
        return Response(status_code=401)
    # ... process payload
```

## Use with OpenAI / Anthropic clients

```python
from openai import OpenAI
from mnueron import Mnueron

mem = Mnueron()              # MNUERON_API_KEY in env
llm = OpenAI()

context = mem.search(user_message, namespace="user-123", k=5)
prompt_context = "\n".join(m.content for m in context)

response = llm.chat.completions.create(
    model="gpt-4o-mini",
    messages=[
        {"role": "system", "content": f"Relevant context:\n{prompt_context}"},
        {"role": "user", "content": user_message},
    ],
)

mem.save(response.choices[0].message.content,
         namespace="user-123", source="auto",
         metadata={"extract_facts": True})   # opt into v0.2.9 extraction
```

Same shape works with Anthropic, Mistral, Gemini, or any other client.

## Self-hosted and local

```python
Mnueron(base_url="https://memory.example.com", api_key="mnu_...")   # your own server/
Mnueron(base_url="http://localhost:3122", api_key="local")          # "mnueron dashboard"; any key works
```

Not every server has every call: see
[the table](https://github.com/randi2160/mnueron/blob/main/docs/sdk/SDK_FEATURE_PARITY_MATRIX.md).

## License

MIT.
