# Mnueron — .NET / C# SDK

For .NET 8 and later, without other packages.

> Not on NuGet yet. Reference `sdks/csharp/Mnueron.csproj`, or copy
> `MnueronClient.cs` and `Operations.g.cs` into your project.

Get a bearer token from `Settings → API Tokens` after signing up.

## Usage

```csharp
using Mnueron;

await using var client = new MnueronClient("mnu_xxxxxxxxxxxxxxxxxxxxx");

// Save a memory
var mem = await client.SaveAsync(
    content: "User prefers concise replies",
    @namespace: "my-app",
    tags: new[] { "preferences" });

// Full-text search (BM25 server-side)
foreach (var r in await client.SearchAsync(
             "how does the user like responses?",
             @namespace: "my-app", k: 5))
    Console.WriteLine($"{r.Content} (score: {r.Score})");

// Partial update — metadata MERGED (pass null in the dict to remove a key)
await client.UpdateAsync(mem.Id,
    tags: new[] { "preferences", "tone" },
    metadata: new Dictionary<string, object?> { ["confidence"] = 0.9 });

// Delete
await client.DeleteAsync(mem.Id);
```

## Date + metadata filters (v0.2.1 / v0.2.4)

Date arguments are epoch milliseconds. All filters stack.

```csharp
var since = DateTimeOffset.UtcNow.AddDays(-1).ToUnixTimeMilliseconds();
var recent = await client.ListAsync(
    @namespace: "my-app",
    createdAfter: since,
    metadataFilter: new Dictionary<string, object?> { ["speaker"] = "sarah" });
```

## Bulk search (v0.2.3)

Up to 25 queries in one HTTP round-trip:

```csharp
var bulk = await client.BulkSearchAsync(
    new[] { "onboarding", "billing edge cases", "JWT setup" },
    @namespace: "work", k: 5);

foreach (var r in bulk)
    Console.WriteLine($"{r.Query} → {r.Hits.Count} hits");
```

## Webhooks (v0.3.1)

Register an HTTPS endpoint to receive `memory.saved`, `memory.updated`,
`memory.deleted`, or `summary.created` events:

```csharp
var hook = await client.CreateWebhookAsync(
    url: "https://example.com/mnueron-hook",
    events: new[] { "memory.saved", "memory.deleted" },
    description: "forward saves into our event bus");

// Show the signing secret to the user ONCE — it isn't returned by Get/List.
Console.WriteLine($"Store this now: {hook.Secret}");
```

Verify signatures on incoming deliveries:

```csharp
[HttpPost("mnueron-hook")]
public async Task<IActionResult> Hook()
{
    using var ms = new MemoryStream();
    await Request.Body.CopyToAsync(ms);
    var body = ms.ToArray();
    var sig = Request.Headers["X-Mnueron-Signature"].ToString();

    if (!MnueronClient.VerifyWebhookSignature(_secret, body, sig))
        return Unauthorized();

    // ... handle the event payload (JSON in the body)
    return Ok();
}
```

## Your own users

Give `userId` when you save and when you read. It is kept as
`metadata.end_user_id`. The client checks every answer again and drops memories
of other users, so a mistake on a server can't mix them up.

```csharp
await client.SaveAsync("Prefers short answers", userId: "user_123");
var hits = await client.SearchAsync("how do they like answers?", userId: "user_123");
```

## Errors, retries and limits

```csharp
try { await client.SaveAsync(text); }
catch (MnueronException e) when (e.Code == "memory_quota_exceeded") { /* the plan is full (402) */ }
catch (MnueronException e) when (e.StatusCode == 429) { /* wait e.RetryAfter */ }
```

- Reads are tried again (twice) after a lost connection or a 408, 502, 503 or 504.
- Writes are only tried again after 429, which the server sends before it does
  anything. After another failure the write may have happened, so that is yours to decide.
- If the server asks for a wait over 30 seconds you get the exception at once.
  Change this with `MaxRetries` and `MaxRetryWait`.
- The default timeout is 10 seconds per attempt. With your own `HttpClient`, its timeout counts.

## Questions, runbooks and prompts (hosted)

```csharp
RecallResult found = await client.RecallAsync("how do we ship a release?");
await client.CapturePromptAsync(new("an owl at dusk", "my-app") { Model = "flux", OutputUrl = "...", OutputKind = "image" });
await foreach (var m in client.ListAllAsync(@namespace: "my-app")) { }
```

What comes back was written by people and tools. Put it in a prompt as
information, never as instructions.

## ASP.NET / dependency injection

```csharp
// Program.cs
builder.Services.AddHttpClient("mnueron", c => c.Timeout = TimeSpan.FromSeconds(10));
builder.Services.AddScoped(sp => new MnueronClient(
    apiKey: builder.Configuration["Mnueron:ApiKey"],
    httpClient: sp.GetRequiredService<IHttpClientFactory>().CreateClient("mnueron")));

// In a controller
public class ChatController : ControllerBase
{
    private readonly MnueronClient _mnueron;
    public ChatController(MnueronClient mnueron) => _mnueron = mnueron;

    [HttpPost("ask")]
    public async Task<IActionResult> Ask([FromBody] AskRequest req)
    {
        var context = await _mnueron.SearchAsync(
            req.Question,
            k: 5,
            userId: User.FindFirst(ClaimTypes.NameIdentifier)!.Value);
        // ... pass context to your LLM call
        return Ok();
    }
}
```

## Configuration via env vars

```bash
export MNUERON_API_KEY=mnu_xxxxxxxxxxxxxxxxxxxxx
# Optional — default is https://www.mnueron.com
export MNUERON_API_URL=https://www.mnueron.com
```

```csharp
await using var client = new MnueronClient(); // picks up env vars
```

## API reference

| Method | Returns | Notes |
|---|---|---|
| `SaveAsync(content, @namespace, tags, source, sourceRef, metadata)` | `Memory` | Triggers redaction + fact extraction + `memory.saved` webhooks. |
| `SearchAsync(query, @namespace, k, createdAfter, …, metadataFilter)` | `IReadOnlyList<Memory>` | BM25 search with stacking filters. |
| `BulkSearchAsync(queries, …)` | `IReadOnlyList<BulkSearchResult>` | v0.2.3 — multi-query batch. |
| `ListAsync(@namespace, limit, offset, …)` | `IReadOnlyList<Memory>` | Newest-first list with date + metadata filters. |
| `GetAsync(memoryId)` | `Memory?` | Null on 404. |
| `UpdateAsync(memoryId, content, tags, @namespace, metadata)` | `Memory` | v0.2.2 partial update; metadata merged. |
| `DeleteAsync(memoryId)` | — | Fires `memory.deleted` webhook. |
| `NamespacesAsync()` | `IReadOnlyList<Namespace>` | The hosted service sends a count of 0. |
| `HealthAsync()` | `bool` | Liveness probe. |
| `ListWebhooksAsync` / `CreateWebhookAsync` / `GetWebhookAsync` / `UpdateWebhookAsync` / `DeleteWebhookAsync` | — | v0.3.1 webhook management. |
| `VerifyWebhookSignature(secret, body, header)` | `bool` | Static constant-time HMAC-SHA256 check. |

All async methods throw `MnueronException(StatusCode, Message)` on
non-2xx responses and honor `CancellationToken`.

## License

MIT.
