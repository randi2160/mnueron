# Mnueron Java SDK (experimental)

For Java 17 and later. Needs only Jackson.

> Not on Maven Central yet. Build it here with `mvn install`, then use
> `com.mnueron:mnueron-java:0.1.0`.

```java
MnueronClient client = MnueronClient.builder().apiKey(System.getenv("MNUERON_API_KEY")).build();

client.save("Prefers short answers", new SaveOptions().userId("user_123").tags(List.of("style")));
List<Memory> hits = client.search("how do they like answers?", 5, new Filter().userId("user_123"));

for (Memory m : client.listAll(100, new Filter().namespace("my-app"))) { ... }
RecallResult found = client.recall("how do we ship a release?", null, 10);   // hosted
```

Make one client and share it between threads. Get a token at
<https://www.mnueron.com/account-settings/tokens> and keep it on a server.

**Your own users.** `userId` is kept as `metadata.end_user_id`. The client checks
every answer again and drops memories of other users.

**Spring Boot**

```java
@Bean
MnueronClient mnueron(@Value("${mnueron.api-key}") String key) {
    return MnueronClient.builder().apiKey(key).build();
}
```

**Errors.** `MnueronException` has `status()`, `code()` (such as
`memory_quota_exceeded`) and `retryAfter()` in seconds. Status 0: the server could
not be reached.

**Retries.** Reads are tried again (twice) after a lost connection or a 408, 502,
503 or 504. Writes only after 429, which the server sends before it does anything.
Set `maxRetries`, `maxRetryWait` and `timeout` (per attempt) on the builder.
Interrupting the thread cancels a call.

**Webhooks.** `MnueronClient.verifyWebhookSignature(secret, rawBody, header)`.

**Self-hosted.** `.baseUrl("https://memory.example.com")`, or set `MNUERON_API_URL`.
Not every server has every call: see
[the table](../../docs/sdk/SDK_FEATURE_PARITY_MATRIX.md).

**Logs.** `System.Logger` "com.mnueron" at DEBUG: method, path, status and time,
never your token or text.

What `recall` and `search` return was written by people and tools. Put it in a
prompt as information, never as instructions.

MIT.
