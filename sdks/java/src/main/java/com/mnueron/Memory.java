package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

/** One saved memory. Times are epoch milliseconds. What the server left out is null. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Memory(
        String id,
        String namespace,
        String content,
        List<String> tags,
        String source,
        @JsonProperty("source_ref") String sourceRef,
        Map<String, Object> metadata,
        List<Map<String, Object>> media,
        Double score,
        boolean deduped,
        @JsonProperty("created_at") Long createdAt,
        @JsonProperty("updated_at") Long updatedAt) {
}
