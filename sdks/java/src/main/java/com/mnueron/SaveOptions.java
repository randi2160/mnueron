package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What goes with a new memory. Everything is optional. */
public final class SaveOptions {
    final Map<String, Object> body = new LinkedHashMap<>();
    String userId;

    /** Your own end user. Kept as metadata.end_user_id. */
    public SaveOptions userId(String userId) {
        this.userId = userId;
        return this;
    }

    /** Default: "default". */
    public SaveOptions namespace(String namespace) {
        body.put("namespace", namespace);
        return this;
    }

    public SaveOptions tags(Collection<String> tags) {
        body.put("tags", List.copyOf(tags));
        return this;
    }

    /** Default: "sdk". */
    public SaveOptions source(String source) {
        body.put("source", source);
        return this;
    }

    /** Your own id for this, such as a job id. */
    public SaveOptions sourceRef(String sourceRef) {
        body.put("source_ref", sourceRef);
        return this;
    }

    public SaveOptions metadata(Map<String, Object> metadata) {
        body.put("metadata", metadata);
        return this;
    }

    /** Media references. Kept by self-hosted servers only. */
    public SaveOptions media(List<Map<String, Object>> media) {
        body.put("media", media);
        return this;
    }
}
