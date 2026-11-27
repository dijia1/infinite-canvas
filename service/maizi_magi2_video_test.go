package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
)

type magi2TestTransport func(*http.Request) (*http.Response, error)

func (fn magi2TestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestMagi2VideoAdmissionAndTaskReceipt(t *testing.T) {
	previousConfig, previousTransport := config.Cfg, http.DefaultTransport
	previousSettings, err := repository.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		config.Cfg, http.DefaultTransport = previousConfig, previousTransport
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
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "fixture"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = "https://oss.example.invalid", "https://oss.example.invalid"
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret, config.Cfg.OSSSignedURLTTL = "fixture", "fixture", "15m"
	provider := model.AIProvider{
		ID: "magi-test", Type: "maizi-video-magi-2", Name: "MAGI-2", Enabled: true,
		Config: json.RawMessage(`{"apiKey":"fixture-key","model":"magi-2"}`), AspectRatios: []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"},
		VideoPrices: []model.ImageResolutionPrice{{Resolution: "1080p", Amount: decimal.RequireFromString("0.56")}},
	}
	if _, err := SaveSettings(model.Settings{Revision: previousSettings.Revision, AI: model.AISettings{Providers: []model.AIProvider{provider}}}); err != nil {
		t.Fatal(err)
	}
	public, err := PublicSettings()
	if err != nil || len(public.VideoModels) != 1 {
		t.Fatalf("MAGI-2 not available: %v, %v", public.VideoModels, err)
	}
	schema := public.VideoModels[0].VideoRequestSchema
	if schema == nil || !schema.DefaultGenerateAudio || schema.MaxReferenceImages != 10 || schema.MaxReferenceVideos != 5 || len(schema.Resolutions) != 1 || schema.Resolutions[0].Price != "0.56" {
		t.Fatalf("wrong public schema: %+v", schema)
	}
	owner := PortalUser{UID: newID("magi-owner")}
	ctx := WithPortalUser(context.Background(), owner)
	image := model.Media{ID: newID("magi-image"), OwnerUID: owner.UID, ObjectKey: "images/image.png", ContentType: "image/png", Bytes: 100}
	video := model.Media{ID: newID("magi-video"), OwnerUID: owner.UID, ObjectKey: "images/video.mp4", ContentType: "video/mp4", Duration: 16, Bytes: 100}
	for _, media := range []model.Media{image, video} {
		if _, err := repository.SaveMedia(media); err != nil {
			t.Fatal(err)
		}
	}
	request := CreateVideoTaskRequest{ClientRequestID: newID("magi-request"), ProviderID: provider.ID, Prompt: "产品短片", Seconds: 5, Size: "16:9", Resolution: "1080p", GenerateAudio: true, ImageMediaIDs: []string{image.ID}, VideoMediaIDs: []string{video.ID}}
	invalid := request
	invalid.Resolution = "720p"
	if _, err := CreateVideoGenerationTask(ctx, invalid); err == nil {
		t.Fatal("unsupported resolution entered the task queue")
	}
	view, err := CreateVideoGenerationTask(ctx, request)
	if err != nil || view.Status != "queued" {
		t.Fatalf("create = %+v, %v", view, err)
	}
	t.Cleanup(func() {
		db, err := repository.DB()
		if err != nil {
			t.Error(err)
			return
		}
		if err := db.Delete(&model.VideoGenerationTask{}, "id = ?", view.ID).Error; err != nil {
			t.Error(err)
		}
	})
	item, found, err := repository.ClaimNextVideoGenerationTask(time.Now().UTC())
	if err != nil || !found || item.ID != view.ID || !item.Amount.Equal(decimal.RequireFromString("2.80")) {
		t.Fatalf("claim = %s, amount = %s, found = %t, err = %v", item.ID, item.Amount, found, err)
	}
	posts, queries := 0, 0
	http.DefaultTransport = magi2TestTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "www.maizitech.ai" || r.Header.Get("Authorization") != "Bearer fixture-key" {
			return nil, fmt.Errorf("unexpected HTTP request to %s", r.URL.Host)
		}
		response := `{"task_id":"magi-fixture-task","status":"processing","progress":25}`
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/videos/generations":
			posts++
			var body struct {
				Model, Prompt string
				ImageURLs     []string `json:"image_urls"`
				VideoURLs     []string `json:"video_urls"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				return nil, err
			}
			if body.Model != "magi-2" || body.Prompt != request.Prompt || len(body.ImageURLs) != 1 || len(body.VideoURLs) != 1 || !strings.Contains(body.ImageURLs[0], "/images/image.png?") || !strings.Contains(body.VideoURLs[0], "/images/video.mp4?") {
				t.Fatal("submission did not include the expected signed references")
			}
		case r.Method == http.MethodGet && r.URL.Path == "/v1/tasks/magi-fixture-task":
			queries++
		default:
			return nil, fmt.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(response)), Request: r}, nil
	})
	if err := processVideoTaskStep(ctx, item, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	item = readWorkerVideo(t, item)
	if item.Status != "running" || item.ProviderTaskID != "magi-fixture-task" || posts != 1 {
		t.Fatalf("receipt state = %s, id = %s, posts = %d", item.Status, item.ProviderTaskID, posts)
	}
	item, found, err = repository.ClaimNextVideoGenerationTask(item.NextPollAt)
	if err != nil || !found || item.ID != view.ID {
		t.Fatalf("poll claim = %s, found = %t, err = %v", item.ID, found, err)
	}
	if err := processVideoTaskStep(ctx, item, item.NextPollAt); err != nil {
		t.Fatal(err)
	}
	if item = readWorkerVideo(t, item); item.Status != "running" || item.Progress != 25 || posts != 1 || queries != 1 {
		t.Fatalf("poll state = %s, progress = %d, posts = %d, queries = %d", item.Status, item.Progress, posts, queries)
	}
}
