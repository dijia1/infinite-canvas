package service

import (
	"context"
	"encoding/json"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
	"strings"
	"testing"
	"time"
)

func TestVideoDraftProvenanceAndFinalInheritance(t *testing.T) {
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	owner := newID("draft-owner")
	original := CreateVideoTaskRequest{Mode: "draft", Prompt: "original prompt", Seconds: 10, Size: "9:16", Resolution: "480p", GenerateAudio: true, ImageMediaIDs: []string{"old-image"}, VideoMediaIDs: []string{"old-video"}}
	raw, _ := json.Marshal(original)
	source := model.VideoGenerationTask{ID: newID("video-task"), OwnerUID: owner, ClientRequestID: newID("client"), ProviderID: "provider", ProviderType: "maizi-video-seedance-2-5", Status: "succeeded", ProviderTaskID: "f3a1c2d3-4567-49ab-8def-0123456789ab", RequestJSON: string(raw), CreatedAt: time.Now()}
	if err = db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Delete(&model.VideoGenerationTask{}, "id = ?", source.ID) })
	request := CreateVideoTaskRequest{ClientRequestID: "formal-client", Mode: "final", SourceDraftTaskID: source.ID, Prompt: "changed", Seconds: 1, Resolution: "480p", ImageMediaIDs: []string{"untrusted"}}
	normalized, err := normalizeVideoTaskRequest(request)
	if err != nil {
		t.Fatal(err)
	}
	final, _, err := resolveDraftVideoRequest(PortalUser{UID: owner}, normalized)
	if err != nil {
		t.Fatal(err)
	}
	if final.Prompt != original.Prompt || final.Seconds != 10 || final.Size != "9:16" || final.Resolution != "1080p" || !final.GenerateAudio || final.ProviderID != "provider" || len(final.ImageMediaIDs) > 0 || len(final.VideoMediaIDs) > 0 {
		t.Fatalf("incorrect inherited snapshot: %#v", final)
	}
	upstream, err := resolveVideoTaskInputs(context.Background(), PortalUser{UID: owner}, final, nil)
	if err != nil || upstream.DraftTaskID != source.ProviderTaskID || len(upstream.VideoURLs) > 0 || upstream.Prompt != "" {
		t.Fatalf("formal should not resolve or download media: %#v %v", upstream, err)
	}
	for _, bad := range []CreateVideoTaskRequest{{Mode: "final", SourceDraftTaskID: source.ID, ProviderID: "other"}, {Mode: "final", SourceDraftTaskID: "missing"}} {
		if _, _, err := resolveDraftVideoRequest(PortalUser{UID: owner}, bad); err == nil {
			t.Fatal("accepted invalid draft")
		}
	}
	if _, _, err := resolveDraftVideoRequest(PortalUser{UID: "someone-else"}, request); err == nil {
		t.Fatal("accepted another owner's sample")
	}
	hash, _ := videoTaskRequestHash(final)
	retried := request
	retried.ProviderID = "provider"
	retryHash, _ := videoTaskRequestHash(retried)
	if hash != retryHash {
		t.Fatal("formal retry identity depends on inherited fields")
	}
	access, err := mediaVideoGenerationSource(model.Media{OwnerUID: owner, GenerationTaskID: source.ID})
	if err != nil || access == nil || access.TaskID != source.ID || access.Mode != "draft" {
		t.Fatal(access, err)
	}
	provider := model.AIProvider{AspectRatios: []string{"9:16"}, VideoPrices: []model.ImageResolutionPrice{{Resolution: "480p", Amount: decimal.RequireFromString("0.77")}, {Resolution: "1080p", Amount: decimal.RequireFromString("4.2")}}}
	amount, err := videoTaskAmount(provider, final, nil, decimal.Zero)
	if err != nil || amount.String() != "42" {
		t.Fatal(amount, err)
	}
	db.Model(&source).Update("status", "running")
	if _, _, err := resolveDraftVideoRequest(PortalUser{UID: owner}, request); err == nil {
		t.Fatal("accepted unfinished sample")
	}
	db.Model(&source).Updates(map[string]any{"status": "succeeded", "request_json": `{"mode":"","seconds":10}`})
	if _, _, err := resolveDraftVideoRequest(PortalUser{UID: owner}, request); err == nil {
		t.Fatal("accepted normal video as sample")
	}
}

