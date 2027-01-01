package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/** An address that is told when memories change. The secret is only there right after createWebhook. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Webhook(
        String id,
        String url,
        List<String> events,
        String description,
        boolean enabled,
        String secret,
        @JsonProperty("consecutive_failures") int consecutiveFailures,
        @JsonProperty("last_success_at") Long lastSuccessAt,
        @JsonProperty("last_failure_at") Long lastFailureAt,
        @JsonProperty("created_at") Long createdAt,
        @JsonProperty("updated_at") Long updatedAt) {

    /** Leaves the secret out, so it can't end up in a log. */
    @Override
    public String toString() {
        return "Webhook[id=" + id + ", url=" + url + ", events=" + events + ", enabled=" + enabled + "]";
    }
}
