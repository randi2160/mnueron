// Generated from openapi.yaml by contracts/generate.mjs. Do not edit.
package com.mnueron;

enum Operation {
    BATCH_DELETE("DELETE", "/api/memories/batch", false),
    BATCH_UPDATE("PUT", "/api/memories/batch", false),
    BULK_SEARCH("POST", "/api/memories/search/bulk", true),
    CAPTURE_PROMPT("POST", "/api/prompts/capture", false),
    CREATE_DOC("POST", "/api/docs", false),
    CREATE_RUNBOOK("POST", "/api/procedural", false),
    CREATE_WEBHOOK("POST", "/api/webhooks", false),
    DELETE_DOC("DELETE", "/api/docs/{id}", false),
    DELETE_MEMORY("DELETE", "/api/memories/{id}", false),
    DELETE_RUNBOOK("DELETE", "/api/procedural/{id}", false),
    DELETE_WEBHOOK("DELETE", "/api/webhooks/{id}", false),
    GET_DOC("GET", "/api/docs/{slug}", true),
    GET_MEMORY("GET", "/api/memories/{id}", true),
    GET_RUNBOOK("GET", "/api/procedural/{id}", true),
    GET_WEBHOOK("GET", "/api/webhooks/{id}", true),
    HEALTH("GET", "/api/health", true),
    LIST_DOCS("GET", "/api/docs", true),
    LIST_MEMORIES("GET", "/api/memories", true),
    LIST_NAMESPACES("GET", "/api/namespaces", true),
    LIST_RUNBOOKS("GET", "/api/procedural", true),
    LIST_WEBHOOKS("GET", "/api/webhooks", true),
    MEMORY_HISTORY("GET", "/api/memories/{id}/history", true),
    RECALL("GET", "/api/recall/unified", true),
    RECALL_PROMPTS("POST", "/api/prompts/recall", true),
    RECORD_RUNBOOK_OUTCOME("POST", "/api/procedural/{id}", false),
    RESOLVE_MEDIA_URL("POST", "/api/media/resolve", true),
    SAVE_MEMORY("POST", "/api/memories", false),
    SEARCH_MEMORIES("POST", "/api/memories/search", true),
    SEND_FEEDBACK("POST", "/api/memories/feedback", false),
    UPDATE_DOC("PATCH", "/api/docs/{id}", false),
    UPDATE_MEMORY("PATCH", "/api/memories/{id}", false),
    UPDATE_RUNBOOK("PATCH", "/api/procedural/{id}", false),
    UPDATE_WEBHOOK("PUT", "/api/webhooks/{id}", false);

    static final String CONTRACT_VERSION = "1.0.0";
    final String method;
    final String path;
    final boolean safe;

    Operation(String method, String path, boolean safe) {
        this.method = method;
        this.path = path;
        this.safe = safe;
    }
}
