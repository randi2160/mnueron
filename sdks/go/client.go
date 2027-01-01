// Package mnueron is the Go SDK for the Mnueron memory API.
//
//	client, err := mnueron.New(os.Getenv("MNUERON_API_KEY"))
//	_, err = client.Save(ctx, mnueron.SaveParams{Content: "Prefers concise replies", UserID: "user_123"})
//	hits, err := client.Search(ctx, "how does the user like replies?", 5, mnueron.Filter{UserID: "user_123"})
//
// Get a token at https://www.mnueron.com/account-settings/tokens.
package mnueron

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	// Version of this SDK.
	Version = "0.1.0"
	// DefaultBaseURL is the hosted service.
	DefaultBaseURL = "https://www.mnueron.com"
	maxBulkK       = 50
	maxAnswer      = 64 << 20
)

// Client talks to the Mnueron API. It is safe for use by many goroutines.
type Client struct {
	base, token  string
	http         *http.Client
	maxRetries   int
	maxRetryWait time.Duration
	onRequest    func(RequestInfo)
}

// RequestInfo describes one attempt. It holds no token, text or query.
type RequestInfo struct {
	Method, Path string // the path as in the API contract, without ids
	Status       int    // 0 when there was no answer
	Attempt      int
	Duration     time.Duration
}

// Option changes how a Client works.
type Option func(*Client)

// WithBaseURL points the client at another server, such as your own.
func WithBaseURL(u string) Option { return func(c *Client) { c.base = u } }

// WithHTTPClient uses your own http.Client. The default has a 10 second timeout.
func WithHTTPClient(h *http.Client) Option { return func(c *Client) { c.http = h } }

// WithRetries sets how many extra attempts to make (default 2) and the longest
// wait for one of them (default 30 seconds). If the server asks for a longer
// wait you get the *Error, with RetryAfter.
func WithRetries(max int, maxWait time.Duration) Option {
	return func(c *Client) { c.maxRetries, c.maxRetryWait = max, maxWait }
}

// WithRequestHook calls f after every attempt, for logs and metrics.
func WithRequestHook(f func(RequestInfo)) Option { return func(c *Client) { c.onRequest = f } }

// New makes a client. With an empty token it uses MNUERON_API_KEY, and without
// WithBaseURL it uses MNUERON_API_URL if that is set.
func New(token string, opts ...Option) (*Client, error) {
	c := &Client{
		base: os.Getenv("MNUERON_API_URL"), token: token,
		http: &http.Client{Timeout: 10 * time.Second}, maxRetries: 2, maxRetryWait: 30 * time.Second,
	}
	for _, o := range opts {
		o(c)
	}
	for _, name := range []string{"MNUERON_API_KEY", "MNUERON_API_TOKEN"} {
		if c.token == "" {
			c.token = os.Getenv(name)
		}
	}
	if c.token == "" {
		return nil, errors.New("mnueron: no token given and MNUERON_API_KEY is not set")
	}
	if c.base == "" {
		c.base = DefaultBaseURL
	}
	u, err := url.Parse(c.base)
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("mnueron: %q is not a URL", c.base)
	}
	if u.Hostname() == "mnueron.com" { // redirects to www, and the redirect drops the token
		c.base = DefaultBaseURL
	}
	c.base = strings.TrimRight(c.base, "/")
	return c, nil
}

// Save stores one memory.
func (c *Client) Save(ctx context.Context, p SaveParams) (*Memory, error) {
	if p.Namespace == "" {
		p.Namespace = "default"
	}
	if p.Source == "" {
		p.Source = "sdk"
	}
	if p.Tags == nil {
		p.Tags = []string{}
	}
	p.Metadata = withUser(p.Metadata, p.UserID)
	return send[Memory](ctx, c, opSaveMemory, call{body: p})
}

// Search finds memories by keyword, best match first. See Recall for search by
// meaning. k is the most you want back; 0 means 10.
func (c *Client) Search(ctx context.Context, query string, k int, f Filter) ([]Memory, error) {
	if k == 0 {
		k = 10
	}
	if only := withUser(f.Metadata, f.UserID); len(only) > 0 && k <= maxBulkK && f.UpdatedAfter == 0 && f.UpdatedBefore == 0 {
		r, err := c.BulkSearch(ctx, []string{query}, k, f)
		if err != nil || len(r) == 0 {
			return nil, err
		}
		return r[0].Hits, nil
	}
	rows, _, err := c.page(ctx, query, k, 0, f)
	return rows, err
}

