package service

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/ai"
	_ "github.com/basketikun/infinite-canvas/ai/providers"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
)

func TestNanoBanana3CanvasAndWorkflowImageTasks(t *testing.T) {
	original, err := AdminSettings()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := saveGenerationSettingsForTest(t, original); err != nil {
			t.Error(err)
		}
	})
	provider := model.AIProvider{
		ID: newID("nano-banana-3"), Name: "Gemini Nano Banana 3", Type: "maizi-nano-banana-3", Enabled: true,
		Config: json.RawMessage(`{"apiKey":"fixture-nano-key"}`), AspectRatios: []string{"5:4", "1:1"},
	}
	for _, resolution := range []string{"1K", "2K", "4K"} {
		provider.ImagePrices = append(provider.ImagePrices, model.ImageResolutionPrice{Resolution: resolution, Amount: decimal.RequireFromString("0.125")})
	}
	settings := original
	settings.AI = model.AISettings{ImageProviderID: provider.ID, Providers: []model.AIProvider{provider}}
	if _, err := SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	status, err := PublicSettings()
	if err != nil || len(status.ImageModels) != 1 || status.ImageModels[0].ID != provider.ID {
		t.Fatalf("public model list = %+v: %v", status.ImageModels, err)
	}
	schema := status.ImageModels[0].ImageRequestSchema
	if schema == nil || schema.MaxReferenceImages != 9 || schema.SupportsMask {
		t.Fatalf("public schema = %+v", schema)
	}
	encoded, err := json.Marshal(status)
	if err != nil || strings.Contains(string(encoded), "fixture-nano-key") || strings.Contains(string(encoded), "8K") {
		t.Fatalf("public metadata exposed the key or 8K: %v", err)
	}
	bad := settings
	bad.AI.Providers = []model.AIProvider{provider}
	bad.AI.Providers[0].ImagePrices = []model.ImageResolutionPrice{{Resolution: "8K"}}
	if _, err := SaveSettings(bad); err == nil {
		t.Fatal("administrative configuration enabled 8K before verification")
	}

	store := &versionedTaskInputStore{objects: make(map[string][]versionedTestObject)}
	originalInputs, originalTransport := taskInputStoreFactory, http.DefaultTransport
	taskInputStoreFactory = func() (imageStore, error) { return store, nil }
	t.Cleanup(func() { taskInputStoreFactory, http.DefaultTransport = originalInputs, originalTransport })

	owner := PortalUser{UID: newID("nano-banana-owner")}
	ctx := WithPortalUser(t.Context(), owner)
	var ids []string
	for i := range 9 {
		key := fmt.Sprintf("references/source-%d.png", i)
		store.objects[key] = []versionedTestObject{{data: tinyPNG, contentType: "image/png", etag: "source", versionID: "version"}}
		media, err := repository.SaveMedia(model.Media{
			ID: newID("media"), OwnerUID: owner.UID, Source: model.MediaSourceUpload, ObjectKey: key,
			ObjectVersionID: "version", ObjectETag: "source", ContentType: "image/png", Bytes: int64(len(tinyPNG)), Filename: "source.png",
		})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, media.ID)
	}

	generation := CreateImageTaskRequest{ClientRequestID: newID("canvas-image-request"), ProviderID: provider.ID, Mode: ImageTaskModeGeneration,
		Request: ai.ImageRequest{Prompt: "文生图", Count: 1, Quality: "auto", Background: "opaque", OutputFormat: "jpeg"}}
	node := model.WorkflowNode{Config: &model.WorkflowNodeConfig{
		ProviderID: provider.ID, Size: "5:4", Resolution: "4K", Options: map[string]any{"thinkingLevel": "high"},
	}}
	inputs := workflowResolvedInputs{Prompt: "参考图改图", ImageMediaIDs: ids}
	if err := validateWorkflowImageNode(settings.AI, node, inputs); err != nil {
		t.Fatal(err)
	}
	edit, err := workflowImageRequest(node, inputs, newID("workflow-image-request"))
	if err != nil {
		t.Fatal(err)
	}
	invalid := edit
	invalid.ReferenceMediaIDs = append(ids[:len(ids):len(ids)], ids[0])
	if _, err := CreateImageTask(ctx, invalid); err == nil || !strings.Contains(err.Error(), "最多支持 9 张") {
		t.Fatalf("request with ten stored media accepted: %v", err)
	}

	for _, tc := range []struct {
		name, resolution, thinking string
		request                    CreateImageTaskRequest
		submitStatus               int
	}{
		{"canvas text to image", "1K", "medium", generation, http.StatusOK},
		{"workflow reference edit with delayed receipt", "4K", "high", edit, http.StatusGatewayTimeout},
	} {
		t.Run(tc.name, func(t *testing.T) {
			view, err := CreateImageTask(ctx, tc.request)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = repository.DeleteImageGenerationTask(view.ID) })
			item, found, err := repository.GetImageGenerationTask(view.ID)
			if err != nil || !found {
				t.Fatalf("task was not persisted: %v", err)
			}
			if item.Resolution != tc.resolution || item.Amount.String() != "0.125" {
				t.Fatalf("task resolution=%s amount=%s", item.Resolution, item.Amount)
			}
			if item.Status == model.ImageTaskPreparing {
				prepareImageGenerationTask(ctx, item)
				item, found, err = repository.GetImageGenerationTask(view.ID)
				if err != nil || !found {
					t.Fatalf("prepared task was not persisted: %v", err)
				}
			}
			if item.Status != model.ImageTaskQueued {
				t.Fatalf("task status after preparation = %s", item.Status)
			}

			db, err := repository.DB()
			if err != nil {
				t.Fatal(err)
			}
			lease := time.Now().Add(time.Minute)
			item.ClaimID, item.LeaseUntil = newID("claim"), &lease
			if err := db.Model(&item).Updates(map[string]any{"claim_id": item.ClaimID, "lease_until": lease}).Error; err != nil {
				t.Fatal(err)
			}

			var submissions, polls, downloads int
			http.DefaultTransport = seedreamNSFWTestTransport(func(r *http.Request) (*http.Response, error) {
				response := &http.Response{StatusCode: http.StatusOK, Header: make(http.Header)}
				switch {
				case r.Method == http.MethodPost && r.URL.String() == "https://www.maizitech.ai/v1/images/generations":
					submissions++
					var body struct {
						Model         string   `json:"model"`
						Resolution    string   `json:"resolution"`
						ThinkingLevel string   `json:"thinking_level"`
						Images        []string `json:"images"`
					}
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Fatal(err)
					}
					if body.Model != "gemini-nano-banana-3" || body.Resolution != tc.resolution || body.ThinkingLevel != tc.thinking ||
						len(body.Images) != len(tc.request.ReferenceMediaIDs) || r.Header.Get("Authorization") != "Bearer fixture-nano-key" {
						t.Fatalf("unexpected provider submission: %+v", body)
					}
					for i, url := range body.Images {
						if !strings.HasPrefix(url, "https://signed.example/"+imageTaskInputPrefix(view.ID)) ||
							!strings.HasSuffix(url, "?versionId=snapshot-version") {
							t.Fatalf("reference %d does not use a signed task snapshot", i)
						}
					}
					response.StatusCode = tc.submitStatus
					response.Body = io.NopCloser(strings.NewReader(`{"data":[{"task_id":"nano-original","status":"processing"}]}`))
				case r.Method == http.MethodGet && r.URL.String() == "https://www.maizitech.ai/v1/tasks/nano-original":
					polls++
					response.Body = io.NopCloser(strings.NewReader(`{"id":"nano-original","status":"completed","result_urls":["https://image-fixture.test/result.png"]}`))
				case r.Method == http.MethodGet && r.URL.String() == "https://image-fixture.test/result.png":
					downloads++
					response.Header.Set("Content-Type", "image/png")
					response.Body = io.NopCloser(bytes.NewReader(tinyPNG))
				default:
					t.Fatalf("unexpected HTTP request: %s %s", r.Method, r.URL)
				}
				return response, nil
			})

			executeImageTask(ctx, item)
			ready, err := GetImageTask(ctx, view.ID)
			if err != nil || ready.Status != string(model.ImageTaskSucceeded) || len(ready.Images) != 1 ||
				submissions != 1 || polls != 1 || downloads != 1 {
				t.Fatalf("result=%+v requests=%d/%d/%d err=%v", ready, submissions, polls, downloads, err)
			}
			image, found, err := repository.GetMedia(ready.Images[0].MediaID)
			if err != nil || !found || image.OwnerUID != owner.UID || image.Source != model.MediaSourceGenerated || image.ObjectVersionID == "" {
				t.Fatalf("result media=%+v err=%v", image, err)
			}
		})
	}
}
