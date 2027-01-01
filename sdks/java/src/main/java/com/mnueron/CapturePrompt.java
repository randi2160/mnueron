package com.mnueron;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** A prompt to save, with what it produced. */
public final class CapturePrompt {
    final Map<String, Object> body = new LinkedHashMap<>();

    /** sourceTool is a lowercase name: a-z, 0-9, - and _, at most 32 characters. */
    public CapturePrompt(String prompt, String sourceTool) {
        body.put("prompt", prompt);
        body.put("source_tool", sourceTool);
    }

    public CapturePrompt outputUrl(String outputUrl) {
        body.put("output_url", outputUrl);
        return this;
    }

    /** image, video, audio, text or code. */
    public CapturePrompt outputKind(String outputKind) {
        body.put("output_kind", outputKind);
        return this;
    }

    public CapturePrompt thumbnailUrl(String thumbnailUrl) {
        body.put("thumbnail_url", thumbnailUrl);
        return this;
    }

    public CapturePrompt model(String model) {
        body.put("model", model);
        return this;
    }

    public CapturePrompt parameters(Map<String, Object> parameters) {
        body.put("parameters", parameters);
        return this;
    }

    public CapturePrompt sourceUrl(String sourceUrl) {
        body.put("source_url", sourceUrl);
        return this;
    }

    public CapturePrompt externalId(String externalId) {
        body.put("external_id", externalId);
        return this;
    }

    public CapturePrompt tags(Collection<String> tags) {
        body.put("tags", List.copyOf(tags));
        return this;
    }

    public CapturePrompt journeyId(String journeyId) {
        body.put("journey_id", journeyId);
        return this;
    }

    public CapturePrompt parentPromptId(String parentPromptId) {
        body.put("parent_prompt_id", parentPromptId);
        return this;
    }

    public CapturePrompt turn(int turn) {
        body.put("turn", turn);
        return this;
    }
}
