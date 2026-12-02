package providers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptrace"
	"reflect"
	"strconv"
	"syscall"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

func apimartVideoTestProvider(transport roundTripperFunc) *apimartVideoProvider {
	return &apimartVideoProvider{apiKey: "apimart-fixture-key", client: &http.Client{Transport: transport}, model: apimartSeedance25Model, schema: &apimartSeedance25Schema}
}

func TestAPIMartSeedance25Request(t *testing.T) {
	info, ok := ai.Type("apimart-video-seedance-2-5")
	if !ok || len(info.ConfigFields) != 1 || info.ConfigFields[0].Type != "password" {
		t.Fatal("APIMart key configuration is missing")
	}
	if _, err := info.New(json.RawMessage(`{}`)); err == nil {
		t.Fatal("empty APIMart key accepted")
	}
	image := "https://media.example/top.jpg?signature=fixture"
	video := "https://media.example/motion.mp4?signature=fixture"
	for _, tc := range []struct {
		name           string
		images, videos []string
	}{
		{name: "text"},
		{name: "image", images: []string{image}},
		{name: "video", videos: []string{video}},
		{name: "mixed", images: []string{image, "https://media.example/bottom.jpg"}, videos: []string{video}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			duration, resolution := 30, "720p"
			if tc.name == "text" {
				duration, resolution = 4, "480p"
			}
			provider := apimartVideoTestProvider(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodPost || r.URL.String() != apimartVideoBaseURL+"/videos/generations" || r.Header.Get("Authorization") != "Bearer apimart-fixture-key" || r.Header.Get("Content-Type") != "application/json" || r.GetBody != nil {
					t.Fatal("incorrect APIMart request transport")
				}
				want := map[string]any{"model": "seedance-2.5", "prompt": "生成新短片", "duration": duration, "size": "9:16", "resolution": resolution, "generate_audio": false, "output_format": "mp4"}
				if len(tc.images) != 0 {
					want["image_urls"] = tc.images
				}
				if len(tc.videos) != 0 {
					want["video_urls"] = tc.videos
				}
				if len(tc.images)+len(tc.videos) != 0 {
					want["omni_reference_task_type"] = "reference"
				}
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				wantJSON, _ := json.Marshal(want)
				var wantBody map[string]json.RawMessage
				_ = json.Unmarshal(wantJSON, &wantBody)
				if !reflect.DeepEqual(body, wantBody) {
					t.Fatalf("wrong APIMart payload: %s", body)
				}
				reply := videoResponse(http.StatusOK, `{"code":200,"data":[{"status":"submitted","task_id":"task_01ABC"}]}`)
				reply.Header = http.Header{"X-Request-Id": []string{"apimart-receipt-1"}}
				return reply, nil
			})
			task, err := provider.CreateVideo(context.Background(), ai.VideoRequest{
				Prompt: "生成新短片", Seconds: strconv.Itoa(duration), Size: "9:16", Resolution: resolution, ImageURLs: tc.images, VideoURLs: tc.videos,
			})
			if err != nil || task.ID != "task_01ABC" || task.SubmissionResponse.HTTPStatus != 200 || task.SubmissionResponse.RequestID != "apimart-receipt-1" {
				t.Fatalf("unexpected receipt: %+v %v", task, err)
			}
		})
	}
}

func TestAPIMartSeedance25SubmissionErrors(t *testing.T) {
	for _, tc := range []struct {
		name, response, message string
		status                  int
		uncertain, beforeSend   bool
	}{
		{name: "known rejection", status: 400, response: `{"error":{"message":"invalid reference"}}`, message: "invalid reference"},
		{name: "balance", status: 402, response: `{"error":{"message":"账户余额不足"}}`, message: "账户余额不足"},
		{name: "sanitize reference", status: 400, response: `{"error":{"message":"bad https://media.example/ref?signature=private"}}`, message: "APIMart 返回 HTTP 400"},
		{name: "gateway", status: 502, response: `{"error":{"message":"bad gateway"}}`, uncertain: true},
		{name: "missing receipt", status: 200, response: `{"code":200,"data":[{"status":"submitted"}]}`, uncertain: true},
		{name: "response lost", uncertain: true},
		{name: "TCP failure before send", beforeSend: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			posts := 0
			provider := apimartVideoTestProvider(func(req *http.Request) (*http.Response, error) {
				posts++
				if tc.beforeSend {
					httptrace.ContextClientTrace(req.Context()).GetConn(req.URL.Host)
				}
				if tc.status == 0 {
					return nil, syscall.ECONNREFUSED
				}
				return videoResponse(tc.status, tc.response), nil
			})
			_, err := provider.CreateVideo(context.Background(), validVideoRequest())
			var result *ai.VideoSubmissionError
			if !errors.As(err, &result) || result.Uncertain != tc.uncertain || result.RetryableBeforeSend != tc.beforeSend || posts != 1 || tc.message != "" && result.Message != tc.message {
				t.Fatalf("unexpected submission outcome: %v, posts=%d", err, posts)
			}
		})
	}
}

