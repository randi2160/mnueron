package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Creates or changes a runbook. A new one needs a title. */
public final class RunbookInput {
    final Map<String, Object> body = new LinkedHashMap<>();

    public RunbookInput title(String title) {
        body.put("title", title);
        return this;
    }

    public RunbookInput summary(String summary) {
        body.put("summary", summary);
        return this;
    }

    public RunbookInput triggerPhrases(Collection<String> triggerPhrases) {
        body.put("trigger_phrases", List.copyOf(triggerPhrases));
        return this;
    }

    public RunbookInput steps(List<RunbookStep> steps) {
        body.put("steps", steps);
        return this;
    }

    public RunbookInput metadata(Map<String, Object> metadata) {
        body.put("metadata", metadata);
        return this;
    }
}
