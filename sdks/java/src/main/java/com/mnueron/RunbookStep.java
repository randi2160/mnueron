package com.mnueron;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;

/** One step of a runbook. Only the description is needed. */
@JsonIgnoreProperties(ignoreUnknown = true)
@JsonInclude(JsonInclude.Include.NON_NULL)
public record RunbookStep(String description, String command, String check, String notes) {
    public RunbookStep(String description) {
        this(description, null, null, null);
    }

    public RunbookStep(String description, String command) {
        this(description, command, null, null);
    }
}
