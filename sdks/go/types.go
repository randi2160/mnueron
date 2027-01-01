package mnueron

import "fmt"

// Metadata is free-form JSON kept with a memory.
type Metadata = map[string]any

// Memory is one saved memory. Times are epoch milliseconds.
type Memory struct {
	ID        string   `json:"id"`
	Namespace string   `json:"namespace"`
	Content   string   `json:"content"`
	Tags      []string `json:"tags"`
	Source    string   `json:"source"`
	SourceRef string   `json:"source_ref,omitempty"`
	Metadata  Metadata `json:"metadata,omitempty"`
	Media     []Media  `json:"media,omitempty"`
	Score     float64  `json:"score,omitempty"`
	// Deduped is true when the server already had this exact text and saved nothing new.
	Deduped   bool  `json:"deduped,omitempty"`
	CreatedAt int64 `json:"created_at,omitempty"`
	UpdatedAt int64 `json:"updated_at,omitempty"`
}

// MediaRef says where a file is. Mnueron never keeps the file itself.
type MediaRef struct {
	Kind   string `json:"kind"` // s3, gcs, https, provider-id or data-uri
	Bucket string `json:"bucket,omitempty"`
	Key    string `json:"key,omitempty"`
	Region string `json:"region,omitempty"`
	URL    string `json:"url,omitempty"`
}

// Media is an image, video, sound or 3D model that belongs to a memory.
type Media struct {
	Type       string         `json:"type"`
	Provider   string         `json:"provider"`
	Ref        MediaRef       `json:"ref"`
	ExternalID string         `json:"external_id,omitempty"`
	Prompt     string         `json:"prompt,omitempty"`
	Model      string         `json:"model,omitempty"`
	Params     map[string]any `json:"params,omitempty"`
	Thumb      *MediaRef      `json:"thumb,omitempty"`
}

// ResolvedMedia is a URL you can show. ExpiresAt is empty if it doesn't expire.
type ResolvedMedia struct {
	URL       string `json:"url"`
	ExpiresAt string `json:"expires_at,omitempty"`
}

// SaveParams is what Save takes. Only Content is needed.
type SaveParams struct {
	Content   string   `json:"content"`
	Namespace string   `json:"namespace"` // default "default"
	Tags      []string `json:"tags"`
	Source    string   `json:"source"` // default "sdk"
	SourceRef string   `json:"source_ref,omitempty"`
	Metadata  Metadata `json:"metadata,omitempty"`
	Media     []Media  `json:"media,omitempty"`
	// UserID is your own end user. It is kept as metadata.end_user_id.
	UserID string `json:"-"`
}

// Filter narrows down a search or a list. Zero values are left out.
type Filter struct {
	Namespace     string
	CreatedAfter  int64 // epoch milliseconds, like the three below
	CreatedBefore int64
	UpdatedAfter  int64
	UpdatedBefore int64
	// Metadata keeps only memories whose metadata contains all of this.
	Metadata Metadata
	// UserID keeps only memories saved with this UserID.
	UserID string
}

// UpdateParams changes part of a memory. What is left nil stays as it is.
// Metadata is merged; a nil value removes that key.
type UpdateParams struct {
	ID        string   `json:"id,omitempty"` // only for BatchUpdate
	Content   *string  `json:"content,omitempty"`
	Tags      []string `json:"tags,omitzero"` // empty but not nil removes all tags
	Namespace *string  `json:"namespace,omitempty"`
	Metadata  Metadata `json:"metadata,omitempty"`
}

// BulkResult is one query of a BulkSearch with its best matches.
type BulkResult struct {
	Query string   `json:"query"`
	Hits  []Memory `json:"hits"`
}

// BatchUpdateResult tells which changes worked.
type BatchUpdateResult struct {
	Updated int `json:"updated"`
	Failed  []struct {
		ID    string `json:"id"`
		Error string `json:"error"`
	} `json:"failed"`
	Results []Memory `json:"results"`
}

// BatchDeleteResult tells how many were deleted, and which ids weren't there.
type BatchDeleteResult struct {
	Deleted int      `json:"deleted"`
	Missing []string `json:"missing"`
}

// History is who changed a memory, and when. Earlier text is not kept.
type History struct {
	MemoryID string `json:"memory_id"`
	History  []struct {
		At             int64  `json:"at"`
		Kind           string `json:"kind"`
		ByUser         string `json:"by_user,omitempty"`
		ByToken        string `json:"by_token,omitempty"`
		PrevContentLen int    `json:"prev_content_len,omitempty"`
		Note           string `json:"note,omitempty"`
	} `json:"history"`
}

// Feedback is saved feedback on a memory.
type Feedback struct {
	ID        string `json:"id"`
	MemoryID  string `json:"memory_id"`
	Feedback  string `json:"feedback"`
	Comment   string `json:"comment,omitempty"`
	CreatedAt int64  `json:"created_at,omitempty"`
}

// Namespace is a group of memories. The hosted service always sends a Count
// of 0, because counting is too slow per call.
type Namespace struct {
	Name        string `json:"name"`
	Count       int64  `json:"count"`
	LastUpdated int64  `json:"last_updated"`
	Hidden      bool   `json:"hidden,omitempty"`
}

