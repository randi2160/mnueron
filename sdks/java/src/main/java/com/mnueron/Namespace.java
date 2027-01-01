package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** A group of memories. The hosted service always sends a count of 0; counting is too slow per call. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Namespace(
        String name,
        long count,
        @JsonProperty("last_updated") long lastUpdated,
        boolean hidden) {
}
