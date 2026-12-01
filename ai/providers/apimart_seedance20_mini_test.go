package providers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func TestAPIMartSeedance20MiniSubmission(t *testing.T) {
	info, ok := ai.Type("apimart-video-seedance-2-0-mini")
	if !ok {
		t.Fatal("APIMart Mini is missing")
	}
	instance, err := info.New(json.RawMessage(`{"apiKey":"apimart-fixture-key"}`))
	if err != nil {
		t.Fatal(err)
	}
	provider := instance.(*apimartVideoProvider)
	schema := info.VideoRequestSchema
	if schema.DefaultResolution != "480p" || schema.DefaultAspectRatio != "9:16" || schema.DefaultDuration != 5 || !schema.DefaultGenerateAudio {
		t.Fatalf("unexpected Mini defaults: %+v", schema)
	}
	const image = "https://media.example/ref.png?q=image"
	const video = "https://media.example/ref.mp4?q=video"
	for _, tc := range []struct {
		name        string
		edit        func(*ai.VideoRequest)
		payload     string
		lostReceipt bool
	}{
		{name: "4s text", payload: `{"model":"seedance-2.0-mini","prompt":"布料","size":"9:16","resolution":"480p","duration":4,"generate_audio":true}`},
		{name: "image only", edit: func(r *ai.VideoRequest) { r.ImageURLs = []string{image} }, payload: `{"model":"seedance-2.0-mini","prompt":"布料","size":"9:16","resolution":"480p","duration":4,"generate_audio":true,"image_urls":["https://media.example/ref.png?q=image"]}`},
		{name: "15s mixed", edit: func(r *ai.VideoRequest) {
			r.Seconds, r.Resolution, r.Size, r.GenerateAudio = "15", "720p", "adaptive", false
			r.ImageURLs, r.VideoURLs = []string{image}, []string{video}
		}, payload: `{"model":"seedance-2.0-mini","prompt":"布料","size":"adaptive","resolution":"720p","duration":15,"generate_audio":false,"image_urls":["https://media.example/ref.png?q=image"],"video_urls":["https://media.example/ref.mp4?q=video"]}`},
		{name: "lost receipt", payload: `{"model":"seedance-2.0-mini","prompt":"布料","size":"9:16","resolution":"480p","duration":4,"generate_audio":true}`, lostReceipt: true},
		{name: "too many photos", edit: func(r *ai.VideoRequest) { r.ImageURLs = make([]string, 10) }},
		{name: "too many videos", edit: func(r *ai.VideoRequest) { r.VideoURLs = make([]string, 4) }},
		{name: "unsupported resolution", edit: func(r *ai.VideoRequest) { r.Resolution = "1080p" }},
		{name: "unsupported duration", edit: func(r *ai.VideoRequest) { r.Seconds = "16" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := ai.VideoRequest{Prompt: "布料", Size: "9:16", Resolution: "480p", Seconds: "4", GenerateAudio: true}
			if tc.edit != nil {
				tc.edit(&request)
			}
			posts := 0
			provider.client = &http.Client{Transport: roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				posts++
				if tc.payload == "" {
					t.Fatal("invalid Mini request reached APIMart")
				}
				if r.Method != http.MethodPost || r.URL.String() != apimartVideoBaseURL+"/videos/generations" || r.Header.Get("Authorization") != "Bearer apimart-fixture-key" || r.GetBody != nil {
					t.Fatal("wrong Mini submission transport")
				}
				var got, want map[string]any
				err := json.NewDecoder(r.Body).Decode(&got)
				if err != nil || json.Unmarshal([]byte(tc.payload), &want) != nil || !reflect.DeepEqual(got, want) {
					t.Fatalf("wrong Mini payload: %+v, %v", got, err)
				}
				if tc.lostReceipt {
					return nil, io.EOF
				}
				return videoResponse(200, `{"code":200,"data":[{"task_id":"task_APIMART_MINI"}]}`), nil
			})}
			task, err := provider.CreateVideo(context.Background(), request)
			var issue *ai.VideoSubmissionError
			switch {
			case tc.payload == "":
				if posts != 0 || !errors.As(err, &issue) || issue.Uncertain || issue.RetryableBeforeSend {
					t.Fatalf("expected local validation failure: %+v %v", task, err)
				}
			case tc.lostReceipt:
				if posts != 1 || !errors.As(err, &issue) || !issue.Uncertain || issue.RetryableBeforeSend || task.ID != "" {
					t.Fatalf("lost receipt should remain uncertain: %+v %v", task, err)
				}
			default:
				if posts != 1 || err != nil || task.ID != "task_APIMART_MINI" {
					t.Fatalf("unexpected Mini receipt: %+v %v", task, err)
				}
			}
		})
	}
}
