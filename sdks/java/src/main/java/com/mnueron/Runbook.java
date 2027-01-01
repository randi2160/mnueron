package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/** Saved how-to steps (procedural memory). */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Runbook(
        String id,
        String title,
        String summary,
        @JsonProperty("trigger_phrases") List<String> triggerPhrases,
        List<RunbookStep> steps,
        @JsonProperty("match_kind") String matchKind,
        @JsonProperty("success_count") int successCount,
        @JsonProperty("failure_count") int failureCount,
        @JsonProperty("can_edit") Boolean canEdit,
        @JsonProperty("created_at") Double createdAt,
        @JsonProperty("updated_at") Double updatedAt,
        @JsonProperty("last_used_at") Double lastUsedAt) {
}
