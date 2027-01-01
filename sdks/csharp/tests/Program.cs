// Runs the shared SDK fixtures (contracts/fixtures) on the .NET client.
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Mnueron;

var data = JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "conformance.json")))!;
int passed = 0, failed = 0;

foreach (var c in data["cases"]!.AsArray()) await Test(c!["id"]!.ToString(), () => Conform(c!));
foreach (var s in data["webhook_signatures"]!.AsArray())
    await Test("signature, " + s!["name"], () =>
    {
        Same(MnueronClient.VerifyWebhookSignature(S(s, "secret")!, Encoding.UTF8.GetBytes(S(s, "body")!), S(s, "signature")!), (bool)s["ok"]!, "ok");
        return Task.CompletedTask;
    });
await Test("your own HttpClient is left as it was", async () =>
{
    var http = new HttpClient(new Fake(_ => Reply(200, "[]")));
    await new MnueronClient("synthetic", "https://example.invalid", http).NamespacesAsync();
    Same(http.DefaultRequestHeaders.Any(), false, "headers on it");
    Same(http.BaseAddress, null, "base address");
});
await Test("the bare domain becomes www, so the token survives", async () =>
{
    Uri? seen = null;
    await new MnueronClient("synthetic", "http://mnueron.com/", new HttpClient(new Fake(r => { seen = r.RequestUri; return Reply(200, "[]"); }))).NamespacesAsync();
    Same(seen!.ToString(), "https://www.mnueron.com/api/namespaces", "url");
});
await Test("a call can be cancelled while waiting to retry", async () =>
{
    var busy = new HttpClient(new Fake(_ => { var r = Reply(429, "{}"); r.Headers.Add("Retry-After", "20"); return r; }));
    using var cts = new CancellationTokenSource(30);
    try { await new MnueronClient("synthetic", httpClient: busy).NamespacesAsync(cts.Token); throw new Exception("not cancelled"); }
    catch (OperationCanceledException) { }
});
Console.WriteLine($"{passed} passed, {failed} failed");
return failed == 0 ? 0 : 1;

async Task Test(string name, Func<Task> run)
{
    try { await run(); passed++; }
    catch (Exception e) { failed++; Console.WriteLine($"FAILED {name}: {e.GetType().Name} {e.Message}"); }
}

async Task Conform(JsonNode c)
{
    var left = new Queue<JsonNode>(c["exchanges"]!.AsArray()!);
    var problem = "";
    var http = new HttpClient(new Fake(req =>
    {
        try
        {
            if (left.Count == 0) throw new Exception($"unexpected extra request: {req.Method} {req.RequestUri}");
            var ex = left.Dequeue();
            var q = ex["request"]!;
            Same(req.Method + " " + req.RequestUri!.AbsolutePath, q["method"] + " " + q["path"], "request");
            Same(req.Headers.Authorization!.ToString(), "Bearer synthetic", "token");
            if (q["query"] is { } want)
            {
                var got = new JsonObject(req.RequestUri.Query.TrimStart('?').Split('&').Select(p => p.Split('=', 2))
                    .Select(p => KeyValuePair.Create(p[0], (JsonNode?)Uri.UnescapeDataString(p[1]))));
                if (!JsonNode.DeepEquals(got, want)) throw new Exception($"query {got.ToJsonString()}");
            }
            if (q["body"] is { } body)
            {
                var sent = JsonNode.Parse(req.Content!.ReadAsStringAsync().Result);
                if (!JsonNode.DeepEquals(sent, body)) throw new Exception($"body {sent!.ToJsonString()}");
            }
            if (ex["network_error"] is not null) throw new HttpRequestException("made-up failure");
            var a = ex["response"]!;
            var r = Reply((int)a["status"]!, a["body"] is JsonValue v && v.TryGetValue<string>(out var text) ? text : a["body"]?.ToJsonString() ?? "");
            foreach (var h in a["headers"]?.AsObject() ?? new()) r.Headers.TryAddWithoutValidation(h.Key, h.Value!.ToString());
            return r;
        }
        catch (Exception e) when (e is not HttpRequestException) { problem = e.Message; throw; }
    }));
    var client = c["options"]?["max_retries"] is { } n
        ? new MnueronClient("synthetic", "https://example.invalid", http) { MaxRetries = (int)n }
        : new MnueronClient("synthetic", "https://example.invalid", http);

    object? result = null;
    MnueronException? error = null;
    try { result = await Call(client, c["call"]!.ToString(), c["args"]!); }
    catch (MnueronException e) { error = e; }
    if (problem != "") throw new Exception(problem);

    if (c["expect"]!["error"] is { } w)
    {
        if (error is null) throw new Exception("expected an error");
        Same(error.StatusCode, (int)w["status"]!, "status");
        if (w["code"] is { } code) Same(error.Code, code.ToString(), "code");
        if (w["retry_after"] is { } after) Same(error.RetryAfter!.Value.TotalSeconds, (double)after, "retry after");
        if (w["message_contains"] is { } m && !error.Message.Contains(m.ToString())) throw new Exception(error.Message);
    }
    else
    {
        if (error is not null) throw error;
        Subset(c["expect"]!["result"], JsonSerializer.SerializeToNode(result), "result");
    }
    Same(left.Count, 0, "requests never made");
}