func TestVideoLegacyHashRemainsVersionOne(t *testing.T) {
	req := CreateVideoTaskRequest{ProviderID: "old", Prompt: "move", Seconds: 5, Size: "16:9", Resolution: "720p"}
	expected, _ := canonicalRequestHash(struct {
		Version       int      `json:"version"`
		Kind          string   `json:"kind"`
		ProviderID    string   `json:"providerId"`
		Prompt        string   `json:"prompt"`
		Seconds       int      `json:"seconds"`
		Size          string   `json:"size"`
		Resolution    string   `json:"resolution"`
		GenerateAudio bool     `json:"generateAudio"`
		ImageMediaIDs []string `json:"imageMediaIds"`
		VideoMediaIDs []string `json:"videoMediaIds"`
	}{1, "video", "old", "move", 5, "16:9", "720p", false, []string{}, []string{}})
	got, _ := videoTaskRequestHash(req)
	if got != expected {
		t.Fatal("old task hash changed")
	}
	req.Mode = "draft"
	draft, _ := videoTaskRequestHash(req)
	if got == draft {
		t.Fatal("sample identity equals normal generation")
	}
}

func TestCreateFormalVideoTaskSnapshotsAndReplaysWithoutMediaResolution(t *testing.T) {
	original, err := AdminSettings()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := saveGenerationSettingsForTest(t, original); err != nil {
			t.Error(err)
		}
	})
	provider := model.AIProvider{ID: newID("seedance25"), Name: "Seedance 2.5", Type: "maizi-video-seedance-2-5", Enabled: true, Config: json.RawMessage(`{"apiKey":"fixture","model":"doubao-seedance-2.5"}`), AspectRatios: []string{"16:9"}, VideoPrices: []model.ImageResolutionPrice{{Resolution: "480p", Amount: decimal.RequireFromString("0.77")}, {Resolution: "720p", Amount: decimal.RequireFromString("1.4")}, {Resolution: "1080p", Amount: decimal.RequireFromString("4.2")}}}
	settings := original
	settings.AI = model.AISettings{Providers: []model.AIProvider{provider}, VideoProviderID: provider.ID}
	if _, err = SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	db, _ := repository.DB()
	owner := newID("formal-owner")
	raw, _ := json.Marshal(CreateVideoTaskRequest{Mode: "draft", Prompt: "reviewed", Seconds: 5, Size: "16:9", Resolution: "480p", ImageMediaIDs: []string{"expired-input"}})
	sample := model.VideoGenerationTask{ID: newID("sample"), OwnerUID: owner, ClientRequestID: newID("sample-client"), ProviderID: provider.ID, ProviderType: provider.Type, Status: "succeeded", ProviderTaskID: "f3a1c2d3-4567-49ab-8def-0123456789ab", RequestJSON: string(raw)}
	if err = db.Create(&sample).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Delete(&model.VideoGenerationTask{}, "owner_uid = ?", owner) })
	ctx := WithPortalUser(context.Background(), PortalUser{UID: owner})
	req := CreateVideoTaskRequest{ClientRequestID: newID("final-client"), Mode: "final", SourceDraftTaskID: sample.ID}
	view, err := CreateVideoGenerationTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	saved, found, err := repository.GetVideoGenerationTask(view.ID, owner)
	if err != nil || !found || saved.Amount.String() != "21" {
		t.Fatalf("saved=%#v err=%v", saved, err)
	}
	var snapshot CreateVideoTaskRequest
	if err = json.Unmarshal([]byte(saved.RequestJSON), &snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot.Mode != "final" || snapshot.Prompt != "reviewed" || snapshot.Resolution != "1080p" || snapshot.Seconds != 5 {
		t.Fatalf("snapshot=%#v", snapshot)
	}
	replay, err := CreateVideoGenerationTask(ctx, req)
	if err != nil || replay.ID != view.ID {
		t.Fatal(replay, err)
	}
	req.SourceDraftTaskID = "different"
	if _, err = CreateVideoGenerationTask(ctx, req); err != ErrGenerationRequestConflict {
		t.Fatalf("conflict = %v", err)
	}
}

