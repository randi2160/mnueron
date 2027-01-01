package com.mnueron;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/** Runs the shared SDK fixtures (contracts/fixtures) over real HTTP on this computer. */
class ConformanceTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    private static JsonNode data() throws IOException {
        return JSON.readTree(Path.of(System.getProperty("fixtures", "../../contracts/fixtures/conformance.json")).toFile());
    }

    @TestFactory
    Stream<DynamicTest> cases() throws IOException {
        return StreamSupport.stream(data().get("cases").spliterator(), false)
                .map(c -> DynamicTest.dynamicTest(c.get("id").asText(), () -> conform(c)));
    }

    private void conform(JsonNode c) throws IOException {
        ArrayDeque<JsonNode> left = new ArrayDeque<>();
        c.get("exchanges").forEach(left::add);
        List<String> problems = new ArrayList<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", h -> answer(h, left, problems));
        server.start();
        try {
            MnueronClient client = MnueronClient.builder().apiKey("synthetic")
                    .baseUrl("http://127.0.0.1:" + server.getAddress().getPort())
                    .maxRetries(c.at("/options/max_retries").asInt(2)).build();
            JsonNode want = c.at("/expect/error");
            if (want.isMissingNode()) {
                subset(c.at("/expect/result"), JSON.valueToTree(call(client, c.get("call").asText(), c.get("args"))), "result");
            } else {
                MnueronException e = assertThrows(MnueronException.class, () -> call(client, c.get("call").asText(), c.get("args")));
                assertEquals(want.get("status").asInt(), e.status());
                if (want.has("code")) {
                    assertEquals(want.get("code").asText(), e.code());
                }
                if (want.has("retry_after")) {
                    assertEquals(want.get("retry_after").asDouble(), e.retryAfter());
                }
                assertTrue(e.getMessage().contains(want.path("message_contains").asText("")), e.getMessage());
            }
        } finally {
            server.stop(0);
        }
        assertEquals(List.of(), problems);
        assertEquals(0, left.size(), "requests never made");
    }

    private static void answer(HttpExchange h, ArrayDeque<JsonNode> left, List<String> problems) throws IOException {
        JsonNode ex = left.poll();
        URI uri = h.getRequestURI();
        if (ex == null) {
            problems.add("unexpected extra request: " + h.getRequestMethod() + " " + uri);
            h.close();
            return;
        }
        JsonNode q = ex.get("request");
        byte[] sent = h.getRequestBody().readAllBytes();
        check(problems, q.get("method").asText() + " " + q.get("path").asText(), h.getRequestMethod() + " " + uri.getRawPath());
        check(problems, "Bearer synthetic", h.getRequestHeaders().getFirst("Authorization"));
        if (q.has("query")) {
            Map<String, String> got = new LinkedHashMap<>();
            for (String p : uri.getRawQuery().split("&")) {
                got.put(p.split("=", 2)[0], URLDecoder.decode(p.split("=", 2)[1], StandardCharsets.UTF_8));
            }
            check(problems, q.get("query"), JSON.valueToTree(got));
        }
        if (q.has("body")) {
            check(problems, q.get("body"), JSON.readTree(sent));
        }
        if (ex.has("network_error")) {
            h.close(); // hangs up without an answer
            return;
        }
        JsonNode r = ex.get("response");
        r.path("headers").fields().forEachRemaining(e -> h.getResponseHeaders().set(e.getKey(), e.getValue().asText()));
        byte[] body = !r.has("body") ? new byte[0] : r.get("body").isTextual() ? r.get("body").asText().getBytes(StandardCharsets.UTF_8) : JSON.writeValueAsBytes(r.get("body"));
        h.sendResponseHeaders(r.get("status").asInt(), body.length == 0 ? -1 : body.length);
        h.getResponseBody().write(body);
        h.close();
    }

    private static void check(List<String> problems, Object want, Object got) {
        if (!want.equals(got)) {
            problems.add(got + " instead of " + want);
        }
    }

    private static Object call(MnueronClient c, String name, JsonNode a) {
        Filter f = new Filter();
        if (a.has("namespace")) {
            f.namespace(s(a, "namespace"));
        }
        if (a.has("created_after")) {
            f.createdAfter(a.get("created_after").asLong());
        }
        if (a.has("metadata_filter")) {
            f.metadata(map(a.get("metadata_filter")));
        }
        f.userId(s(a, "user_id"));
        switch (name) {
            case "health": return c.health();
            case "save": {
                SaveOptions o = new SaveOptions().userId(s(a, "user_id"));
                if (a.has("namespace")) {
                    o.namespace(s(a, "namespace"));
                }
                if (a.has("tags")) {
                    o.tags(strings(a.get("tags")));
                }
                if (a.has("source_ref")) {
                    o.sourceRef(s(a, "source_ref"));
                }
                if (a.has("metadata")) {
                    o.metadata(map(a.get("metadata")));
                }
                return c.save(s(a, "content"), o);
            }
            case "search": return c.search(s(a, "query"), a.get("k").asInt(), f);
            case "list": return c.list(a.get("limit").asInt(), a.path("offset").asInt(0), f);
            case "list_all": {
                List<Memory> all = new ArrayList<>();
                c.listAll(a.get("page_size").asInt(), f).forEach(all::add);
                return all;
            }
            case "get": return c.get(s(a, "id")).orElse(null);
            case "update": return c.update(s(a, "id"), change(a));
            case "delete": c.delete(s(a, "id")); return null;
            case "bulk_search": return c.bulkSearch(strings(a.get("queries")), a.get("k").asInt(), f);
            case "recall": return c.recall(s(a, "query"), s(a, "namespace"), a.get("limit").asInt());
            case "history": return c.history(s(a, "id"));
            case "batch_update": {
                Map<String, MemoryUpdate> updates = new LinkedHashMap<>();
                a.get("updates").forEach(u -> updates.put(s(u, "id"), change(u)));
                return c.batchUpdate(updates);
            }
            case "batch_delete": return c.batchDelete(strings(a.get("ids")));
            case "feedback": return c.feedback(s(a, "memory_id"), s(a, "feedback"), s(a, "comment"));
            case "namespaces": return c.namespaces();
            case "list_runbooks": return c.listRunbooks(null, s(a, "trigger"), a.get("limit").asInt(), 0);
            case "create_runbook": return c.createRunbook(new RunbookInput().title(s(a, "title")).triggerPhrases(strings(a.get("trigger_phrases")))
                    .steps(JSON.convertValue(a.get("steps"), new TypeReference<List<RunbookStep>>() { })));
            case "get_runbook": return c.getRunbook(s(a, "id")).orElse(null);
            case "record_runbook_outcome": return c.recordRunbookOutcome(s(a, "id"), s(a, "outcome").equals("success"));
            case "delete_runbook": c.deleteRunbook(s(a, "id")); return null;
            case "capture_prompt": return c.capturePrompt(new CapturePrompt(s(a, "prompt"), s(a, "source_tool")).outputUrl(s(a, "output_url"))
                    .outputKind(s(a, "output_kind")).model(s(a, "model")).parameters(map(a.get("parameters"))));
            case "recall_prompts": return c.recallPrompts(s(a, "query"), new PromptFilter().sourceTool(s(a, "source_tool")).limit(a.get("limit").asInt()));
            case "create_webhook": return c.createWebhook(new WebhookInput().url(s(a, "url")).events(strings(a.get("events"))));
            case "list_webhooks": return c.listWebhooks();
            case "get_webhook": return c.getWebhook(s(a, "id")).orElse(null);
            case "update_webhook": c.updateWebhook(s(a, "id"), new WebhookInput().enabled(a.get("enabled").asBoolean())); return null;
            case "delete_webhook": c.deleteWebhook(s(a, "id")); return null;
            default: throw new IllegalArgumentException("no such call in this runner: " + name);
        }
    }

    private static MemoryUpdate change(JsonNode a) {
        MemoryUpdate u = new MemoryUpdate();
        if (a.has("content")) {
            u.content(s(a, "content"));
        }
        if (a.has("tags")) {
            u.tags(strings(a.get("tags")));
        }
        if (a.has("metadata")) {
            u.metadata(map(a.get("metadata")));
        }
        return u;
    }

    private static String s(JsonNode n, String k) {
        return n.path(k).textValue();
    }

    private static List<String> strings(JsonNode n) {
        return JSON.convertValue(n, new TypeReference<List<String>>() { });
    }

    private static Map<String, Object> map(JsonNode n) {
        return JSON.convertValue(n, new TypeReference<Map<String, Object>>() { });
    }

    private static void subset(JsonNode want, JsonNode got, String where) {
        if (want.isObject()) {
            want.fields().forEachRemaining(e -> subset(e.getValue(), got.path(e.getKey()), where + "." + e.getKey()));
        } else if (want.isArray()) {
            assertEquals(want.size(), got.size(), where + " items");
            for (int i = 0; i < want.size(); i++) {
                subset(want.get(i), got.get(i), where + "[" + i + "]");
            }
        } else if (want.isNumber()) {
            assertEquals(want.asDouble(), got.asDouble(), where);
        } else {
            assertEquals(want, got, where);
        }
    }

    @Test
    void signatures() throws IOException {
        for (JsonNode x : data().get("webhook_signatures")) {
            assertEquals(x.get("ok").asBoolean(), MnueronClient.verifyWebhookSignature(
                    s(x, "secret"), s(x, "body").getBytes(StandardCharsets.UTF_8), s(x, "signature")), s(x, "name"));
        }
        assertFalse(MnueronClient.verifyWebhookSignature("x", new byte[0], "sha256=not hex"));
    }

    @Test
    void bareDomainBecomesWww() {
        List<HttpRequest> seen = new ArrayList<>();
        MnueronClient c = MnueronClient.builder().apiKey("synthetic").baseUrl("http://mnueron.com/").maxRetries(0).build(r -> {
            seen.add(r);
            throw new IOException("made-up failure");
        });
        assertEquals(0, assertThrows(MnueronException.class, c::namespaces).status());
        assertEquals("https://www.mnueron.com/api/namespaces", seen.get(0).uri().toString());
    }

    @Test
    void interruptingCancels() {
        MnueronClient c = MnueronClient.builder().apiKey("synthetic").maxRetryWait(Duration.ofMinutes(1)).build(r -> {
            Thread.currentThread().interrupt();
            throw new IOException("made-up failure");
        });
        assertThrows(MnueronException.class, c::namespaces);
        assertTrue(Thread.interrupted(), "the thread stays interrupted");
    }

    @Test
    void secretStaysOutOfToString() {
        assertFalse(new Webhook("w", "u", List.of(), null, true, "hush", 0, null, null, null, null).toString().contains("hush"));
    }
}
