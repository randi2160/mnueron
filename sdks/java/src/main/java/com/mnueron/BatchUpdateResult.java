package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

/** Which changes of a batch worked. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record BatchUpdateResult(
        int updated,
        List<Failure> failed,
        List<Memory> results) {

    /** One change that didn't work. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Failure(String id, String error) {
    }
}
