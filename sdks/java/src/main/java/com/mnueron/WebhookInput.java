package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Creates or changes a webhook. A new one needs a url. */
public final class WebhookInput {
    final Map<String, Object> body = new LinkedHashMap<>();

    public WebhookInput url(String url) {
        body.put("url", url);
        return this;
    }

    /** memory.saved, memory.updated, memory.deleted, summary.created or prompt.captured. */
    public WebhookInput events(Collection<String> events) {
        body.put("events", List.copyOf(events));
        return this;
    }

    public WebhookInput description(String description) {
        body.put("description", description);
        return this;
    }

    /** Only when changing one. */
    public WebhookInput enabled(boolean enabled) {
        body.put("enabled", enabled);
        return this;
    }
}