func TestAPIMartFinalTaskInheritsOwnedDraftAndRejectsExpiredSources(t *testing.T) {
	previous, err := AdminSettings()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := saveGenerationSettingsForTest(t, previous); err != nil {
			t.Error(err)
		}
	})
	provider := model.AIProvider{ID: newID("apimart"), Name: "APIMart Seedance 2.5", Type: apimartSeedance25ProviderType, Enabled: true,
		Config: json.RawMessage(`{"apiKey":"fixture"}`), AspectRatios: []string{"9:16"},
		VideoPrices: []model.ImageResolutionPrice{{Resolution: "720p", Amount: decimal.NewFromInt(2)}, {Resolution: "1080p", Amount: decimal.NewFromInt(3)}},
	}
	settings := previous
	settings.AI = model.AISettings{Providers: []model.AIProvider{provider}, VideoProviderID: provider.ID}
	if _, err := SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	db, _ := repository.DB()
	owner := PortalUser{UID: newID("owner")}
	raw, _ := json.Marshal(CreateVideoTaskRequest{Mode: "draft", Prompt: "reviewed", Seconds: 4, Size: "9:16", Resolution: "480p", GenerateAudio: true, VideoMediaIDs: []string{"no-longer-readable"}})
	sample := model.VideoGenerationTask{ID: newID("sample"), OwnerUID: owner.UID, ClientRequestID: newID("sample-client"), ProviderID: provider.ID, ProviderType: provider.Type,
		Status: "succeeded", ProviderTaskID: "task_APIMART_DRAFT", RequestJSON: string(raw), CreatedAt: time.Now().UTC().Add(-24 * time.Hour)}
	if err := db.Create(&sample).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Where("actor_uid = ?", owner.UID).Delete(&model.OperationLog{})
		db.Where("owner_uid = ?", owner.UID).Delete(&model.VideoGenerationTask{})
	})
	access, err := mediaVideoGenerationSource(model.Media{OwnerUID: owner.UID, GenerationTaskID: sample.ID})
	if err != nil || access == nil || access.Mode != "draft" || access.ExpiresAt == nil || access.ExpiresAt.Sub(access.CreatedAt) != 72*time.Hour {
		t.Fatalf("draft metadata = %+v %v", access, err)
	}
	ctx := WithPortalUser(context.Background(), owner)
	media, err := repository.SaveMedia(model.Media{ID: newID("draft-media"), OwnerUID: owner.UID, GenerationTaskID: sample.ID,
		Source: model.MediaSourceGenerated, ObjectKey: newID("draft-object") + ".mp4", ContentType: "video/mp4", Duration: 4, Bytes: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Delete(&model.Media{}, "id = ?", media.ID) })
	sourceInput := model.WorkflowNode{ID: "source", Type: model.WorkflowNodeVideoInput, MediaID: media.ID}
	finalStep := model.WorkflowNode{ID: "formal", Type: model.WorkflowNodeVideoGeneration, Config: &model.WorkflowNodeConfig{ProviderID: provider.ID, VideoMode: "final"}}
	graph := model.WorkflowGraph{Nodes: []model.WorkflowNode{sourceInput, finalStep},
		Connections: []model.WorkflowConnection{{SourceNodeID: sourceInput.ID, TargetNodeID: finalStep.ID}}}
	if err := validateWorkflowDraftSource(ctx, graph, finalStep); err != nil {
		t.Fatalf("workflow did not accept the owned APIMart draft: %v", err)
	}
	request := CreateVideoTaskRequest{Mode: "final", SourceDraftTaskID: sample.ID, ClientRequestID: newID("final")}
	view, err := CreateVideoGenerationTask(ctx, request)
	if err != nil || view.Status != "queued" {
		t.Fatalf("create formal task = %+v %v", view, err)
	}
	task, found, err := repository.GetVideoGenerationTask(view.ID, owner.UID)
	if err != nil || !found || !task.Amount.Equal(decimal.NewFromInt(12)) {
		t.Fatalf("formal billing snapshot = %+v %v", task.Amount, err)
	}
	var persisted CreateVideoTaskRequest
	if err := json.Unmarshal([]byte(task.RequestJSON), &persisted); err != nil {
		t.Fatal(err)
	}
	upstream, err := resolveVideoTaskInputs(ctx, owner, persisted, nil)
	if err != nil || upstream.DraftTaskID != sample.ProviderTaskID || upstream.Prompt != "" || len(upstream.VideoURLs) != 0 ||
		persisted.Prompt != "reviewed" || persisted.Size != "9:16" || !persisted.GenerateAudio {
		t.Fatalf("formal inheritance = %+v %+v %v", persisted, upstream, err)
	}
	other := WithPortalUser(context.Background(), PortalUser{UID: "other-owner"})
	if _, err := CreateVideoGenerationTask(other, request); err == nil {
		t.Fatal("accepted a draft owned by another user")
	}
	if _, err := CreateVideoGenerationTask(ctx, CreateVideoTaskRequest{ProviderID: provider.ID, ClientRequestID: newID("normal"), Prompt: "normal", Seconds: 4, Size: "9:16", Resolution: "1080p"}); err == nil || !strings.Contains(err.Error(), "仅用于") {
		t.Fatalf("unexpected normal 1080p validation = %v", err)
	}
	if err := db.Model(&sample).Update("created_at", time.Now().UTC().Add(-73*time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	if replay, err := CreateVideoGenerationTask(ctx, request); err != nil || replay.ID != view.ID {
		t.Fatalf("could not recover original final task after draft expiry: %+v %v", replay, err)
	}
	if err := validateWorkflowDraftSource(ctx, graph, finalStep); err == nil || !strings.Contains(err.Error(), "已过期") {
		t.Fatalf("workflow expiry validation = %v", err)
	}
	request.ClientRequestID = newID("expired")
	if _, err := CreateVideoGenerationTask(ctx, request); err == nil || !strings.Contains(err.Error(), "已过期") {
		t.Fatalf("unexpected expired draft validation = %v", err)
	}
}
