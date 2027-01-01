package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/** Who changed a memory, and when. Earlier text is not kept, only its length. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record MemoryHistory(
        @JsonProperty("memory_id") String memoryId,
        List<Entry> history) {

    /** One event. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Entry(
            long at,
            String kind,
            @JsonProperty("by_user") String byUser,
            @JsonProperty("by_token") String byToken,
            @JsonProperty("prev_content_len") Integer previousLength,
            String note) {
    }
}
