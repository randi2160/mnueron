package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

/** How many were deleted, and which ids weren't there. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record BatchDeleteResult(
        int deleted,
        List<String> missing) {
}
