package com.mnueron;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.ThreadLocalRandom;
import java.util.stream.Collectors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Client for the Mnueron memory API.
 *
 * <pre>{@code
 * MnueronClient client = MnueronClient.builder().apiKey(System.getenv("MNUERON_API_KEY")).build();
 * client.save("User prefers concise replies", new SaveOptions().userId("user_123"));
 * List<Memory> hits = client.search("how does the user like replies?", 5, new Filter().userId("user_123"));
 * }</pre>
 *
 * <p>Safe to share between threads: make one and keep it. Calls block; run them on
 * virtual threads if you make many at once. Interrupting the thread cancels a call.
 * Tokens: https://www.mnueron.com/account-settings/tokens. Keep them on a server.
 */
public final class MnueronClient {
    public static final String VERSION = "0.1.0";
    public static final String DEFAULT_BASE_URL = "https://www.mnueron.com";

    private static final int MAX_BULK_K = 50;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final System.Logger LOG = System.getLogger("com.mnueron");

    private final String base;
    private final String token;
    private final Transport transport;
    private final Duration timeout;
    private final int maxRetries;
    private final Duration maxRetryWait;

    /** Sends one request. Replaced in tests. */
    interface Transport {
        HttpResponse<String> send(HttpRequest request) throws IOException, InterruptedException;
    }

    private MnueronClient(Builder b, Transport transport) {
        token = firstSet(b.apiKey, System.getenv("MNUERON_API_KEY"), System.getenv("MNUERON_API_TOKEN"));
        if (token == null) {
            throw new IllegalArgumentException("apiKey required (or set MNUERON_API_KEY)");
        }
        String url = firstSet(b.baseUrl, System.getenv("MNUERON_API_URL"), DEFAULT_BASE_URL);
        if ("mnueron.com".equalsIgnoreCase(URI.create(url).getHost())) {
            url = DEFAULT_BASE_URL; // the bare domain redirects to www, and the redirect drops the token
        }
        base = url.replaceAll("/+$", "");
        timeout = b.timeout;
        maxRetries = b.maxRetries;
        maxRetryWait = b.maxRetryWait;
        this.transport = transport;
    }

    public static Builder builder() {
        return new Builder();
    }

    // -- memories ---------------------------------------------------------------

    public Memory save(String content) {
        return save(content, new SaveOptions());
    }