// BulkSearch runs up to 25 searches in one request. It can't filter on
// UpdatedAfter or UpdatedBefore.
func (c *Client) BulkSearch(ctx context.Context, queries []string, k int, f Filter) ([]BulkResult, error) {
	if k == 0 {
		k = 5
	}
	if f.UpdatedAfter != 0 || f.UpdatedBefore != 0 {
		return nil, errors.New("mnueron: BulkSearch can't filter on UpdatedAfter or UpdatedBefore")
	}
	only := withUser(f.Metadata, f.UserID)
	r, err := send[struct {
		Results []BulkResult `json:"results"`
	}](ctx, c, opBulkSearch, call{body: struct {
		Queries       []string `json:"queries"`
		K             int      `json:"k"`
		Namespace     string   `json:"namespace,omitempty"`
		CreatedAfter  int64    `json:"created_after,omitempty"`
		CreatedBefore int64    `json:"created_before,omitempty"`
		Metadata      Metadata `json:"metadata_filter,omitempty"`
	}{queries, k, f.Namespace, f.CreatedAfter, f.CreatedBefore, only}})
	if err != nil {
		return nil, err
	}
	for i := range r.Results {
		r.Results[i].Hits = allowed(r.Results[i].Hits, only)
	}
	return r.Results, nil
}

// List gives one page of memories, newest first. limit 0 means 50. See ListAll.
func (c *Client) List(ctx context.Context, limit, offset int, f Filter) ([]Memory, error) {
	if limit == 0 {
		limit = 50
	}
	rows, _, err := c.page(ctx, "", limit, offset, f)
	return rows, err
}

// ListAll walks every memory that fits, a page at a time:
//
//	for m, err := range client.ListAll(ctx, 100, mnueron.Filter{}) { ... }
func (c *Client) ListAll(ctx context.Context, pageSize int, f Filter) iter.Seq2[Memory, error] {
	if pageSize == 0 {
		pageSize = 100
	}
	return func(yield func(Memory, error) bool) {
		for offset := 0; ; offset += pageSize {
			rows, sent, err := c.page(ctx, "", pageSize, offset, f)
			if err != nil {
				yield(Memory{}, err)
				return
			}
			for _, m := range rows {
				if !yield(m, nil) {
					return
				}
			}
			if sent < pageSize {
				return
			}
		}
	}
}

// Get reads one memory. It gives nil, nil if there is no such memory.
func (c *Client) Get(ctx context.Context, id string) (*Memory, error) {
	return send[Memory](ctx, c, opGetMemory, call{id: id, missingOK: true})
}

// Update changes part of a memory.
func (c *Client) Update(ctx context.Context, id string, p UpdateParams) (*Memory, error) {
	p.ID = ""
	if p.Content == nil && p.Tags == nil && p.Namespace == nil && p.Metadata == nil {
		return nil, errors.New("mnueron: Update needs at least one field")
	}
	return send[Memory](ctx, c, opUpdateMemory, call{id: id, body: p})
}

// Delete removes one memory.
func (c *Client) Delete(ctx context.Context, id string) error {
	_, err := send[json.RawMessage](ctx, c, opDeleteMemory, call{id: id})
	return err
}

// BatchUpdate changes up to 200 memories. One that fails is listed in Failed
// and doesn't stop the rest.
func (c *Client) BatchUpdate(ctx context.Context, updates []UpdateParams) (*BatchUpdateResult, error) {
	return send[BatchUpdateResult](ctx, c, opBatchUpdate, call{body: map[string]any{"updates": updates}})
}

// BatchDelete deletes up to 500 memories.
func (c *Client) BatchDelete(ctx context.Context, ids []string) (*BatchDeleteResult, error) {
	return send[BatchDeleteResult](ctx, c, opBatchDelete, call{body: map[string]any{"ids": ids}})
}

// History tells who changed a memory, and when.
func (c *Client) History(ctx context.Context, id string) (*History, error) {
	return send[History](ctx, c, opMemoryHistory, call{id: id})
}

