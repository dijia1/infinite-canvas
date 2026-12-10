package providers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func TestMaiziNanoBanana3RequestsAndPolling(t *testing.T) {
	info, ok := ai.Type("maizi-nano-banana-3")
	if !ok || !info.Supports(ai.CapabilityImageGenerate) || !info.Supports(ai.CapabilityImageEdit) ||
		info.ImageRequestSchema.MaxReferenceImages != 9 || info.ImageRequestSchema.SupportsMask {
		t.Fatalf("definition = %+v", info)
	}
	if len(info.ConfigFields) != 1 || info.ConfigFields[0].Key != "apiKey" {
		t.Fatalf("configuration fields = %+v", info.ConfigFields)
	}
	for _, tc := range []struct {
		resolution, ratio, thinking, wantResolution, wantRatio, wantThinking string
		references                                                           int
	}{
		{wantResolution: "1K", wantRatio: "1:1", wantThinking: "medium"},
		{resolution: "2K", ratio: "5:4", thinking: "minimal", wantResolution: "2K", wantRatio: "5:4", wantThinking: "minimal", references: 1},
		{resolution: "4K", ratio: "4:5", thinking: "high", wantResolution: "4K", wantRatio: "4:5", wantThinking: "high", references: 9},
	} {
		t.Run(tc.wantResolution, func(t *testing.T) {
			instance, err := info.New(json.RawMessage(`{"apiKey":"fixture-key"}`))
			if err != nil {
				t.Fatal(err)
			}
			provider := instance.(*maiziProvider)
			request := ai.ImageTaskRequest{Request: ai.ImageRequest{
				Prompt: "产品图", Count: 1, Resolution: tc.resolution, Size: tc.ratio,
				Quality: "auto", OutputFormat: "jpeg", Background: "opaque",
			}}
			if tc.thinking != "" {
				request.Request.Options = ai.ImageRequestOptions{"thinkingLevel": json.RawMessage(fmt.Sprintf("%q", tc.thinking))}
			}
			want := map[string]any{"model": "gemini-nano-banana-3", "prompt": "产品图", "n": float64(1), "size": tc.wantRatio, "resolution": tc.wantResolution, "thinking_level": tc.wantThinking}
			if tc.references > 0 {
				images := make([]any, 0, tc.references)
				for i := range tc.references {
					url := fmt.Sprintf("https://example.test/%d.png?Signature=sample", i)
					images = append(images, url)
					request.References = append(request.References, ai.ImageReference{URL: url})
				}
				want["images"] = images
			}
			normalized, err := provider.NormalizeImageTaskRequest(request)
			if err != nil {
				t.Fatal(err)
			}
			canonical, err := info.CanonicalizeImageTaskRequest(request)
			if err != nil || !reflect.DeepEqual(normalized, canonical) {
				t.Fatalf("task identity and submission disagree: %v", err)
			}
			summary, err := provider.SummarizeImageTaskRequest(normalized)
			if err != nil || !strings.Contains(string(summary.JSONBody), fmt.Sprintf(`"thinking_level":%q`, tc.wantThinking)) ||
				strings.Contains(string(summary.JSONBody), "Signature=sample") || strings.Contains(string(summary.JSONBody), "fixture-key") {
				t.Fatalf("invalid request audit: %+v %v", summary, err)
			}

			provider.client = &http.Client{Transport: roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Authorization") != "Bearer fixture-key" {
					t.Fatal("missing authorization")
				}
				if r.Method == http.MethodGet && r.URL.String() == "https://www.maizitech.ai/v1/tasks/nano-task" {
					return jsonResponse(`{"id":"nano-task","status":"completed","result_urls":["https://example.test/result.png"]}`), nil
				}
				if r.Method != http.MethodPost || r.URL.String() != summary.Endpoint || r.URL.String() != "https://www.maizitech.ai/v1/images/generations" {
					t.Fatalf("unexpected request: %s %s", r.Method, r.URL)
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !reflect.DeepEqual(body, want) {
					t.Fatalf("request body = %#v, want %#v: %v", body, want, err)
				}
				return jsonResponse(`{"data":[{"task_id":"nano-task","status":"pending"}]}`), nil
			})}
			task, err := provider.CreateImageTask(t.Context(), normalized)
			if err != nil || task.ID != "nano-task" {
				t.Fatalf("submission = %+v %v", task, err)
			}
			task, err = provider.GetImageTask(t.Context(), task.ID)
			if err != nil || task.Status != ai.ImageTaskStatusCompleted || len(task.ResultURLs) != 1 {
				t.Fatalf("poll = %+v %v", task, err)
			}
		})
	}
}

func TestMaiziNanoBanana3RejectsUnavailableOptions(t *testing.T) {
	info, _ := ai.Type("maizi-nano-banana-3")
	for _, tc := range []struct {
		name   string
		change func(*ai.ImageTaskRequest)
	}{
		{"ten references", func(r *ai.ImageTaskRequest) { r.References = make([]ai.ImageReference, 10) }},
		{"mask", func(r *ai.ImageTaskRequest) { r.Mask = &ai.ImageReference{} }},
		{"8K", func(r *ai.ImageTaskRequest) { r.Request.Resolution = "8K" }},
		{"invalid ratio", func(r *ai.ImageTaskRequest) { r.Request.Size = "1:2" }},
		{"invalid thinking level", func(r *ai.ImageTaskRequest) {
			r.Request.Options = ai.ImageRequestOptions{"thinkingLevel": json.RawMessage(`"low"`)}
		}},
		{"transparent", func(r *ai.ImageTaskRequest) { r.Request.Background = "transparent" }},
		{"layer decomposition", func(r *ai.ImageTaskRequest) {
			r.Request.Options = ai.ImageRequestOptions{"layer_decomposition": json.RawMessage("true")}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := ai.ImageTaskRequest{Request: ai.ImageRequest{Prompt: "产品图"}}
			tc.change(&request)
			if _, err := info.CanonicalizeImageTaskRequest(request); err == nil {
				t.Fatal("accepted unsupported input")
			}
		})
	}
	if _, err := info.New(json.RawMessage(`{"apiKey":"fixture-key","model":"wrong-model"}`)); err == nil {
		t.Fatal("accepted a different upstream model")
	}
}
