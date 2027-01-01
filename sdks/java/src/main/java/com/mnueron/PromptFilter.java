package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Narrows down recallPrompts. */
public final class PromptFilter {
    final Map<String, Object> body = new LinkedHashMap<>();

    public PromptFilter sourceTool(String sourceTool) {
        body.put("source_tool", sourceTool);
        return this;
    }

    public PromptFilter outputKind(String outputKind) {
        body.put("output_kind", outputKind);
        return this;
    }

    /** Default 10, at most 100. */
    public PromptFilter limit(int limit) {
        body.put("limit", limit);
        return this;
    }

    public PromptFilter createdAfter(long createdAfter) {
        body.put("created_after", createdAfter);
        return this;
    }

    public PromptFilter createdBefore(long createdBefore) {
        body.put("created_before", createdBefore);
        return this;
    }

    public PromptFilter tags(Collection<String> tags) {
        body.put("tags", List.copyOf(tags));
        return this;
    }
}
