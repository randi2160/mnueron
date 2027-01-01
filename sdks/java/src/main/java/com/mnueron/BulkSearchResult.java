package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

/** One query of a bulk search with its best matches. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record BulkSearchResult(
        String query,
        List<Memory> hits) {
}
