package mnueron

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

type fixtures struct {
	Cases []struct {
		ID, Call  string
		Args      json.RawMessage
		Exchanges []exchange
		Expect    struct {
			Result any
			Error  *struct {
				Status     int
				Code       string
				RetryAfter float64 `json:"retry_after"`
				Contains   string  `json:"message_contains"`
			}
		}
		Options struct {
			MaxRetries *int `json:"max_retries"`
		}
	}
	Signatures []struct {
		Name, Secret, Body, Signature string
		OK                            bool
	} `json:"webhook_signatures"`
}

type exchange struct {
	Request struct {
		Method, Path string
		Query        map[string]string
		Body         any
	}
	NetworkError bool `json:"network_error"`
	Response     struct {
		Status  int
		Headers map[string]string
		Body    json.RawMessage
	}
}

type fake func(*http.Request) (*http.Response, error)

func (f fake) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func answer(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
}

func load(t *testing.T) (f fixtures) {
	raw, err := os.ReadFile("../../contracts/fixtures/conformance.json")
	if err != nil {
		t.Skip("the shared fixtures are only in the repository")
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// TestConformance runs the fixtures every Mnueron SDK has to pass.
func TestConformance(t *testing.T) {
	for _, c := range load(t).Cases {
		t.Run(c.ID, func(t *testing.T) {
			left := c.Exchanges
			rt := fake(func(r *http.Request) (*http.Response, error) {
				if len(left) == 0 {
					t.Fatalf("unexpected extra request: %s %s", r.Method, r.URL)
				}
				ex := left[0]
				left = left[1:]
				if r.Method != ex.Request.Method || r.URL.EscapedPath() != ex.Request.Path {
					t.Fatalf("%s %s instead of %s %s", r.Method, r.URL.EscapedPath(), ex.Request.Method, ex.Request.Path)
				}
				if r.Header.Get("Authorization") != "Bearer synthetic" {
					t.Fatal("no token")
				}
				if ex.Request.Query != nil {
					got := map[string]string{}
					for k := range r.URL.Query() {
						got[k] = r.URL.Query().Get(k)
					}
					if !reflect.DeepEqual(got, ex.Request.Query) {
						t.Fatalf("query %v instead of %v", got, ex.Request.Query)
					}
				}
				if ex.Request.Body != nil {
					var got any
					if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, ex.Request.Body) {
						t.Fatalf("body %v instead of %v", got, ex.Request.Body)
					}
				}
				if ex.NetworkError {
					return nil, errors.New("made-up failure")
				}
				body := string(ex.Response.Body)
				var text string
				if json.Unmarshal(ex.Response.Body, &text) == nil && text != "" {
					body = text
				}
				resp := answer(ex.Response.Status, body)
				for k, v := range ex.Response.Headers {
					resp.Header.Set(k, v)
				}
				return resp, nil
			})
			retries := 2
			if c.Options.MaxRetries != nil {
				retries = *c.Options.MaxRetries
			}
			client, err := New("synthetic", WithBaseURL("https://example.invalid"), WithHTTPClient(&http.Client{Transport: rt}), WithRetries(retries, 30*time.Second))
			if err != nil {
				t.Fatal(err)
			}
			result, err := run(client, c.Call, c.Args)
			if want := c.Expect.Error; want != nil {
				var e *Error
				if !errors.As(err, &e) {
					t.Fatalf("expected an *Error, got %v", err)
				}
				if e.Status != want.Status || (want.Code != "" && e.Code != want.Code) || e.RetryAfter != want.RetryAfter || !strings.Contains(e.Error(), want.Contains) {
					t.Fatalf("%+v instead of %+v", e, want)
				}
			} else {
				if err != nil {
					t.Fatal(err)
				}
				var got any
				raw, _ := json.Marshal(result)
				_ = json.Unmarshal(raw, &got)
				subset(t, c.Expect.Result, got, "result")
			}
			if len(left) > 0 {
				t.Fatalf("%d requests were never made", len(left))
			}
		})
	}
}

func run(c *Client, name string, raw json.RawMessage) (any, error) {
	ctx := context.Background()
	var a struct {
		ID, Content, Namespace, Query, Feedback, Comment, Title, Trigger, Outcome, URL, Prompt, Model *string
		Tags, Queries, IDs, Events                                                                    []string
		K, Limit, Offset                                                                              int
		Enabled                                                                                       *bool
		Metadata, Parameters                                                                          map[string]any
		Steps                                                                                         []RunbookStep
		Updates                                                                                       []UpdateParams
		PageSize                                                                                      int            `json:"page_size"`
		SourceRef                                                                                     *string        `json:"source_ref"`
		UserID                                                                                        *string        `json:"user_id"`
		MemoryID                                                                                      *string        `json:"memory_id"`
		SourceTool                                                                                    *string        `json:"source_tool"`
		OutputURL                                                                                     *string        `json:"output_url"`
		OutputKind                                                                                    *string        `json:"output_kind"`
		CreatedAfter                                                                                  int64          `json:"created_after"`
		MetadataFilter                                                                                map[string]any `json:"metadata_filter"`
		TriggerPhrases                                                                                []string       `json:"trigger_phrases"`
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, err
	}
	s := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	f := Filter{Namespace: s(a.Namespace), CreatedAfter: a.CreatedAfter, Metadata: a.MetadataFilter, UserID: s(a.UserID)}
	switch name {
	case "health":
		return c.Health(ctx), nil
	case "save":
		return c.Save(ctx, SaveParams{Content: s(a.Content), Namespace: s(a.Namespace), Tags: a.Tags, SourceRef: s(a.SourceRef), Metadata: a.Metadata, UserID: s(a.UserID)})
	case "search":
		return c.Search(ctx, s(a.Query), a.K, f)
	case "list":
		return c.List(ctx, a.Limit, a.Offset, f)
	case "list_all":
		all := []Memory{}
		for m, err := range c.ListAll(ctx, a.PageSize, f) {
			if err != nil {
				return nil, err
			}
			all = append(all, m)
		}
		return all, nil
	case "get":
		return c.Get(ctx, s(a.ID))
	case "update":
		return c.Update(ctx, s(a.ID), UpdateParams{Content: a.Content, Tags: a.Tags, Namespace: a.Namespace, Metadata: a.Metadata})
	case "delete":
		return nil, c.Delete(ctx, s(a.ID))
	case "bulk_search":
		return c.BulkSearch(ctx, a.Queries, a.K, f)
	case "recall":
		return c.Recall(ctx, s(a.Query), s(a.Namespace), a.Limit)
	case "history":
		return c.History(ctx, s(a.ID))
	case "batch_update":
		return c.BatchUpdate(ctx, a.Updates)
	case "batch_delete":
		return c.BatchDelete(ctx, a.IDs)
	case "feedback":
		return c.SendFeedback(ctx, s(a.MemoryID), s(a.Feedback), s(a.Comment))
	case "namespaces":
		return c.Namespaces(ctx)
	case "list_runbooks":
		return c.ListRunbooks(ctx, "", s(a.Trigger), a.Limit, 0)
	case "create_runbook":
		return c.CreateRunbook(ctx, RunbookParams{Title: s(a.Title), TriggerPhrases: a.TriggerPhrases, Steps: a.Steps})
	case "get_runbook":
		return c.GetRunbook(ctx, s(a.ID))
	case "record_runbook_outcome":
		return c.RecordRunbookOutcome(ctx, s(a.ID), s(a.Outcome) == "success")
	case "delete_runbook":
		return nil, c.DeleteRunbook(ctx, s(a.ID))
	case "capture_prompt":
		return c.CapturePrompt(ctx, Prompt{Prompt: s(a.Prompt), SourceTool: s(a.SourceTool), OutputURL: s(a.OutputURL), OutputKind: s(a.OutputKind), Model: s(a.Model), Parameters: a.Parameters})
	case "recall_prompts":
		return c.RecallPrompts(ctx, s(a.Query), PromptFilter{SourceTool: s(a.SourceTool), Limit: a.Limit})
	case "create_webhook":
		return c.CreateWebhook(ctx, WebhookParams{URL: s(a.URL), Events: a.Events})
	case "list_webhooks":
		return c.ListWebhooks(ctx)
	case "get_webhook":
		return c.GetWebhook(ctx, s(a.ID))
	case "update_webhook":
		return nil, c.UpdateWebhook(ctx, s(a.ID), WebhookParams{Enabled: a.Enabled})
	case "delete_webhook":
		return nil, c.DeleteWebhook(ctx, s(a.ID))
	}
	return nil, fmt.Errorf("no such call in this runner: %s", name)
}

func subset(t *testing.T, want, got any, where string) {
	t.Helper()
	switch w := want.(type) {
	case map[string]any:
		g, _ := got.(map[string]any)
		for k, v := range w {
			subset(t, v, g[k], where+"."+k)
		}
	case []any:
		g, _ := got.([]any)
		if len(g) != len(w) {
			t.Fatalf("%s: %d items instead of %d", where, len(g), len(w))
		}
		for i, v := range w {
			subset(t, v, g[i], fmt.Sprintf("%s[%d]", where, i))
		}
	default:
		if want != got {
			t.Fatalf("%s: %v instead of %v", where, got, want)
		}
	}
}

func TestWebhookSignature(t *testing.T) {
	for _, s := range load(t).Signatures {
		if got := VerifyWebhookSignature(s.Secret, []byte(s.Body), s.Signature); got != s.OK {
			t.Errorf("%s: %v", s.Name, got)
		}
	}
}

func TestBareDomainBecomesWWW(t *testing.T) {
	var seen string
	c, err := New("synthetic", WithBaseURL("http://mnueron.com/"), WithHTTPClient(&http.Client{Transport: fake(func(r *http.Request) (*http.Response, error) {
		seen = r.URL.String()
		return answer(200, "[]"), nil
	})}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Namespaces(context.Background()); err != nil || seen != "https://www.mnueron.com/api/namespaces" {
		t.Fatal(seen, err)
	}
}

func TestCancelWhileWaitingToRetry(t *testing.T) {
	c, _ := New("synthetic", WithHTTPClient(&http.Client{Transport: fake(func(*http.Request) (*http.Response, error) {
		r := answer(429, "{}")
		r.Header.Set("Retry-After", "20")
		return r, nil
	})}))
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if _, err := c.Namespaces(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
}

func TestNoTokenAndNoID(t *testing.T) {
	t.Setenv("MNUERON_API_KEY", "")
	t.Setenv("MNUERON_API_TOKEN", "")
	if _, err := New(""); err == nil {
		t.Error("a client without a token")
	}
	c, _ := New("synthetic")
	if err := c.Delete(context.Background(), ""); err == nil {
		t.Error("a delete without an id")
	}
}

func TestUpdateCanRemoveAllTags(t *testing.T) {
	var sent string
	c, _ := New("synthetic", WithHTTPClient(&http.Client{Transport: fake(func(r *http.Request) (*http.Response, error) {
		raw, _ := io.ReadAll(r.Body)
		sent = string(raw)
		return answer(200, `{"id":"m1"}`), nil
	})}))
	if _, err := c.Update(context.Background(), "m1", UpdateParams{Tags: []string{}}); err != nil || sent != `{"tags":[]}` {
		t.Fatal(sent, err)
	}
}
