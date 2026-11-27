package providers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func magi2TestProvider(t *testing.T, transport roundTripperFunc) *maiziVideoProvider {
	t.Helper()
	info, ok := ai.Type("maizi-video-magi-2")
	if !ok {
		t.Fatal("MAGI-2 not registered")
	}
	provider, err := info.New(json.RawMessage(`{"apiKey":"fixture-key","model":"magi-2"}`))
	if err != nil {
		t.Fatal(err)
	}
	p := provider.(*maiziVideoProvider)
	p.client = &http.Client{Transport: transport}
	return p
}

func TestMagi2VideoRequestContract(t *testing.T) {
	image := "https://media.example/reference.png?signature=fixture"
	video := "https://media.example/clip.mp4?signature=fixture"
	ctx := context.Background()
	for _, test := range []struct {
		name, seconds, ratio string
		duration             int
		audio                bool
		images, videos       []string
		referenceFields      map[string]any
	}{
		{name: "text only", seconds: "4", duration: 4, ratio: "16:9", audio: true},
		{name: "image only", seconds: "5", duration: 5, ratio: "9:16", images: []string{image}, referenceFields: map[string]any{
			"omni_reference_task_type": "reference", "image_with_roles": []any{map[string]any{"url": image, "role": "reference_image"}},
		}},
		{name: "video only", seconds: "5", duration: 5, ratio: "1:1", videos: []string{video}, referenceFields: map[string]any{
			"omni_reference_task_type": "reference", "video_urls": []any{video},
		}},
		{name: "mixed", seconds: "30", duration: 30, ratio: "21:9", audio: true, images: []string{image, image}, videos: []string{video}, referenceFields: map[string]any{
			"omni_reference_task_type": "reference", "image_urls": []any{image, image}, "video_urls": []any{video},
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			p := magi2TestProvider(t, func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodPost || r.URL.String() != maiziVideoBaseURL+"/videos/generations" || r.Header.Get("Authorization") != "Bearer fixture-key" {
					t.Fatalf("unexpected method, endpoint or authorization for %s", r.URL)
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				want := map[string]any{"model": "magi-2", "prompt": "产品短片", "duration": float64(test.duration), "resolution": "1080p", "aspect_ratio": test.ratio, "generate_audio": test.audio}
				for key, value := range test.referenceFields {
					want[key] = value
				}
				if !reflect.DeepEqual(body, want) {
					t.Fatalf("body = %#v, want %#v", body, want)
				}
				return videoResponse(http.StatusAccepted, `{"task_id":"magi-task","status":"queued"}`), nil
			})
			request := ai.VideoRequest{Prompt: "产品短片", Resolution: "1080p", Seconds: test.seconds, Size: test.ratio, GenerateAudio: test.audio, ImageURLs: test.images, VideoURLs: test.videos}
			if task, err := p.CreateVideo(ctx, request); err != nil || task.ID != "magi-task" {
				t.Fatalf("create = %+v, %v", task, err)
			}
		})
	}
}

func TestMagi2RejectsUnsupportedInputsBeforeSending(t *testing.T) {
	p := magi2TestProvider(t, func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid MAGI-2 request reached Maizi")
		return nil, nil
	})
	for name, change := range map[string]func(*ai.VideoRequest){
		"low resolution":  func(r *ai.VideoRequest) { r.Resolution = "720p" },
		"short":           func(r *ai.VideoRequest) { r.Seconds = "3" },
		"long":            func(r *ai.VideoRequest) { r.Seconds = "31" },
		"fractional":      func(r *ai.VideoRequest) { r.Seconds = "4.5" },
		"empty prompt":    func(r *ai.VideoRequest) { r.Prompt = " " },
		"adaptive":        func(r *ai.VideoRequest) { r.Size = "adaptive" },
		"draft":           func(r *ai.VideoRequest) { r.Mode = "draft" },
		"too many images": func(r *ai.VideoRequest) { r.ImageURLs = make([]string, 11) },
		"too many videos": func(r *ai.VideoRequest) { r.VideoURLs = make([]string, 6) },
	} {
		t.Run(name, func(t *testing.T) {
			request := ai.VideoRequest{Prompt: "产品短片", Resolution: "1080p", Seconds: "5", Size: "16:9"}
			change(&request)
			_, err := p.CreateVideo(context.Background(), request)
			var rejection *ai.VideoSubmissionError
			if !errors.As(err, &rejection) || rejection.Uncertain || rejection.RetryableBeforeSend {
				t.Fatalf("expected explicit rejection, got %v", err)
			}
		})
	}
}

func TestMagi2ReceiptsAndQuery(t *testing.T) {
	for _, test := range []struct {
		receipt, response, status, errorReason string
	}{
		{receipt: `{"id":"magi-task"}`, response: `{"task_id":"magi-task","status":"completed","result_urls":["https://media.example/result.mp4"]}`, status: "completed"},
		{receipt: `{"task_id":"magi-task"}`, response: `{"id":"magi-task","status":"failed","error":{"message":"invalid reference"}}`, status: "failed", errorReason: "invalid reference"},
		{receipt: `{"task_id":"magi-task"}`, response: `{"id":"magi-task","status":"failed","error":{"message":"cannot fetch https://media.example/ref?signature=private"}}`, status: "failed", errorReason: "视频供应商生成失败"},
		{receipt: `{"id":"magi-task","task_id":"different-task"}`},
	} {
		p := magi2TestProvider(t, func(r *http.Request) (*http.Response, error) {
			if r.Method == http.MethodPost {
				return videoResponse(http.StatusOK, test.receipt), nil
			}
			if r.Method != http.MethodGet || r.URL.Path != "/v1/tasks/magi-task" || test.response == "" {
				t.Fatalf("unexpected query %s %s", r.Method, r.URL)
			}
			return videoResponse(http.StatusOK, test.response), nil
		})
		ctx := context.Background()
		created, err := p.CreateVideo(ctx, ai.VideoRequest{Prompt: "产品短片", Resolution: "1080p", Seconds: "5", Size: "16:9"})
		if test.response == "" {
			var submission *ai.VideoSubmissionError
			if created.ID != "" || !errors.As(err, &submission) || !submission.Uncertain {
				t.Fatalf("conflicting receipt = %+v, %v", created, err)
			}
			continue
		}
		if err != nil || created.ID != "magi-task" {
			t.Fatalf("create = %+v, %v", created, err)
		}
		task, err := p.GetVideo(ctx, created.ID)
		if err != nil || task.Status != test.status || task.Error != test.errorReason {
			t.Fatalf("query = %+v, %v", task, err)
		}
		if test.status == "completed" && !reflect.DeepEqual(task.ResultURLs, []string{"https://media.example/result.mp4"}) {
			t.Fatalf("unexpected result: %+v", task)
		}
	}
}