func TestAPIMartSeedance25TaskResponses(t *testing.T) {
	for _, tc := range []struct{ payload, status, cost, message, queryIssue string }{
		{payload: `{"id":"task_01ABC","status":"processing","progress":47}`, status: "processing"},
		{payload: `{"id":"task_01ABC","status":"completed","cost":0.3104,"result":{"videos":[{"url":["https://cdn.example/out.mp4","https://cdn.example/mirror.mp4"]}]}}`, status: "completed", cost: "0.3104"},
		{payload: `{"id":"task_01ABC","status":"failed","error":{"message":"InvalidParameter.TaskTypeMismatch"}}`, status: "failed", message: "InvalidParameter.TaskTypeMismatch"},
		{payload: `{"id":"wrong","status":"processing"}`, queryIssue: ai.TaskIssueUnknown},
		{payload: `{"id":"task_01ABC","status":"completed","result":{"videos":[{"url":[]}]}}`, queryIssue: ai.TaskIssueTransient},
	} {
		provider := apimartVideoTestProvider(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodGet || r.URL.String() != apimartVideoBaseURL+"/tasks/task_01ABC?language=zh" || r.Header.Get("Authorization") != "Bearer apimart-fixture-key" {
				t.Fatal("incorrect lookup request")
			}
			return videoResponse(200, `{"code":200,"data":`+tc.payload+`}`), nil
		})
		task, err := provider.GetVideo(context.Background(), "task_01ABC")
		if tc.queryIssue != "" {
			var issue *ai.TaskQueryError
			if !errors.As(err, &issue) || issue.Kind != tc.queryIssue {
				t.Fatalf("incorrect lookup error: %v", err)
			}
			continue
		}
		if err != nil || task.Status != tc.status || task.Cost != tc.cost || task.Error != tc.message {
			t.Fatalf("unexpected lookup %+v: %v", task, err)
		}
		if tc.status == "completed" && (task.Currency != "USD" || !reflect.DeepEqual(task.ResultURLs, []string{"https://cdn.example/out.mp4"})) {
			t.Fatalf("incorrect cost or result: %+v", task)
		}
	}
}

func TestAPIMartSeedance25DraftAndFinalPayloads(t *testing.T) {
	ctx := context.Background()
	for _, fixture := range []struct {
		request ai.VideoRequest
		body    string
	}{
		{
			request: ai.VideoRequest{Mode: "draft", Prompt: "draft", Seconds: "4", Size: "9:16", Resolution: "480p", GenerateAudio: true, ImageURLs: []string{"https://media.example/reference.png"}},
			body:    `{"model":"seedance-2.5","prompt":"draft","duration":4,"size":"9:16","resolution":"480p","generate_audio":true,"image_urls":["https://media.example/reference.png"],"omni_reference_task_type":"reference","output_format":"mp4","draft":true}`,
		},
		{
			request: ai.VideoRequest{Mode: "final", DraftTaskID: "task_01ABC", Resolution: "1080p", Prompt: "inherited", Seconds: "4", Size: "9:16", GenerateAudio: true, VideoURLs: []string{"https://media.example/reference.mp4"}},
			body:    `{"model":"seedance-2.5","draft_task_id":"task_01ABC","resolution":"1080p","output_format":"mp4"}`,
		},
	} {
		t.Run(fixture.request.Mode, func(t *testing.T) {
			provider := apimartVideoTestProvider(func(r *http.Request) (*http.Response, error) {
				var actual, expected map[string]any
				if err := json.NewDecoder(r.Body).Decode(&actual); err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal([]byte(fixture.body), &expected); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(actual, expected) {
					t.Fatalf("sent payload %v, expected %v", actual, expected)
				}
				return videoResponse(200, `{"code":200,"data":[{"task_id":"task_01NEXT"}]}`), nil
			})
			if task, err := provider.CreateVideo(ctx, fixture.request); err != nil || task.ID != "task_01NEXT" {
				t.Fatalf("submission = %+v %v", task, err)
			}
		})
	}
}

func TestAPIMartDraftModesRejectUnsupportedRequestsBeforeSending(t *testing.T) {
	provider := apimartVideoTestProvider(func(r *http.Request) (*http.Response, error) {
		t.Fatal("unexpected APIMart submission")
		return nil, nil
	})
	for _, request := range []ai.VideoRequest{
		{Mode: "draft", Resolution: "720p"},
		{Mode: "draft", Resolution: "480p", DraftTaskID: "task_draft"},
		{Mode: "final", Resolution: "4k", DraftTaskID: "task_draft"},
		{Mode: "final", Resolution: "1080p", DraftTaskID: "task/invalid"},
		{Resolution: "1080p"},
	} {
		if _, err := provider.CreateVideo(context.Background(), request); err == nil {
			t.Fatalf("accepted %+v", request)
		}
	}
	for _, schema := range []*ai.VideoRequestSchema{&apimartSeedance20MiniSchema, &apimartMagi2Schema} {
		provider.schema = schema
		for _, mode := range []string{"draft", "final"} {
			if _, err := provider.CreateVideo(context.Background(), ai.VideoRequest{Mode: mode, Resolution: "1080p", DraftTaskID: "task_draft"}); err == nil {
				t.Fatalf("accepted %s on model without draft capability", mode)
			}
		}
	}
}