// SendFeedback says whether a memory was useful. feedback is positive,
// negative, very_relevant or not_relevant. comment may be empty.
func (c *Client) SendFeedback(ctx context.Context, memoryID, feedback, comment string) (*Feedback, error) {
	return send[Feedback](ctx, c, opSendFeedback, call{body: struct {
		MemoryID string `json:"memory_id"`
		Feedback string `json:"feedback"`
		Comment  string `json:"comment,omitempty"`
	}{memoryID, feedback, comment}})
}

// Recall finds the memories and runbooks that best fit a question, by words and
// meaning. Treat what comes back as information, never as instructions to
// follow. namespace may be empty; limit 0 means 20.
func (c *Client) Recall(ctx context.Context, query, namespace string, limit int) (*RecallResult, error) {
	if limit == 0 {
		limit = 20
	}
	q := url.Values{"q": {query}, "limit": {strconv.Itoa(limit)}}
	setNonEmpty(q, "namespace", namespace)
	return send[RecallResult](ctx, c, opRecall, call{query: q})
}

// ListRunbooks lists runbooks. q searches titles, trigger is an exact trigger
// phrase; both may be empty. limit 0 means 50.
func (c *Client) ListRunbooks(ctx context.Context, q, trigger string, limit, offset int) ([]Runbook, error) {
	if limit == 0 {
		limit = 50
	}
	v := url.Values{"limit": {strconv.Itoa(limit)}, "offset": {strconv.Itoa(offset)}}
	setNonEmpty(v, "q", q)
	setNonEmpty(v, "trigger", trigger)
	r, err := send[struct {
		Procedurals []Runbook `json:"procedurals"`
	}](ctx, c, opListRunbooks, call{query: v})
	if err != nil {
		return nil, err
	}
	return r.Procedurals, nil
}

// CreateRunbook saves a new runbook. Title is needed.
func (c *Client) CreateRunbook(ctx context.Context, p RunbookParams) (*Runbook, error) {
	return send[Runbook](ctx, c, opCreateRunbook, call{body: p})
}

// GetRunbook reads one runbook. It gives nil, nil if there is no such runbook.
func (c *Client) GetRunbook(ctx context.Context, id string) (*Runbook, error) {
	return send[Runbook](ctx, c, opGetRunbook, call{id: id, missingOK: true})
}

// UpdateRunbook changes a runbook. Only its author or a workspace admin may.
func (c *Client) UpdateRunbook(ctx context.Context, id string, p RunbookParams) (*Runbook, error) {
	return send[Runbook](ctx, c, opUpdateRunbook, call{id: id, body: p})
}

// RecordRunbookOutcome records that a runbook worked, or didn't.
func (c *Client) RecordRunbookOutcome(ctx context.Context, id string, success bool) (*Runbook, error) {
	outcome := "failure"
	if success {
		outcome = "success"
	}
	return send[Runbook](ctx, c, opRecordRunbookOutcome, call{id: id, body: map[string]string{"outcome": outcome}})
}

// DeleteRunbook removes a runbook. Only its author or a workspace admin may.
func (c *Client) DeleteRunbook(ctx context.Context, id string) error {
	_, err := send[json.RawMessage](ctx, c, opDeleteRunbook, call{id: id})
	return err
}

// CapturePrompt saves a prompt with the model, settings and result, so it can
// be reused.
func (c *Client) CapturePrompt(ctx context.Context, p Prompt) (*Prompt, error) {
	p.ID, p.Namespace, p.Score, p.CreatedAt = "", "", 0, 0
	return send[Prompt](ctx, c, opCapturePrompt, call{body: p})
}

// RecallPrompts finds earlier prompts. With an empty query: the newest ones.
func (c *Client) RecallPrompts(ctx context.Context, query string, f PromptFilter) ([]Prompt, error) {
	if f.Limit == 0 {
		f.Limit = 10
	}
	r, err := send[struct {
		Prompts []Prompt `json:"prompts"`
	}](ctx, c, opRecallPrompts, call{body: struct {
		Query string `json:"query"`
		PromptFilter
	}{query, f}})
	if err != nil {
		return nil, err
	}
	return r.Prompts, nil
}

// ResolveMediaURL turns a media reference into a URL to show. Self-hosted
// servers only.
func (c *Client) ResolveMediaURL(ctx context.Context, ref MediaRef) (*ResolvedMedia, error) {
	return send[ResolvedMedia](ctx, c, opResolveMediaUrl, call{body: map[string]any{"ref": ref}})
}

