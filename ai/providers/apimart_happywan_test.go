package providers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func TestAPIMartHappyWanSubmission(t *testing.T) {
	info, ok := ai.Type("apimart-video-happywan")
	if !ok {
		t.Fatal("HappyWan is not registered")
	}
	instance, err := info.New(json.RawMessage(`{"apiKey":"fixture-happywan-key"}`))
	if err != nil {
		t.Fatal(err)
	}
	provider := instance.(*apimartVideoProvider)
	image := "https://media.example/product.png?signature=fixture"
	video := "https://media.example/motion.mp4?signature=fixture"
	for _, tc := range []struct {
		name           string
		images, videos []string
		audio, lost    bool
	}{
		{name: "text", audio: true},
		{name: "image only", images: []string{image}},
		{name: "video only", videos: []string{video}},
		{name: "mixed references", images: []string{image}, videos: []string{video}, audio: true},
		{name: "lost response", images: []string{image}, lost: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			posts := 0
			provider.client = &http.Client{Transport: roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				posts++
				if r.Method != http.MethodPost || r.URL.String() != apimartVideoBaseURL+"/videos/generations" ||
					r.Header.Get("Authorization") != "Bearer fixture-happywan-key" || r.GetBody != nil {
					t.Fatal("unexpected submission endpoint, authentication or retry settings")
				}
				want := map[string]any{"model": "happywan", "prompt": "展示布料的质感", "duration": float64(5), "aspect_ratio": "16:9", "resolution": "720P", "audio": tc.audio}
				if len(tc.images) > 0 {
					want["image_urls"] = []any{image}
					want["generation_type"] = "reference"
				}
				if len(tc.videos) > 0 {
					want["video_urls"] = []any{video}
				}
				if len(tc.images)+len(tc.videos) > 0 {
					want["omni_reference_task_type"] = "reference"
				}
				var got map[string]any
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(want, got) {
					t.Fatalf("submission = %+v, want %+v, err %v", got, want, err)
				}
				if tc.lost {
					return nil, io.EOF
				}
				return videoResponse(http.StatusOK, `{"code":200,"data":[{"task_id":"task_HAPPYWAN_TEST","status":"submitted"}]}`), nil
			})}
			result, err := provider.CreateVideo(t.Context(), ai.VideoRequest{
				Prompt: "展示布料的质感", Seconds: "5", Size: "16:9", Resolution: "720p",
				GenerateAudio: tc.audio, ImageURLs: tc.images, VideoURLs: tc.videos,
			})
			if posts != 1 {
				t.Fatalf("submitted %d times, want 1", posts)
			}
			if tc.lost {
				var submission *ai.VideoSubmissionError
				if !errors.As(err, &submission) || !submission.Uncertain || submission.RetryableBeforeSend {
					t.Fatalf("lost response should be uncertain, got %v", err)
				}
			} else if err != nil || result.ID != "task_HAPPYWAN_TEST" {
				t.Fatalf("receipt = %+v, %v", result, err)
			}
		})
	}
}

func TestAPIMartHappyWanRejectsUnavailableOptions(t *testing.T) {
	provider := apimartVideoTestProvider(func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid HappyWan request was sent upstream")
		return nil, nil
	})
	provider.model, provider.schema = apimartHappyWanModel, &apimartHappyWanSchema
	for _, tc := range []struct {
		name string
		edit func(*ai.VideoRequest)
	}{
		{"45 seconds not yet open", func(r *ai.VideoRequest) { r.Seconds = "45" }},
		{"adaptive duration", func(r *ai.VideoRequest) { r.Seconds = "-1" }},
		{"unsupported ratio", func(r *ai.VideoRequest) { r.Size = "2:1" }},
		{"unsupported resolution", func(r *ai.VideoRequest) { r.Resolution = "4k" }},
		{"draft", func(r *ai.VideoRequest) { r.Mode = "draft" }},
		{"combined limit", func(r *ai.VideoRequest) { r.ImageURLs, r.VideoURLs = make([]string, 40), make([]string, 1) }},
		{"video count", func(r *ai.VideoRequest) { r.VideoURLs = make([]string, 11) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := ai.VideoRequest{Prompt: "A video", Seconds: "5", Size: "16:9", Resolution: "720p"}
			tc.edit(&request)
			var submission *ai.VideoSubmissionError
			if _, err := provider.CreateVideo(t.Context(), request); !errors.As(err, &submission) || submission.Uncertain || submission.RetryableBeforeSend {
				t.Fatalf("wanted clear validation failure, got %v", err)
			}
		})
	}
}