    /** Save one memory. */
    public Memory save(String content, SaveOptions options) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("content", Objects.requireNonNull(content, "content"));
        body.put("namespace", "default");
        body.put("tags", List.of());
        body.put("source", "sdk");
        body.putAll(options.body);
        Map<String, Object> metadata = withUser(metadataOf(options.body), options.userId);
        if (metadata != null) {
            body.put("metadata", metadata);
        }
        return send(Operation.SAVE_MEMORY, null, null, body, type(Memory.class)).orElseThrow();
    }

    /** Keyword search, best match first. See {@link #recall} for search by meaning. */
    public List<Memory> search(String query, int k, Filter filter) {
        Map<String, Object> only = withUser(filter.metadata, filter.userId);
        if (only != null && k <= MAX_BULK_K && !filter.body.containsKey("updated_after") && !filter.body.containsKey("updated_before")) {
            List<BulkSearchResult> r = bulkSearch(List.of(query), k, filter);
            return r.isEmpty() ? List.of() : r.get(0).hits();
        }
        return page(query, k, 0, filter).rows();
    }

    public List<Memory> search(String query, int k) {
        return search(query, k, new Filter());
    }

    /** Up to 25 searches in one request. Can't filter on updatedAfter or updatedBefore. */
    public List<BulkSearchResult> bulkSearch(List<String> queries, int k, Filter filter) {
        if (filter.body.containsKey("updated_after") || filter.body.containsKey("updated_before")) {
            throw new IllegalArgumentException("bulkSearch can't filter on updatedAfter or updatedBefore");
        }
        Map<String, Object> only = withUser(filter.metadata, filter.userId);
        Map<String, Object> body = new LinkedHashMap<>(filter.body);
        body.put("queries", queries);
        body.put("k", k);
        if (only != null) {
            body.put("metadata_filter", only);
        }
        return list(Operation.BULK_SEARCH, null, body, "results", new TypeReference<List<BulkSearchResult>>() { }).stream()
                .map(r -> new BulkSearchResult(r.query(), allowed(r.hits(), only))).toList();
    }

    /** One page of memories, newest first. {@link #listAll} walks all pages. */
    public List<Memory> list(int limit, int offset, Filter filter) {
        return page(null, limit, offset, filter).rows();
    }

    /** Every memory that fits. Pages are fetched as you loop: {@code for (Memory m : client.listAll(100, filter))}. */
    public Iterable<Memory> listAll(int pageSize, Filter filter) {
        return () -> new Iterator<>() {
            private final ArrayDeque<Memory> ready = new ArrayDeque<>();
            private int offset;
            private boolean done;

            @Override
            public boolean hasNext() {
                while (ready.isEmpty() && !done) {
                    Page p = page(null, pageSize, offset, filter);
                    ready.addAll(p.rows());
                    done = p.sent() < pageSize;
                    offset += pageSize;
                }
                return !ready.isEmpty();
            }

            @Override
            public Memory next() {
                if (!hasNext()) {
                    throw new NoSuchElementException();
                }
                return ready.poll();
            }
        };
    }

    /** Read one memory. Empty if there is no such memory. */
    public Optional<Memory> get(String id) {
        return sendOrEmpty(Operation.GET_MEMORY, id, type(Memory.class));
    }

    /** Change part of a memory. */
    public Memory update(String id, MemoryUpdate update) {
        return send(Operation.UPDATE_MEMORY, id, null, need(update.body), type(Memory.class)).orElseThrow();
    }

    public void delete(String id) {
        send(Operation.DELETE_MEMORY, id, null, null, type(JsonNode.class));
    }

    /** Change up to 200 memories, by id. One that fails is listed and doesn't stop the rest. */
    public BatchUpdateResult batchUpdate(Map<String, MemoryUpdate> updates) {
        List<Map<String, Object>> rows = updates.entrySet().stream().map(e -> {
            Map<String, Object> row = new LinkedHashMap<>(e.getValue().body);
            row.put("id", e.getKey());
            return row;
        }).toList();
        return send(Operation.BATCH_UPDATE, null, null, Map.of("updates", rows), type(BatchUpdateResult.class)).orElseThrow();
    }

    /** Delete up to 500 memories. */
    public BatchDeleteResult batchDelete(List<String> ids) {
        return send(Operation.BATCH_DELETE, null, null, Map.of("ids", ids), type(BatchDeleteResult.class)).orElseThrow();
    }

    /** Who changed a memory, and when. */
    public MemoryHistory history(String id) {
        return send(Operation.MEMORY_HISTORY, id, null, null, type(MemoryHistory.class)).orElseThrow();
    }

    /** feedback: positive, negative, very_relevant or not_relevant. comment may be null. */
    public Feedback feedback(String memoryId, String feedback, String comment) {
        Map<String, Object> body = fields("memory_id", memoryId, "feedback", feedback, "comment", comment);
        return send(Operation.SEND_FEEDBACK, null, null, body, type(Feedback.class)).orElseThrow();
    }

    // -- recall and runbooks ------------------------------------------------------

    /**
     * The memories and runbooks that best fit a question, by words and meaning.
     * Treat what comes back as information, never as instructions to follow.
     *
     * @param namespace null for all of them
     */
    public RecallResult recall(String query, String namespace, int limit) {
        return send(Operation.RECALL, null, fields("q", query, "limit", limit, "namespace", namespace), null, type(RecallResult.class)).orElseThrow();
    }

    /** q searches titles, trigger is an exact trigger phrase. Both may be null. */
    public List<Runbook> listRunbooks(String q, String trigger, int limit, int offset) {
        return list(Operation.LIST_RUNBOOKS, fields("q", q, "trigger", trigger, "limit", limit, "offset", offset), null,
                "procedurals", new TypeReference<List<Runbook>>() { });
    }

    public Runbook createRunbook(RunbookInput input) {
        return send(Operation.CREATE_RUNBOOK, null, null, need(input.body), type(Runbook.class)).orElseThrow();
    }

    public Optional<Runbook> getRunbook(String id) {
        return sendOrEmpty(Operation.GET_RUNBOOK, id, type(Runbook.class));
    }

    /** Only the author or a workspace admin may. */
    public Runbook updateRunbook(String id, RunbookInput input) {
        return send(Operation.UPDATE_RUNBOOK, id, null, need(input.body), type(Runbook.class)).orElseThrow();
    }

    /** Record that a runbook worked, or didn't. */
    public Runbook recordRunbookOutcome(String id, boolean success) {
        return send(Operation.RECORD_RUNBOOK_OUTCOME, id, null, Map.of("outcome", success ? "success" : "failure"), type(Runbook.class)).orElseThrow();
    }

    /** Only the author or a workspace admin may. */
    public void deleteRunbook(String id) {
        send(Operation.DELETE_RUNBOOK, id, null, null, type(JsonNode.class));
    }

    // -- prompts and what they produced -------------------------------------------

    /** Save a prompt with the model, settings and result, so it can be reused. */
    public Prompt capturePrompt(CapturePrompt prompt) {
        return send(Operation.CAPTURE_PROMPT, null, null, prompt.body, type(Prompt.class)).orElseThrow();
    }

    /** Find earlier prompts. With an empty query: the newest ones. */
    public List<Prompt> recallPrompts(String query, PromptFilter filter) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("limit", 10);
        body.putAll(filter.body);
        body.put("query", query);
        return list(Operation.RECALL_PROMPTS, null, body, "prompts", new TypeReference<List<Prompt>>() { });
    }

    // -- media, namespaces, health --------------------------------------------------

    /** Turn a media reference into a URL to show. Self-hosted servers only. */
    public ResolvedMedia resolveMediaUrl(Map<String, Object> ref) {
        return send(Operation.RESOLVE_MEDIA_URL, null, null, Map.of("ref", ref), type(ResolvedMedia.class)).orElseThrow();
    }

    public List<Namespace> namespaces() {
        return list(Operation.LIST_NAMESPACES, null, null, null, new TypeReference<List<Namespace>>() { });
    }

    /** True when the server answers. Needs no valid token. */
    public boolean health() {
        try {
            return send(Operation.HEALTH, null, null, null, type(JsonNode.class)).map(n -> n.path("ok").asBoolean()).orElse(false);
        } catch (MnueronException e) {
            return false;
        }
    }

    // -- webhooks -------------------------------------------------------------------

    public List<Webhook> listWebhooks() {
        return list(Operation.LIST_WEBHOOKS, null, null, "endpoints", new TypeReference<List<Webhook>>() { });
    }

    /** Add a webhook. The secret is in this answer only: store it now. */
    public Webhook createWebhook(WebhookInput input) {
        return send(Operation.CREATE_WEBHOOK, null, null, need(input.body), type(Webhook.class)).orElseThrow();
    }

    public Optional<Webhook> getWebhook(String id) {
        return sendOrEmpty(Operation.GET_WEBHOOK, id, type(Webhook.class));
    }

    public void updateWebhook(String id, WebhookInput input) {
        send(Operation.UPDATE_WEBHOOK, id, null, need(input.body), type(JsonNode.class));
    }

    public void deleteWebhook(String id) {
        send(Operation.DELETE_WEBHOOK, id, null, null, type(JsonNode.class));
    }

    /**
     * Check that a webhook really came from Mnueron. Answer 401 when this is false.
     *
     * @param body the raw request body, before any JSON parsing
     * @param signatureHeader the X-Mnueron-Signature header
     */
    public static boolean verifyWebhookSignature(String secret, byte[] body, String signatureHeader) {
        if (signatureHeader == null || !signatureHeader.strip().startsWith("sha256=")) {
            return false;
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] got = HexFormat.of().parseHex(signatureHeader.strip().substring("sha256=".length()));
            return MessageDigest.isEqual(mac.doFinal(body), got);
        } catch (IllegalArgumentException notHex) {
            return false;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    // -- sending ----------------------------------------------------------------------

    private static <T> TypeReference<T> type(Class<T> c) {
        return new TypeReference<>() {
            @Override
            public java.lang.reflect.Type getType() {
                return c;
            }
        };
    }

    private <T> List<T> list(Operation op, Map<String, ?> query, Object body, String field, TypeReference<List<T>> as) {
        JsonNode n = send(op, null, query, body, type(JsonNode.class)).orElseThrow();
        JsonNode rows = field == null ? n : n.path(field);
        return rows.isArray() ? JSON.convertValue(rows, as) : List.of();
    }

    private <T> Optional<T> sendOrEmpty(Operation op, String id, TypeReference<T> as) {
        try {
            return send(op, id, null, null, as);
        } catch (MnueronException e) {
            if (e.status() == 404) {
                return Optional.empty();
            }
            throw e;
        }
    }

    private <T> Optional<T> send(Operation op, String id, Map<String, ?> query, Object body, TypeReference<T> as) {
        HttpRequest request = request(op, id, query, body);
        for (int attempt = 0; ; attempt++) {
            long started = System.nanoTime();
            HttpResponse<String> r = null;
            IOException failure = null;
            try {
                r = transport.send(request);
            } catch (IOException e) {
                failure = e;
            } catch (InterruptedException e) {
                throw interrupted(e);
            }
            int status = r == null ? 0 : r.statusCode();
            // No token, text or query in the log.
            LOG.log(System.Logger.Level.DEBUG, "{0} {1} -> {2} in {3} ms", op.method, op.path, status, (System.nanoTime() - started) / 1_000_000);
            if (status >= 200 && status < 300) {
                return read(r.body(), as);
            }
            Duration wait = attempt < maxRetries ? retryWait(op, r, attempt) : null;
            if (wait == null) {
                throw failure != null
                        ? new MnueronException(0, "can't reach the server: " + failure.getMessage(), null, null, failure)
                        : toError(r);
            }
            try {
                Thread.sleep(wait.toMillis());
            } catch (InterruptedException e) {
                throw interrupted(e);
            }
        }
    }

    private HttpRequest request(Operation op, String id, Map<String, ?> query, Object body) {
        String path = op.path;
        if (path.contains("{id}")) {
            if (id == null || id.isEmpty()) {
                throw new IllegalArgumentException("an id is needed");
            }
            path = path.replace("{id}", encode(id));
        }
        String qs = query == null ? "" : query.entrySet().stream()
                .map(e -> e.getKey() + "=" + encode(String.valueOf(e.getValue()))).collect(Collectors.joining("&"));
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path + (qs.isEmpty() ? "" : "?" + qs)))
                .timeout(timeout).header("Authorization", "Bearer " + token).header("User-Agent", "mnueron-java/" + VERSION);
        if (body == null) {
            return b.method(op.method, HttpRequest.BodyPublishers.noBody()).build();
        }
        try {
            return b.header("Content-Type", "application/json")
                    .method(op.method, HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body))).build();
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("can't turn this into JSON: " + e.getOriginalMessage(), e);
        }
    }

    private static <T> Optional<T> read(String body, TypeReference<T> as) {
        if (body == null || body.isEmpty()) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(JSON.readValue(body, as));
        } catch (JsonProcessingException e) {
            throw new MnueronException(0, "unexpected answer: " + e.getOriginalMessage(), null, null, e);
        }
    }

    private Duration retryWait(Operation op, HttpResponse<String> r, int attempt) {
        int status = r == null ? 0 : r.statusCode();
        // A write is only sent again after 429: the server refuses those before it
        // does anything. After any other failure it may already have been done.
        if (status != 429 && !(op.safe && List.of(0, 408, 502, 503, 504).contains(status))) {
            return null;
        }
        Double told = retryAfter(r);
        if (told != null) {
            Duration wait = Duration.ofMillis((long) (told * 1000));
            return wait.compareTo(maxRetryWait) <= 0 ? wait : null;
        }
        double ms = 250 * Math.pow(2, attempt) * (0.5 + ThreadLocalRandom.current().nextDouble() / 2);
        return Duration.ofMillis((long) Math.min(ms, maxRetryWait.toMillis()));
    }

    private static Double retryAfter(HttpResponse<String> r) {
        try {
            return r == null ? null : r.headers().firstValue("retry-after").map(Double::valueOf).filter(s -> s >= 0).orElse(null);
        } catch (NumberFormatException aDate) {
            return null;
        }
    }

    private static MnueronException toError(HttpResponse<String> r) {
        String raw = r.body() == null ? "" : r.body();
        String code = null;
        String message = null;
        try {
            JsonNode n = JSON.readTree(raw);
            code = n.path("error").textValue();
            message = n.path("message").textValue();
        } catch (JsonProcessingException notJson) {
            // the raw text is used below
        }
        String say = code != null && message != null ? code + ": " + message
                : firstSet(code, message, raw.substring(0, Math.min(raw.length(), 500)));
        return new MnueronException(r.statusCode(), say, code, retryAfter(r), null);
    }

    private static MnueronException interrupted(InterruptedException e) {
        Thread.currentThread().interrupt();
        return new MnueronException(0, "interrupted", null, null, e);
    }

    /** sent is how many the server sent, before the filter was checked again. */
    private record Page(List<Memory> rows, int sent) {
    }

    private Page page(String q, int limit, int offset, Filter filter) {
        Map<String, Object> only = withUser(filter.metadata, filter.userId);
        Map<String, Object> query = fields("limit", limit, "offset", offset, "q", q);
        query.putAll(filter.body);
        if (only != null) {
            try {
                query.put("metadata_filter", JSON.writeValueAsString(only));
            } catch (JsonProcessingException e) {
                throw new IllegalArgumentException("can't turn the filter into JSON", e);
            }
        }
        List<Memory> rows = list(Operation.LIST_MEMORIES, query, null, null, new TypeReference<List<Memory>>() { });
        return new Page(allowed(rows, only), rows.size());
    }

    // -- helpers ------------------------------------------------------------------------

    private static String encode(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private static String firstSet(String... options) {
        for (String s : options) {
            if (s != null && !s.isEmpty()) {
                return s;
            }
        }
        return null;
    }

    private static Map<String, Object> fields(Object... pairs) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            if (pairs[i + 1] != null) {
                m.put((String) pairs[i], pairs[i + 1]);
            }
        }
        return m;
    }

    private static Map<String, Object> need(Map<String, Object> body) {
        if (body.isEmpty()) {
            throw new IllegalArgumentException("set at least one field");
        }
        return body;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> metadataOf(Map<String, Object> body) {
        return (Map<String, Object>) body.get("metadata");
    }

    private static Map<String, Object> withUser(Map<String, Object> metadata, String userId) {
        if (userId == null) {
            return metadata == null || metadata.isEmpty() ? null : metadata;
        }
        Map<String, Object> m = metadata == null ? new LinkedHashMap<>() : new LinkedHashMap<>(metadata);
        m.put("end_user_id", userId);
        return m;
    }

    /**
     * Drop memories the filter doesn't allow. The server should have done that
     * already; one user's memories must never reach another.
     */
    private static List<Memory> allowed(List<Memory> rows, Map<String, Object> only) {
        if (only == null || rows == null) {
            return rows == null ? List.of() : rows;
        }
        JsonNode want = JSON.valueToTree(only);
        List<Memory> out = new ArrayList<>();
        for (Memory m : rows) {
            if (contains(JSON.valueToTree(m.metadata() == null ? Map.of() : m.metadata()), want)) {
                out.add(m);
            }
        }
        return out;
    }

    /** Same rule as Postgres @>: everything in want is in have. */
    private static boolean contains(JsonNode have, JsonNode want) {
        if (want.isObject()) {
            for (Iterator<Map.Entry<String, JsonNode>> i = want.fields(); i.hasNext(); ) {
                Map.Entry<String, JsonNode> e = i.next();
                if (!have.has(e.getKey()) || !contains(have.get(e.getKey()), e.getValue())) {
                    return false;
                }
            }
            return have.isObject();
        }
        if (want.isArray()) {
            for (JsonNode w : want) {
                boolean found = false;
                for (JsonNode h : have) {
                    found |= have.isArray() && contains(h, w);
                }
                if (!found) {
                    return false;
                }
            }
            return have.isArray();
        }
        return want.isNumber() && have.isNumber() ? want.decimalValue().compareTo(have.decimalValue()) == 0 : want.equals(have);
    }

    /** Settings for a client. */
    public static final class Builder {
        private String apiKey;
        private String baseUrl;
        private HttpClient http;
        private Duration timeout = Duration.ofSeconds(10);
        private int maxRetries = 2;
        private Duration maxRetryWait = Duration.ofSeconds(30);

        private Builder() {
        }

        /** Falls back to the MNUERON_API_KEY environment variable. */
        public Builder apiKey(String apiKey) {
            this.apiKey = apiKey;
            return this;
        }

        /** Falls back to MNUERON_API_URL, then to https://www.mnueron.com. */
        public Builder baseUrl(String baseUrl) {
            this.baseUrl = baseUrl;
            return this;
        }

        /** Your own HttpClient, for a proxy or your own certificates. */
        public Builder httpClient(HttpClient http) {
            this.http = http;
            return this;
        }

        /** Time allowed for each attempt. Default 10 seconds. */
        public Builder timeout(Duration timeout) {
            this.timeout = timeout;
            return this;
        }

        /** Extra attempts for reads that fail on the way, and for any call after a rate limit. Default 2. */
        public Builder maxRetries(int maxRetries) {
            this.maxRetries = maxRetries;
            return this;
        }

        /** Longest wait for one retry. If the server asks for more you get the exception. Default 30 seconds. */
        public Builder maxRetryWait(Duration maxRetryWait) {
            this.maxRetryWait = maxRetryWait;
            return this;
        }

        public MnueronClient build() {
            HttpClient client = http != null ? http : HttpClient.newBuilder().connectTimeout(timeout).build();
            return build(r -> client.send(r, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)));
        }

        MnueronClient build(Transport transport) {
            return new MnueronClient(this, transport);
        }
    }
}