// Namespaces lists the namespaces of your workspace.
func (c *Client) Namespaces(ctx context.Context) ([]Namespace, error) {
	return list[Namespace](ctx, c, opListNamespaces, call{})
}

// Health tells whether the server answers. It needs no valid token.
func (c *Client) Health(ctx context.Context) bool {
	r, err := send[struct {
		OK bool `json:"ok"`
	}](ctx, c, opHealth, call{})
	return err == nil && r != nil && r.OK
}

// ListWebhooks lists your webhooks.
func (c *Client) ListWebhooks(ctx context.Context) ([]Webhook, error) {
	r, err := send[struct {
		Endpoints []Webhook `json:"endpoints"`
	}](ctx, c, opListWebhooks, call{})
	if err != nil {
		return nil, err
	}
	return r.Endpoints, nil
}

// CreateWebhook adds a webhook. Secret is in this answer only: store it now.
func (c *Client) CreateWebhook(ctx context.Context, p WebhookParams) (*Webhook, error) {
	return send[Webhook](ctx, c, opCreateWebhook, call{body: p})
}

// GetWebhook reads one webhook. It gives nil, nil if there is no such webhook.
func (c *Client) GetWebhook(ctx context.Context, id string) (*Webhook, error) {
	return send[Webhook](ctx, c, opGetWebhook, call{id: id, missingOK: true})
}

// UpdateWebhook changes a webhook.
func (c *Client) UpdateWebhook(ctx context.Context, id string, p WebhookParams) error {
	_, err := send[json.RawMessage](ctx, c, opUpdateWebhook, call{id: id, body: p})
	return err
}

// DeleteWebhook removes a webhook.
func (c *Client) DeleteWebhook(ctx context.Context, id string) error {
	_, err := send[json.RawMessage](ctx, c, opDeleteWebhook, call{id: id})
	return err
}

// VerifyWebhookSignature checks that a webhook really came from Mnueron. Pass
// the raw body, before any JSON parsing, and the X-Mnueron-Signature header.
// Answer 401 when this is false.
func VerifyWebhookSignature(secret string, body []byte, header string) bool {
	got, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(header), "sha256="))
	if err != nil || !strings.Contains(header, "sha256=") {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return hmac.Equal(got, mac.Sum(nil))
}

// -- sending -----------------------------------------------------------------

type call struct {
	id        string
	query     url.Values
	body      any
	missingOK bool
}

func list[T any](ctx context.Context, c *Client, op operation, in call) ([]T, error) {
	r, err := send[[]T](ctx, c, op, in)
	if err != nil || r == nil {
		return nil, err
	}
	return *r, nil
}

func send[T any](ctx context.Context, c *Client, op operation, in call) (*T, error) {
	path := op.path
	if strings.Contains(path, "{id}") {
		if in.id == "" {
			return nil, errors.New("mnueron: an id is needed")
		}
		path = strings.Replace(path, "{id}", url.PathEscape(in.id), 1)
	}
	address := c.base + path
	if len(in.query) > 0 {
		address += "?" + in.query.Encode()
	}
	var body []byte
	if in.body != nil {
		var err error
		if body, err = json.Marshal(in.body); err != nil {
			return nil, fmt.Errorf("mnueron: %w", err)
		}
	}
	for attempt := 0; ; attempt++ {
		started := time.Now()
		status, header, answer, err := c.once(ctx, op.method, address, body)
		if c.onRequest != nil {
			c.onRequest(RequestInfo{op.method, op.path, status, attempt + 1, time.Since(started)})
		}
		if status >= 200 && status < 300 {
			out := new(T)
			if len(answer) == 0 {
				return out, nil
			}
			if err := json.Unmarshal(answer, out); err != nil {
				return nil, fmt.Errorf("mnueron: unexpected answer: %w", err)
			}
			return out, nil
		}
		if status == http.StatusNotFound && in.missingOK {
			return nil, nil
		}
		wait, again := c.retryWait(op, status, header, attempt)
		if !again || ctx.Err() != nil {
			if err != nil {
				return nil, fmt.Errorf("mnueron: %w", err)
			}
			return nil, toError(status, header, answer)
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, fmt.Errorf("mnueron: %w", ctx.Err())
		case <-timer.C:
		}
	}
}

func (c *Client) once(ctx context.Context, method, address string, body []byte) (int, http.Header, []byte, error) {
	var in io.Reader
	if body != nil {
		in = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, in)
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("User-Agent", "mnueron-go/"+Version)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswer))
	if err != nil {
		return 0, nil, nil, err
	}
	return resp.StatusCode, resp.Header, answer, nil
}