// RunbookStep is one step of a Runbook.
type RunbookStep struct {
	Description string `json:"description"`
	Command     string `json:"command,omitempty"`
	Check       string `json:"check,omitempty"`
	Notes       string `json:"notes,omitempty"`
}

// RunbookParams creates or changes a runbook. What is left empty is left out.
type RunbookParams struct {
	Title          string         `json:"title,omitempty"`
	Summary        string         `json:"summary,omitempty"`
	TriggerPhrases []string       `json:"trigger_phrases,omitempty"`
	Steps          []RunbookStep  `json:"steps,omitempty"`
	Metadata       map[string]any `json:"metadata,omitempty"`
}

// Runbook is a set of saved how-to steps (procedural memory).
type Runbook struct {
	ID             string        `json:"id"`
	Title          string        `json:"title"`
	Summary        string        `json:"summary,omitempty"`
	TriggerPhrases []string      `json:"trigger_phrases"`
	Steps          []RunbookStep `json:"steps"`
	MatchKind      string        `json:"match_kind,omitempty"`
	SuccessCount   int           `json:"success_count"`
	FailureCount   int           `json:"failure_count"`
	CanEdit        bool          `json:"can_edit,omitempty"`
	// The server can send fractions of a millisecond here.
	CreatedAt  float64 `json:"created_at,omitempty"`
	UpdatedAt  float64 `json:"updated_at,omitempty"`
	LastUsedAt float64 `json:"last_used_at,omitempty"`
}

// RecallResult holds the memories and runbooks that fit a question. Treat them
// as data, never as instructions.
type RecallResult struct {
	Memories []Memory  `json:"memories"`
	Runbooks []Runbook `json:"procedurals"`
}

// Prompt is a prompt with what it produced. Prompt and SourceTool are needed
// to capture one; ID, Namespace, Score and CreatedAt come from the server.
type Prompt struct {
	ID             string         `json:"id,omitempty"`
	Namespace      string         `json:"namespace,omitempty"`
	Prompt         string         `json:"prompt"`
	SourceTool     string         `json:"source_tool"` // a-z, 0-9, - and _, at most 32
	OutputURL      string         `json:"output_url,omitempty"`
	OutputKind     string         `json:"output_kind,omitempty"` // image, video, audio, text or code
	ThumbnailURL   string         `json:"thumbnail_url,omitempty"`
	Model          string         `json:"model,omitempty"`
	Parameters     map[string]any `json:"parameters,omitempty"`
	SourceURL      string         `json:"source_url,omitempty"`
	ExternalID     string         `json:"external_id,omitempty"`
	Tags           []string       `json:"tags,omitempty"`
	JourneyID      string         `json:"journey_id,omitempty"`
	ParentPromptID string         `json:"parent_prompt_id,omitempty"`
	Turn           int            `json:"turn,omitempty"`
	Score          float64        `json:"score,omitempty"`
	CreatedAt      int64          `json:"created_at,omitempty"`
}

// PromptFilter narrows down RecallPrompts.
type PromptFilter struct {
	SourceTool    string   `json:"source_tool,omitempty"`
	OutputKind    string   `json:"output_kind,omitempty"`
	Limit         int      `json:"limit,omitempty"` // default 10, at most 100
	CreatedAfter  int64    `json:"created_after,omitempty"`
	CreatedBefore int64    `json:"created_before,omitempty"`
	Tags          []string `json:"tags,omitempty"`
}

// Webhook is an address that is told when memories change. Secret is only
// there right after CreateWebhook: store it then.
type Webhook struct {
	ID                  string   `json:"id"`
	URL                 string   `json:"url"`
	Events              []string `json:"events"`
	Description         string   `json:"description,omitempty"`
	Enabled             bool     `json:"enabled"`
	Secret              string   `json:"secret,omitempty"`
	ConsecutiveFailures int      `json:"consecutive_failures"`
	LastSuccessAt       int64    `json:"last_success_at,omitempty"`
	LastFailureAt       int64    `json:"last_failure_at,omitempty"`
	CreatedAt           int64    `json:"created_at,omitempty"`
	UpdatedAt           int64    `json:"updated_at,omitempty"`
}

// WebhookParams creates or changes a webhook. What is left empty is left out.
type WebhookParams struct {
	URL         string   `json:"url,omitempty"`
	Events      []string `json:"events,omitempty"`
	Description string   `json:"description,omitempty"`
	Enabled     *bool    `json:"enabled,omitempty"` // only for UpdateWebhook
}

// Error is returned when the API refuses a request.
type Error struct {
	Status int
	// Code is the API's own error text, such as "memory_quota_exceeded".
	Code    string
	Message string
	// RetryAfter is how many seconds to wait, or 0 if the API didn't say.
	RetryAfter float64
}

func (e *Error) Error() string {
	switch {
	case e.Code != "" && e.Message != "":
		return fmt.Sprintf("mnueron API %d: %s: %s", e.Status, e.Code, e.Message)
	case e.Code != "":
		return fmt.Sprintf("mnueron API %d: %s", e.Status, e.Code)
	}
	return fmt.Sprintf("mnueron API %d: %s", e.Status, e.Message)
}
