package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Changes part of a memory. What you don't set stays as it is. */
public final class MemoryUpdate {
    final Map<String, Object> body = new LinkedHashMap<>();

    public MemoryUpdate content(String content) {
        body.put("content", content);
        return this;
    }

    public MemoryUpdate tags(Collection<String> tags) {
        body.put("tags", List.copyOf(tags));
        return this;
    }

    public MemoryUpdate namespace(String namespace) {
        body.put("namespace", namespace);
        return this;
    }

    /** Merged into what is there. A null value removes that key. */
    public MemoryUpdate metadata(Map<String, Object> metadata) {
        body.put("metadata", metadata);
        return this;
    }
}
