package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
)

type apimartTestTransport func(*http.Request) (*http.Response, error)

func (transport apimartTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestAPIMartSeedance25CanvasTask(t *testing.T) {
	previousConfig, previousTransport, previousDownload := config.Cfg, http.DefaultTransport, videoDownloadClient
	previousSettings, err := repository.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		config.Cfg, http.DefaultTransport, videoDownloadClient = previousConfig, previousTransport, previousDownload
		current, err := repository.GetSettings()
		if err != nil {
			t.Error(err)
			return
		}
		previousSettings.Revision = current.Revision
		if _, err := repository.SaveSettings(previousSettings, now()); err != nil {
			t.Error(err)
		}
	})
	videoData := []byte("fixture video bytes")
	var uploads atomic.Int32
	oss := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead && uploads.Load() == 0 {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Method == http.MethodPut {
			got, err := io.ReadAll(r.Body)
			if err != nil || !bytes.Equal(got, videoData) {
				t.Error("OSS did not receive the expected video")
			}
			uploads.Add(1)
		} else if r.Method == http.MethodHead {
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", fmt.Sprint(len(videoData)))
		} else {
			t.Errorf("unexpected OSS operation %s", r.Method)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("x-oss-version-id", "fixture-video-version")
		w.Header().Set("ETag", "fixture-video-etag")
	}))
	defer oss.Close()
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "apimart-fixture"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = oss.URL, oss.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret, config.Cfg.OSSSignedURLTTL = "fixture", "fixture", "15m"
	provider := model.AIProvider{
		ID: "apimart-test", Type: "apimart-video-seedance-2-5", Name: "Seedance 2.5（APIMart）", Enabled: true,
		Config: json.RawMessage(`{"apiKey":"apimart-fixture-key"}`), AspectRatios: []string{"9:16", "16:9"},
		VideoPrices: []model.ImageResolutionPrice{{Resolution: "480p", Amount: decimal.NewFromInt(1)}, {Resolution: "720p", Amount: decimal.RequireFromString("1.25")}},
	}
	maizi := model.AIProvider{ID: "maizi-test", Type: "maizi-video-seedance-2-5", Name: "Maizi", Enabled: true,
		Config: json.RawMessage(`{"apiKey":"maizi-fixture-key","model":"doubao-seedance-2.5"}`), AspectRatios: []string{"16:9"},
		VideoPrices: []model.ImageResolutionPrice{{Resolution: "720p", Amount: decimal.NewFromInt(1)}},
	}
	settings := model.Settings{Revision: previousSettings.Revision, AI: model.AISettings{Providers: []model.AIProvider{maizi, provider}, VideoProviderID: maizi.ID}}
	if _, err := SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	public, err := PublicSettings()
	if err != nil || len(public.VideoModels) != 2 || public.VideoModels[1].ID != provider.ID || public.DefaultVideoModelID != maizi.ID {
		t.Fatalf("APIMart must be a separate selectable model: %+v %v", public, err)
	}
	schema := public.VideoModels[1].VideoRequestSchema
	if schema.DefaultResolution != "720p" || schema.MinReferenceVideoDuration != 2 || schema.MaxReferenceVideoDuration != 30 || !schema.DefaultGenerateAudio || len(schema.Resolutions) != 2 {
		t.Fatalf("incorrect APIMart options: %+v", schema)
	}
	owner := PortalUser{UID: newID("apimart-owner")}
	ctx := WithPortalUser(context.Background(), owner)
	newMedia := func(key, contentType string, duration float64) string {
		t.Helper()
		item, err := repository.SaveMedia(model.Media{ID: newID("apimart-ref"), OwnerUID: owner.UID, ObjectKey: key, ContentType: contentType, Duration: duration, Bytes: 100})
		if err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	image := newMedia("images/apimart-ref.png", "image/png", 0)
	short := newMedia("images/apimart-short.mp4", "video/mp4", 1.99)
	two := newMedia("images/apimart-two.mp4", "video/mp4", 2)
	long := newMedia("images/apimart-long.mp4", "video/mp4", 28)
	request := CreateVideoTaskRequest{
		ClientRequestID: newID("apimart-request"), ProviderID: provider.ID, Prompt: "参考素材生成新视频", Seconds: 9, Size: "9:16", Resolution: "720p", ImageMediaIDs: []string{image},
	}
	for _, fixture := range []struct {
		ids     []string
		message string
	}{{[]string{short}, "每段参考视频至少需要 2 秒"}, {[]string{two, long, two}, "参考视频总时长不能超过 30 秒"}} {
		request.VideoMediaIDs = fixture.ids
		if _, err := CreateVideoGenerationTask(ctx, request); err == nil || err.Error() != fixture.message {
			t.Fatalf("unexpected validation: %v", err)
		}
	}
	request.VideoMediaIDs = []string{two, long}
	view, err := CreateVideoGenerationTask(ctx, request)
	if err != nil || view.Status != "queued" {
		t.Fatalf("create = %+v %v", view, err)
	}
	posts, queries, resultReads := 0, 0, 0
	transport := apimartTestTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == strings.TrimPrefix(oss.URL, "http://") {
			return previousTransport.RoundTrip(r)
		}
		var body []byte
		switch {
		case r.URL.String() == "https://api.apimart.ai/v1/videos/generations" && r.Method == http.MethodPost:
			posts++
			if r.Header.Get("Authorization") != "Bearer apimart-fixture-key" {
				t.Fatal("wrong supplier key")
			}
			var payload struct {
				ImageURLs []string `json:"image_urls"`
				VideoURLs []string `json:"video_urls"`
				Mode      string   `json:"omni_reference_task_type"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				return nil, err
			}
			if len(payload.ImageURLs) != 1 || len(payload.VideoURLs) != 2 || payload.Mode != "reference" || !strings.Contains(payload.ImageURLs[0], "apimart-ref.png?") || !strings.Contains(payload.VideoURLs[0], "apimart-two.mp4?") || !strings.Contains(payload.VideoURLs[1], "apimart-long.mp4?") {
				t.Fatal("signed references were missing or out of order")
			}
			body = []byte(`{"code":200,"data":[{"task_id":"task_APIMART_TEST","status":"submitted"}]}`)
		case r.URL.String() == "https://api.apimart.ai/v1/tasks/task_APIMART_TEST?language=zh" && r.Method == http.MethodGet:
			queries++
			body = []byte(`{"code":200,"data":{"id":"task_APIMART_TEST","status":"completed","cost":0.3104,"result":{"videos":[{"url":["https://cdn.example.invalid/seedance-result.mp4"]}]}}}`)
		case r.URL.String() == "https://cdn.example.invalid/seedance-result.mp4" && r.Method == http.MethodGet:
			resultReads++
			body = videoData
		default:
			return nil, fmt.Errorf("unexpected network destination %s", r.URL.Host)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body)), Request: r}, nil
	})
	http.DefaultTransport = transport
	videoDownloadClient = &http.Client{Transport: transport}
	stepTime := time.Now().UTC()
	for _, state := range []string{"running", "saving", "succeeded"} {
		item, found, err := repository.ClaimNextVideoGenerationTask(stepTime)
		if err != nil || !found || item.ID != view.ID || !item.Amount.Equal(decimal.RequireFromString("11.25")) {
			t.Fatalf("claim id=%s amount=%s found=%t err=%v", item.ID, item.Amount, found, err)
		}
		if err := processVideoTaskStep(ctx, item, stepTime); err != nil {
			t.Fatal(err)
		}
		updated := readWorkerVideo(t, item)
		if updated.Status != state || updated.ProviderTaskID != "task_APIMART_TEST" {
			t.Fatalf("worker outcome status=%s error=%s", updated.Status, updated.Error)
		}
		if state == "succeeded" && (updated.UpstreamCost != "0.3104" || updated.UpstreamCurrency != "USD") {
			t.Fatal("actual supplier charge was not preserved")
		}
		stepTime = updated.NextPollAt
	}
	completed, err := GetVideoGenerationTask(ctx, view.ID)
	if err != nil || len(completed.ResultMediaIDs) != 1 || posts != 1 || queries != 1 || resultReads != 1 || uploads.Load() != 1 {
		t.Fatalf("final result=%+v posts=%d queries=%d reads=%d uploads=%d err=%v", completed, posts, queries, resultReads, uploads.Load(), err)
	}
}
