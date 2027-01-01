package com.mnueron;

import java.util.LinkedHashMap;
import java.util.Map;

/** Narrows down a search or a list. Times are epoch milliseconds. */
public final class Filter {
    final Map<String, Object> body = new LinkedHashMap<>();
    Map<String, Object> metadata;
    String userId;

    /** Only memories whose metadata contains all of this. */
    public Filter metadata(Map<String, Object> metadata) {
        this.metadata = metadata;
        return this;
    }

    /** Only memories saved with this userId. */
    public Filter userId(String userId) {
        this.userId = userId;
        return this;
    }

    public Filter namespace(String namespace) {
        body.put("namespace", namespace);
        return this;
    }

    public Filter createdAfter(long createdAfter) {
        body.put("created_after", createdAfter);
        return this;
    }

    public Filter createdBefore(long createdBefore) {
        body.put("created_before", createdBefore);
        return this;
    }

    public Filter updatedAfter(long updatedAfter) {
        body.put("updated_after", updatedAfter);
        return this;
    }

    public Filter updatedBefore(long updatedBefore) {
        body.put("updated_before", updatedBefore);
        return this;
    }
}
