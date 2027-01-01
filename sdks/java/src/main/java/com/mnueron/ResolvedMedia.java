package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** A URL you can show. expiresAt is null if it doesn't expire. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ResolvedMedia(
        String url,
        @JsonProperty("expires_at") String expiresAt) {
}