static async Task<object?> Call(MnueronClient c, string call, JsonNode a)
{
    switch (call)
    {
        case "health": return await c.HealthAsync();
        case "save": return await c.SaveAsync(S(a, "content")!, S(a, "namespace") ?? "default", L(a, "tags"), sourceRef: S(a, "source_ref"), metadata: D(a, "metadata"), userId: S(a, "user_id"));
        case "search": return await c.SearchAsync(S(a, "query")!, S(a, "namespace"), (int)a["k"]!, (long?)a["created_after"], metadataFilter: D(a, "metadata_filter"), userId: S(a, "user_id"));
        case "list": return await c.ListAsync(S(a, "namespace"), (int)a["limit"]!, (int?)a["offset"] ?? 0, metadataFilter: D(a, "metadata_filter"), userId: S(a, "user_id"));
        case "list_all":
            var all = new List<Memory>();
            await foreach (var m in c.ListAllAsync(S(a, "namespace"), (int)a["page_size"]!, userId: S(a, "user_id"))) all.Add(m);
            return all;
        case "get": return await c.GetAsync(S(a, "id")!);
        case "update": return await c.UpdateAsync(S(a, "id")!, S(a, "content"), L(a, "tags"), metadata: D(a, "metadata"));
        case "delete": await c.DeleteAsync(S(a, "id")!); return null;
        case "bulk_search": return await c.BulkSearchAsync(L(a, "queries")!, S(a, "namespace"), (int)a["k"]!);
        case "recall": return await c.RecallAsync(S(a, "query")!, S(a, "namespace"), (int)a["limit"]!);
        case "history": return await c.HistoryAsync(S(a, "id")!);
        case "batch_update": return await c.BatchUpdateAsync(a["updates"]!.AsArray().Select(u => new MemoryUpdate(S(u!, "id")!) { Content = S(u!, "content"), Tags = L(u!, "tags") }));
        case "batch_delete": return await c.BatchDeleteAsync(L(a, "ids")!);
        case "feedback": return await c.FeedbackAsync(S(a, "memory_id")!, S(a, "feedback")!, S(a, "comment"));
        case "namespaces": return await c.NamespacesAsync();
        case "list_runbooks": return await c.ListRunbooksAsync(trigger: S(a, "trigger"), limit: (int)a["limit"]!);
        case "create_runbook": return await c.CreateRunbookAsync(S(a, "title")!, triggerPhrases: L(a, "trigger_phrases"), steps: a["steps"].Deserialize<List<RunbookStep>>());
        case "get_runbook": return await c.GetRunbookAsync(S(a, "id")!);
        case "record_runbook_outcome": return await c.RecordRunbookOutcomeAsync(S(a, "id")!, S(a, "outcome") == "success");
        case "delete_runbook": await c.DeleteRunbookAsync(S(a, "id")!); return null;
        case "capture_prompt": return await c.CapturePromptAsync(new(S(a, "prompt")!, S(a, "source_tool")!) { OutputUrl = S(a, "output_url"), OutputKind = S(a, "output_kind"), Model = S(a, "model"), Parameters = D(a, "parameters") });
        case "recall_prompts": return await c.RecallPromptsAsync(S(a, "query")!, S(a, "source_tool"), limit: (int)a["limit"]!);
        case "create_webhook": return await c.CreateWebhookAsync(S(a, "url")!, L(a, "events"));
        case "list_webhooks": return await c.ListWebhooksAsync();
        case "get_webhook": return await c.GetWebhookAsync(S(a, "id")!);
        case "update_webhook": await c.UpdateWebhookAsync(S(a, "id")!, enabled: (bool?)a["enabled"]); return null;
        case "delete_webhook": await c.DeleteWebhookAsync(S(a, "id")!); return null;
        default: throw new Exception("no such call in this runner: " + call);
    }
}

static string? S(JsonNode n, string k) => n[k]?.ToString();
static List<string>? L(JsonNode n, string k) => n[k]?.AsArray().Select(x => x!.ToString()).ToList();
static Dictionary<string, object?>? D(JsonNode n, string k) => n[k]?.AsObject().ToDictionary(p => p.Key, p => (object?)p.Value);
static HttpResponseMessage Reply(int status, string body) => new((HttpStatusCode)status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
static void Same<T>(T got, T want, string what) { if (!Equals(got, want)) throw new Exception($"{what}: {got} instead of {want}"); }

static void Subset(JsonNode? want, JsonNode? got, string where)
{
    if (want is JsonObject o) { foreach (var p in o) Subset(p.Value, got?[p.Key], where + "." + p.Key); }
    else if (want is JsonArray a)
    {
        Same((got as JsonArray)?.Count ?? -1, a.Count, where + " items");
        for (var i = 0; i < a.Count; i++) Subset(a[i], got![i], $"{where}[{i}]");
    }
    else if (want is null ? got is not null : want.GetValueKind() == JsonValueKind.Number ? (double?)got != (double)want : !JsonNode.DeepEquals(want, got))
        throw new Exception($"{where}: {got?.ToJsonString() ?? "null"} instead of {want?.ToJsonString() ?? "null"}");
}

sealed class Fake(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage r, CancellationToken ct)
    {
        try { return Task.FromResult(answer(r)); } catch (Exception e) { return Task.FromException<HttpResponseMessage>(e); }
    }
}
