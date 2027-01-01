package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** Saved feedback on a memory. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Feedback(
        String id,
        @JsonProperty("memory_id") String memoryId,
        String feedback,
        String comment,
        @JsonProperty("created_at") Long createdAt) {
}
