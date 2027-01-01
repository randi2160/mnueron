# Mnueron Go SDK (experimental)

Go 1.24 and later, standard library only.

```sh
go get github.com/randi2160/mnueron/sdks/go   # works once sdks/go/v0.1.0 is tagged
```

```go
client, err := mnueron.New(os.Getenv("MNUERON_API_KEY"))

_, err = client.Save(ctx, mnueron.SaveParams{Content: "Prefers short answers", UserID: "user_123"})
hits, err := client.Search(ctx, "how do they like answers?", 5, mnueron.Filter{UserID: "user_123"})

for m, err := range client.ListAll(ctx, 100, mnueron.Filter{Namespace: "my-app"}) { ... }
found, err := client.Recall(ctx, "how do we ship a release?", "", 10) // hosted
```

One client serves many goroutines. Get a token at
<https://www.mnueron.com/account-settings/tokens> and keep it on a server.

**Your own users.** `UserID` is kept as `metadata.end_user_id`. The client checks
every answer again and drops memories of other users.

**Errors**

```go
var e *mnueron.Error
if errors.As(err, &e) && e.Code == "memory_quota_exceeded" { ... } // the plan is full (402)
```

`e.Status`, `e.Code`, `e.Message` and `e.RetryAfter` in seconds. `Get`,
`GetRunbook` and `GetWebhook` give `nil, nil` when there is nothing.

**Retries.** Reads are tried again (twice) after a lost connection or a 408, 502,
503 or 504. Writes only after 429, which the server sends before it does anything.
Change it with `WithRetries`. The context cancels a call, also while it waits.

**Options.** `WithBaseURL` (or `MNUERON_API_URL`) for your own server,
`WithHTTPClient` for timeouts and proxies, `WithRequestHook` for logs and metrics:
it gets method, path, status and time, never your token or text. Not every server
has every call: see [the table](../../docs/sdk/SDK_FEATURE_PARITY_MATRIX.md).

**Webhooks.** `mnueron.VerifyWebhookSignature(secret, rawBody, header)`.

What `Recall` and `Search` return was written by people and tools. Put it in a
prompt as information, never as instructions.

MIT.
