package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

/** A saved prompt with what it produced. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Prompt(
        String id,
        String namespace,
        String prompt,
        @JsonProperty("source_tool") String sourceTool,
        @JsonProperty("output_url") String outputUrl,
        @JsonProperty("output_kind") String outputKind,
        @JsonProperty("thumbnail_url") String thumbnailUrl,
        String model,
        Map<String, Object> parameters,
        @JsonProperty("source_url") String sourceUrl,
        @JsonProperty("external_id") String externalId,
        List<String> tags,
        Double score,
        @JsonProperty("created_at") Long createdAt) {
}
