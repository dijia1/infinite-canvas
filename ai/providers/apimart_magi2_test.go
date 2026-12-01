package providers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func TestAPIMartMagi2Submission(t *testing.T) {
	info, ok := ai.Type("apimart-video-magi-2")
	if !ok {
		t.Fatal("APIMart MAGI-2 is missing")
	}
	instance, err := info.New(json.RawMessage(`{"apiKey":"apimart-fixture-key"}`))
	if err != nil {
		t.Fatal(err)
	}
	provider := instance.(*apimartVideoProvider)
	image := []string{"https://media.example/top.png?signature=fixture"}
	video := []string{"https://media.example/motion.mp4?signature=fixture"}
	for _, tc := range []struct {
		name           string
		images, videos []string
		lostResponse   bool
	}{
		{name: "text"},
		{name: "image reference", images: image},
		{name: "mixed reference", images: image, videos: video},
		{name: "lost response", images: image, videos: video, lostResponse: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			posts := 0
			provider.client = &http.Client{Transport: roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				posts++
				if r.Method != http.MethodPost || r.URL.String() != apimartVideoBaseURL+"/videos/generations" || r.Header.Get("Authorization") != "Bearer apimart-fixture-key" || r.GetBody != nil {
					t.Fatal("wrong submit endpoint, credentials or retry settings")
				}
				want := map[string]any{"model": "magi-2", "prompt": "布料随风摆动", "duration": float64(4), "aspect_ratio": "9:16", "resolution": "1080p", "generate_audio": false}
				if len(tc.images) > 0 {
					want["image_urls"] = []any{image[0]}
					want["omni_reference_task_type"] = "reference"
				}
				if len(tc.videos) > 0 {
					want["video_urls"] = []any{video[0]}
				}
				var got map[string]any
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, want) {
					t.Fatalf("unexpected payload: %v (%v)", got, err)
				}
				if tc.lostResponse {
					return nil, io.EOF
				}
				return videoResponse(http.StatusOK, `{"code":200,"data":[{"task_id":"task_APIMART_MAGI"}]}`), nil
			})}
			task, err := provider.CreateVideo(context.Background(), ai.VideoRequest{
				Prompt: "布料随风摆动", Seconds: "4", Size: "9:16", Resolution: "1080p",
				ImageURLs: tc.images, VideoURLs: tc.videos,
			})
			if posts != 1 {
				t.Fatalf("expected one submission, got %d", posts)
			}
			if tc.lostResponse {
				var issue *ai.VideoSubmissionError
				if !errors.As(err, &issue) || !issue.Uncertain || issue.RetryableBeforeSend || task.ID != "" {
					t.Fatalf("lost response must be uncertain: %v", err)
				}
			} else if err != nil || task.ID != "task_APIMART_MAGI" {
				t.Fatalf("unexpected receipt: %+v %v", task, err)
			}
		})
	}
}

func TestAPIMartMagi2RejectsInvalidRequestsBeforeSubmit(t *testing.T) {
	provider := apimartVideoTestProvider(func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid MAGI-2 request reached APIMart")
		return nil, nil
	})
	provider.model, provider.schema = apimartMagi2Model, &apimartMagi2Schema
	for _, tc := range []struct {
		name string
		edit func(*ai.VideoRequest)
	}{
		{"resolution", func(r *ai.VideoRequest) { r.Resolution = "480p" }},
		{"ratio", func(r *ai.VideoRequest) { r.Size = "adaptive" }},
		{"duration", func(r *ai.VideoRequest) { r.Seconds = "31" }},
		{"prompt length", func(r *ai.VideoRequest) { r.Prompt = strings.Repeat("花", 15001) }},
		{"image limit", func(r *ai.VideoRequest) { r.ImageURLs = make([]string, 11) }},
		{"video limit", func(r *ai.VideoRequest) { r.VideoURLs = make([]string, 6) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := ai.VideoRequest{Prompt: "布料随风摆动", Seconds: "4", Size: "9:16", Resolution: "1080p"}
			tc.edit(&request)
			var issue *ai.VideoSubmissionError
			_, err := provider.CreateVideo(context.Background(), request)
			if !errors.As(err, &issue) || issue.Uncertain || issue.RetryableBeforeSend {
				t.Fatalf("expected validation failure, got %v", err)
			}
		})
	}
}