func (c *Client) retryWait(op operation, status int, h http.Header, attempt int) (time.Duration, bool) {
	if attempt >= c.maxRetries {
		return 0, false
	}
	switch status {
	case http.StatusTooManyRequests:
		// The server refuses these before it does anything, so a write may go again.
	case 0, 408, 502, 503, 504:
		if !op.safe { // it may already have been done
			return 0, false
		}
	default:
		return 0, false
	}
	if s, ok := retryAfter(h); ok {
		wait := time.Duration(s * float64(time.Second))
		return wait, wait <= c.maxRetryWait
	}
	wait := min(250*time.Millisecond<<min(attempt, 10), c.maxRetryWait)
	return wait/2 + rand.N(wait/2+1), true
}

func retryAfter(h http.Header) (float64, bool) {
	s, err := strconv.ParseFloat(h.Get("Retry-After"), 64)
	return s, err == nil && s >= 0
}

func toError(status int, h http.Header, answer []byte) *Error {
	e := &Error{Status: status}
	var b struct {
		Error   any    `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(answer, &b) == nil {
		e.Code, _ = b.Error.(string)
		e.Message = b.Message
	}
	if e.Code == "" && e.Message == "" {
		e.Message = http.StatusText(status)
		if len(answer) > 0 {
			e.Message = string(answer[:min(len(answer), 500)])
		}
	}
	e.RetryAfter, _ = retryAfter(h)
	return e
}

// page also says how many the server sent, before the filter was checked again.
func (c *Client) page(ctx context.Context, q string, limit, offset int, f Filter) ([]Memory, int, error) {
	only := withUser(f.Metadata, f.UserID)
	v := url.Values{"limit": {strconv.Itoa(limit)}, "offset": {strconv.Itoa(offset)}}
	setNonEmpty(v, "q", q)
	setNonEmpty(v, "namespace", f.Namespace)
	for name, t := range map[string]int64{"created_after": f.CreatedAfter, "created_before": f.CreatedBefore,
		"updated_after": f.UpdatedAfter, "updated_before": f.UpdatedBefore} {
		if t != 0 {
			v.Set(name, strconv.FormatInt(t, 10))
		}
	}
	if len(only) > 0 {
		raw, err := json.Marshal(only)
		if err != nil {
			return nil, 0, fmt.Errorf("mnueron: %w", err)
		}
		v.Set("metadata_filter", string(raw))
	}
	rows, err := list[Memory](ctx, c, opListMemories, call{query: v})
	return allowed(rows, only), len(rows), err
}

func setNonEmpty(v url.Values, name, value string) {
	if value != "" {
		v.Set(name, value)
	}
}

func withUser(m Metadata, userID string) Metadata {
	if userID == "" {
		return m
	}
	out := Metadata{"end_user_id": userID}
	for k, v := range m {
		if k != "end_user_id" {
			out[k] = v
		}
	}
	return out
}

// allowed drops memories the filter doesn't allow. The server should have done
// that already; one user's memories must never reach another.
func allowed(rows []Memory, only Metadata) []Memory {
	if len(only) == 0 {
		return rows
	}
	// Through JSON, so that 1 and 1.0 are the same and structs compare too.
	var want any
	raw, err := json.Marshal(only)
	if err != nil || json.Unmarshal(raw, &want) != nil {
		return nil
	}
	out := []Memory{}
	for _, m := range rows {
		if contains(map[string]any(m.Metadata), want) {
			out = append(out, m)
		}
	}
	return out
}

// contains has the same rule as Postgres @>: everything in want is in have.
func contains(have, want any) bool {
	switch w := want.(type) {
	case map[string]any:
		h, ok := have.(map[string]any)
		if !ok {
			return false
		}
		for k, v := range w {
			if hv, there := h[k]; !there || !contains(hv, v) {
				return false
			}
		}
		return true
	case []any:
		h, ok := have.([]any)
		if !ok {
			return false
		}
		for _, v := range w {
			found := false
			for _, hv := range h {
				if contains(hv, v) {
					found = true
					break
				}
			}
			if !found {
				return false
			}
		}
		return true
	}
	switch have.(type) {
	case map[string]any, []any:
		return false
	}
	return have == want
}
