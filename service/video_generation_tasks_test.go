package service

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/basketikun/infinite-canvas/ai"
	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func configureVideoReferenceStorage(t *testing.T, endpoint string) {
	t.Helper()
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = endpoint, endpoint
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret = "fake", "fake"
	config.Cfg.OSSSignedURLTTL = "15m"
}

func TestVideoReferencesUseSavedDurationWithoutDownloading(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.Error(w, "video download forbidden", http.StatusBadRequest)
	}))
	defer server.Close()
	configureVideoReferenceStorage(t, server.URL)
	mini, ok := ai.Type("apimart-video-seedance-2-0-mini")
	if !ok {
		t.Fatal("APIMart Mini is missing")
	}
	for _, test := range []struct {
		name      string
		durations []float64
		wantError string
		schema    *ai.VideoRequestSchema
	}{
		{"at-limit", []float64{15}, "", nil},
		{"combined-at-limit", []float64{7, 8}, "", nil},
		{"over-limit", []float64{7, 8.1}, "不能超过 15 秒", nil},
		{"missing-duration", []float64{0}, "请重新上传", nil},
		{"mini-no-video", nil, "", mini.VideoRequestSchema},
		{"mini-minimum-exclusive", []float64{0.6, 1.2}, "总时长须大于 1.8 秒且小于 15.2 秒", mini.VideoRequestSchema},
		{"mini-combined-short-clips", []float64{0.61, 1.2}, "", mini.VideoRequestSchema},
		{"mini-allowed-over-15", []float64{7.1, 8}, "", mini.VideoRequestSchema},
		{"mini-maximum-exclusive", []float64{7.1, 8.1}, "总时长须大于 1.8 秒且小于 15.2 秒", mini.VideoRequestSchema},
		{"mini-missing-duration", []float64{0, 3}, "请重新上传", mini.VideoRequestSchema},
	} {
		t.Run(test.name, func(t *testing.T) {
			user := PortalUser{UID: newID("video-owner")}
			input := CreateVideoTaskRequest{Prompt: "test", Seconds: 5}
			graph := model.WorkflowGraph{}
			for _, duration := range test.durations {
				item := model.Media{ID: newID("video-ref"), OwnerUID: user.UID, ObjectKey: newID("video-input") + ".mp4", ContentType: "video/mp4", Duration: duration, Bytes: 80 << 20, Width: 720, Height: 1280}
				if _, err := repository.SaveMedia(item); err != nil {
					t.Fatal(err)
				}
				input.VideoMediaIDs = append(input.VideoMediaIDs, item.ID)
				graph.Nodes = append(graph.Nodes, model.WorkflowNode{ID: item.ID, Type: model.WorkflowNodeVideoInput, MediaID: item.ID})
				graph.Connections = append(graph.Connections, model.WorkflowConnection{SourceNodeID: item.ID, TargetNodeID: "generation"})
			}
			result, err := resolveVideoTaskInputs(context.Background(), user, input, test.schema)
			if test.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), test.wantError) {
					t.Fatalf("expected %q, got %v", test.wantError, err)
				}
			} else if err != nil || len(result.VideoURLs) != len(input.VideoMediaIDs) {
				t.Fatalf("resolve references: %+v %v", result, err)
			}
			if test.schema != nil {
				media, err := repository.GetMediaWithVisibility(input.VideoMediaIDs)
				if err != nil {
					t.Fatal(err)
				}
				_, err = workflowVideoReferenceSeconds(graph, "generation", test.schema, media)
				if (test.wantError == "" && err != nil) || (test.wantError != "" && (err == nil || !strings.Contains(err.Error(), test.wantError))) {
					t.Fatalf("workflow expected %q, got %v", test.wantError, err)
				}
			}
		})
	}
	t.Run("preserves-order-and-rechecks-access", func(t *testing.T) {
		user := PortalUser{UID: newID("video-owner")}
		save := func(owner, kind, suffix string) string {
			id := newID("reference")
			if _, err := repository.SaveMedia(model.Media{ID: id, OwnerUID: owner, ObjectKey: id + suffix, ContentType: kind, Duration: 3, Width: 720, Height: 1280, Bytes: 4096}); err != nil {
				t.Fatal(err)
			}
			return id
		}
		shared := save(newID("another"), "image/png", ".png")
		mine := save(user.UID, "image/png", ".png")
		clip := save(user.UID, "video/mp4", ".mp4")
		db, err := repository.DB()
		if err != nil {
			t.Fatal(err)
		}
		public := model.PublicImage{ID: newID("public"), MediaID: shared, UploaderUID: user.UID, Title: "reference", CreatedAt: now()}
		if err := db.Create(&public).Error; err != nil {
			t.Fatal(err)
		}
		request := CreateVideoTaskRequest{ImageMediaIDs: []string{shared, mine, shared}, VideoMediaIDs: []string{clip, clip}}
		refs, err := loadVideoReferences(user.UID, request, nil)
		if err != nil || len(refs.media) != 3 || !refs.seconds.Equal(decimal.NewFromInt(6)) {
			t.Fatalf("metadata: count=%d seconds=%v err=%v", len(refs.media), refs.seconds, err)
		}
		result, err := resolveVideoTaskInputs(context.Background(), user, request, nil)
		if err != nil || len(result.ImageURLs) != 3 || !strings.Contains(result.ImageURLs[0], shared) || !strings.Contains(result.ImageURLs[1], mine) || result.ImageURLs[0] != result.ImageURLs[2] || len(result.VideoURLs) != 2 || result.VideoURLs[0] != result.VideoURLs[1] {
			t.Fatalf("ordered signed references were not preserved: %v", err)
		}
		if err := db.Delete(&public).Error; err != nil {
			t.Fatal(err)
		}
		if _, err := resolveVideoTaskInputs(context.Background(), user, request, nil); err == nil || !strings.Contains(err.Error(), "无权") {
			t.Fatalf("revoked public reference: %v", err)
		}
		request.ImageMediaIDs = []string{clip}
		if _, err := loadVideoReferences(user.UID, request, nil); err == nil || !strings.Contains(err.Error(), "类型") {
			t.Fatalf("invalid reference type: %v", err)
		}
		request.ImageMediaIDs = []string{mine}
		if err := db.Model(&model.Media{}).Where("id = ?", mine).Update("cleanup_status", model.MediaCleanupDeleting).Error; err != nil {
			t.Fatal(err)
		}
		if _, err := resolveVideoTaskInputs(context.Background(), user, request, nil); err == nil || !strings.Contains(err.Error(), "删除") {
			t.Fatalf("cleanup reference: %v", err)
		}
	})
	if requests.Load() != 0 {
		t.Fatalf("reference resolution made %d OSS requests", requests.Load())
	}
}

func TestVideoRequestBoundariesAndPriceSnapshot(t *testing.T) {
	provider := model.AIProvider{AspectRatios: []string{"16:9"}, VideoPrices: []model.ImageResolutionPrice{{Resolution: "720p", Amount: decimal.RequireFromString("0.1234")}}}
	validate := func(request CreateVideoTaskRequest) error {
		if err := validateVideoTaskRequest(request); err != nil {
			return err
		}
		return validateVideoRequestCapabilities(request, provider, ai.ProviderType{})
	}
	request := CreateVideoTaskRequest{ClientRequestID: "client", Prompt: "test", Seconds: 4, Size: "16:9", Resolution: "720p"}
	for _, seconds := range []int{4, 15} {
		request.Seconds = seconds
		if err := validate(request); err != nil {
			t.Fatal(err)
		}
	}
	for _, seconds := range []int{0, 3, 16} {
		request.Seconds = seconds
		if err := validate(request); err == nil {
			t.Fatal("invalid seconds accepted")
		}
	}
	request.Seconds = 5
	request.ImageMediaIDs = make([]string, 9)
	for i := range request.ImageMediaIDs {
		request.ImageMediaIDs[i] = "image"
	}
	request.VideoMediaIDs = []string{"v1", "v2", "v3"}
	if err := validate(request); err != nil {
		t.Fatal(err)
	}
	request.ImageMediaIDs = append(request.ImageMediaIDs, "tenth")
	if err := validate(request); err == nil {
		t.Fatal("ten images accepted")
	}
	request.ImageMediaIDs = nil
	request.VideoMediaIDs = append(request.VideoMediaIDs, "fourth")
	if err := validate(request); err == nil {
		t.Fatal("four videos accepted")
	}
	amount, err := videoTaskAmount(provider, request, nil, decimal.Zero)
	if err != nil || !amount.Equal(decimal.RequireFromString("0.617")) {
		t.Fatal(amount, err)
	}
	provider.VideoPrices[0].Amount = decimal.NewFromInt(9)
	if !amount.Equal(decimal.RequireFromString("0.617")) {
		t.Fatal("snapshot changed")
	}
	request.Size = "3:1"
	if _, err := videoTaskAmount(provider, request, nil, decimal.Zero); err == nil {
		t.Fatal("unconfigured ratio accepted")
	}
}

func TestVideoRequestCapabilitiesUseSelectedProviderType(t *testing.T) {
	info := ai.ProviderType{VideoRequestSchema: &ai.VideoRequestSchema{
		MinDuration: 5, MaxDuration: 15, DefaultDuration: 5,
		MaxReferenceImages: 9, MaxReferenceVideos: 0, SupportsAudio: false,
	}}
	provider := model.AIProvider{
		AspectRatios: []string{"16:9"},
		VideoPrices:  []model.ImageResolutionPrice{{Resolution: "administrator-resolution", Amount: decimal.RequireFromString("0.25")}},
	}
	valid := CreateVideoTaskRequest{Seconds: 5, Size: "16:9", Resolution: "administrator-resolution", ImageMediaIDs: []string{"image"}}
	if err := validateVideoRequestCapabilities(valid, provider, info); err != nil {
		t.Fatalf("valid request = %v", err)
	}
	cases := []CreateVideoTaskRequest{
		{Seconds: 4, Size: "16:9", Resolution: "administrator-resolution"},
		{Seconds: 5, Size: "16:9", Resolution: "administrator-resolution", VideoMediaIDs: []string{"video"}},
		{Seconds: 5, Size: "16:9", Resolution: "administrator-resolution", GenerateAudio: true},
	}
	for _, request := range cases {
		if err := validateVideoRequestCapabilities(request, provider, info); err == nil {
			t.Fatalf("unsupported request was accepted: %#v", request)
		}
	}
	if err := validateVideoRequestCapabilities(CreateVideoTaskRequest{Seconds: 5, Size: "9:16", Resolution: "administrator-resolution"}, provider, info); err == nil {
		t.Fatal("unconfigured ratio was accepted")
	}
	if err := validateVideoRequestCapabilities(CreateVideoTaskRequest{Seconds: 5, Size: "16:9", Resolution: "removed-resolution"}, provider, info); err == nil {
		t.Fatal("unconfigured resolution was accepted")
	}
}

func TestNormalizeAndHashVideoTaskRequestUsesStableOrderedIdentity(t *testing.T) {
	request, err := normalizeVideoTaskRequest(CreateVideoTaskRequest{ClientRequestID: " client ", ProviderID: " provider ", Prompt: " make it move ", Seconds: 5, Size: " 16:9 ", Resolution: " 720p ", GenerateAudio: true, ImageMediaIDs: []string{" image-a ", "image-b"}, VideoMediaIDs: []string{" video-a "}})
	if err != nil {
		t.Fatal(err)
	}
	if request.ClientRequestID != "client" || request.ProviderID != "provider" || request.Prompt != "make it move" || request.Size != "16:9" || request.Resolution != "720p" || request.ImageMediaIDs[0] != "image-a" || request.VideoMediaIDs[0] != "video-a" {
		t.Fatalf("normalized video request = %#v", request)
	}
	first, err := videoTaskRequestHash(request)
	if err != nil || len(first) != 64 {
		t.Fatalf("videoTaskRequestHash() = %q, %v", first, err)
	}
	equivalent := request
	equivalent.ClientRequestID = "another-client"
	if got, err := videoTaskRequestHash(equivalent); err != nil || got != first {
		t.Fatalf("equivalent video hash = %q, %v; want %q", got, err, first)
	}
	for name, mutate := range map[string]func(*CreateVideoTaskRequest){
		"provider": func(request *CreateVideoTaskRequest) { request.ProviderID = "provider-b" },
		"prompt":   func(request *CreateVideoTaskRequest) { request.Prompt = "different" },
		"audio":    func(request *CreateVideoTaskRequest) { request.GenerateAudio = false },
		"media order": func(request *CreateVideoTaskRequest) {
			request.ImageMediaIDs = []string{"image-b", "image-a"}
		},
	} {
		changed := request
		changed.ImageMediaIDs = append([]string{}, request.ImageMediaIDs...)
		changed.VideoMediaIDs = append([]string{}, request.VideoMediaIDs...)
		mutate(&changed)
		if got, err := videoTaskRequestHash(changed); err != nil || got == first {
			t.Errorf("%s video hash = %q, %v; want different from %q", name, got, err, first)
		}
	}
}

type workerVideoProvider struct {
	task  ai.VideoTask
	err   error
	calls *int
}

type retryBudgetVideoProvider struct {
	createCalls int
	getCalls    int
}

func (p *retryBudgetVideoProvider) CreateVideo(context.Context, ai.VideoRequest) (ai.VideoTask, error) {
	p.createCalls++
	return ai.VideoTask{}, errors.New("must not create a replacement video task")
}

func (p *retryBudgetVideoProvider) GetVideo(context.Context, string) (ai.VideoTask, error) {
	p.getCalls++
	return ai.VideoTask{}, errors.New("transient provider poll failure")
}

func pauseVideoAfterFivePollFailures(t *testing.T, id string, ownerUID string, clientRequestID string) (model.VideoGenerationTask, *retryBudgetVideoProvider) {
	t.Helper()
	current := time.Now().UTC().Truncate(time.Microsecond)
	provider := &retryBudgetVideoProvider{}
	providerType := id + "-provider"
	if err := ai.Register(ai.ProviderType{
		ID:           providerType,
		Name:         providerType,
		Capabilities: []ai.Capability{ai.CapabilityVideoGenerate},
		New: func(json.RawMessage) (ai.Provider, error) {
			return provider, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	item := model.VideoGenerationTask{
		ID:                 id,
		OwnerUID:           ownerUID,
		ClientRequestID:    clientRequestID,
		Status:             "running",
		ProviderType:       providerType,
		ProviderTaskID:     "upstream-" + id,
		InputMediaIDsJSON:  "[]",
		ResultMediaIDsJSON: "[]",
		ResultURLsJSON:     "[]",
		OperationLogID:     id + "-operation",
		NextPollAt:         current,
		Deadline:           current.Add(time.Hour),
	}
	operation := model.OperationLog{
		ID:        item.OperationLogID,
		ActorUID:  ownerUID,
		Status:    model.OperationStatusSubmitted,
		CreatedAt: current,
	}
	if _, err := repository.CreateVideoGenerationTask(item, operation, nil, nil); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		database, _ := repository.DB()
		database.Delete(&model.VideoGenerationTask{}, "id = ?", item.ID)
		database.Delete(&model.OperationLog{}, "id = ?", item.OperationLogID)
	})

	for attempt := 1; attempt <= 5; attempt++ {
		claimed, found, err := repository.ClaimNextVideoGenerationTask(current)
		if err != nil || !found || claimed.ID != item.ID {
			t.Fatalf("claim attempt %d = %#v, %v, %v", attempt, claimed, found, err)
		}
		if err := processVideoTaskStep(context.Background(), claimed, current); err != nil {
			t.Fatalf("process attempt %d: %v", attempt, err)
		}
		item = readWorkerVideo(t, item)
		if attempt < 5 {
			current = item.NextPollAt.Add(time.Millisecond)
		}
	}
	if item.Status != "paused" || item.Attempts != 5 || provider.createCalls != 0 || provider.getCalls != 5 {
		t.Fatalf("paused task = %#v, create=%d get=%d", item, provider.createCalls, provider.getCalls)
	}
	return item, provider
}

func (p workerVideoProvider) CreateVideo(context.Context, ai.VideoRequest) (ai.VideoTask, error) {
	*p.calls++
	return p.task, p.err
}
func (p workerVideoProvider) GetVideo(context.Context, string) (ai.VideoTask, error) {
	*p.calls++
	return p.task, p.err
}
func seedWorkerVideo(t *testing.T, status string, p workerVideoProvider) (model.VideoGenerationTask, time.Time) {
	t.Helper()
	current := time.Now().UTC().Truncate(time.Microsecond)
	id := newID("video-test")
	typ := id + "-provider"
	if err := ai.Register(ai.ProviderType{ID: typ, Name: typ, Capabilities: []ai.Capability{ai.CapabilityVideoGenerate}, New: func(json.RawMessage) (ai.Provider, error) { return p, nil }}); err != nil {
		t.Fatal(err)
	}
	leaseUntil := current.Add(2 * time.Minute)
	item := model.VideoGenerationTask{ID: id, OwnerUID: "video-test-owner", ClientRequestID: id, Status: status, ProviderType: typ, ProviderTaskID: "upstream", InputMediaIDsJSON: "[]", ResultMediaIDsJSON: "[]", ResultURLsJSON: "[]", OperationLogID: id + "-op", NextPollAt: current, Deadline: current.Add(time.Hour), ClaimID: "claim", LeaseUntil: &leaseUntil}
	db, _ := repository.DB()
	if err := db.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.OperationLog{ID: item.OperationLogID, Status: model.OperationStatusSubmitted, CreatedAt: current}).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Delete(&model.VideoGenerationTask{}, "id = ?", id)
		db.Delete(&model.OperationLog{}, "id = ?", item.OperationLogID)
	})
	return item, current
}
func readWorkerVideo(t *testing.T, item model.VideoGenerationTask) model.VideoGenerationTask {
	t.Helper()
	got, found, err := repository.GetVideoGenerationTask(item.ID, item.OwnerUID)
	if err != nil || !found {
		t.Fatal(err)
	}
	return got
}
func TestVideoWorkerPollSchedulesTwelveSecondsWithoutSleep(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "running", workerVideoProvider{task: ai.VideoTask{Status: "processing", Progress: 27}, calls: &calls})
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	got := readWorkerVideo(t, item)
	if calls != 1 || got.Progress != 27 || !got.NextPollAt.Equal(current.Add(12*time.Second)) || got.LeaseUntil != nil {
		t.Fatalf("%+v calls=%d", got, calls)
	}
}
func TestVideoWorkerAmbiguousSubmissionDoesNotRetry(t *testing.T) {
	configureVideoReferenceStorage(t, "https://oss.example.invalid")
	for _, tc := range []struct{ name, id, status string }{
		{"receipt wins over contradictory error", "accepted", model.VideoTaskRunning},
		{"uncertain wins over retry flag", "", model.VideoTaskUncertain},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			item, current := seedWorkerVideo(t, model.VideoTaskQueued, workerVideoProvider{
				calls: &calls, task: ai.VideoTask{ID: tc.id}, err: &ai.VideoSubmissionError{Uncertain: true, RetryableBeforeSend: true},
			})
			item.ProviderTaskID = ""
			item.RequestJSON = `{"prompt":"sample","seconds":5}`
			db, err := repository.DB()
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&item).Updates(map[string]any{"provider_task_id": "", "request_json": item.RequestJSON}).Error; err != nil {
				t.Fatal(err)
			}
			if err := processVideoTaskStep(context.Background(), item, current); err != nil {
				t.Fatal(err)
			}
			got := readWorkerVideo(t, item)
			if calls != 1 || got.Status != tc.status || got.ProviderTaskID != tc.id {
				t.Fatalf("after submission status=%s calls=%d", got.Status, calls)
			}
		})
	}
}

func TestVideoWorkerRecoversExistingIDWithoutSubmittingAgain(t *testing.T) {
	for _, status := range []string{model.VideoTaskQueued, model.VideoTaskSubmitting} {
		t.Run(status, func(t *testing.T) {
			calls := 0
			item, current := seedWorkerVideo(t, status, workerVideoProvider{calls: &calls})
			if err := processVideoTaskStep(context.Background(), item, current); err != nil {
				t.Fatal(err)
			}
			got := readWorkerVideo(t, item)
			if calls != 0 || got.Status != model.VideoTaskRunning || got.ProviderTaskID != item.ProviderTaskID || got.ClaimID != "" {
				t.Fatalf("recovery status=%s calls=%d id retained=%v", got.Status, calls, got.ProviderTaskID == item.ProviderTaskID)
			}
		})
	}
}

func TestVideoWorkerCrashDuringSubmissionNeverResubmits(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "submitting", workerVideoProvider{calls: &calls})
	item.ProviderTaskID = ""
	db, _ := repository.DB()
	db.Model(&item).Update("provider_task_id", "")
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	got := readWorkerVideo(t, item)
	if calls != 0 || got.Status != "uncertain" {
		t.Fatal(got.Status, calls)
	}
}
func TestVideoWorkerDownloadFailurePausesAndResumesOriginalTask(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "saving", workerVideoProvider{calls: &calls})
	item.Attempts = 4
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	got := readWorkerVideo(t, item)
	if got.Status != "paused" || got.ProviderTaskID != "upstream" || calls != 0 {
		t.Fatal(got.Status, calls)
	}
	if err := repository.ResumeVideoGenerationTask(item.ID, item.OwnerUID, current, time.Hour, 4, ""); err != nil {
		t.Fatal(err)
	}
	got = readWorkerVideo(t, item)
	if got.ProviderTaskID != "upstream" || got.Attempts != 0 {
		t.Fatal("resume lost upstream identity")
	}
}

func TestResumeVideoTaskPreservesIdentityAndContinuesPollingWithoutProviderCreate(t *testing.T) {
	previousConfig := config.Cfg
	config.Cfg.AIVideoTaskTimeout = "30m"
	t.Cleanup(func() { config.Cfg = previousConfig })

	item, provider := pauseVideoAfterFivePollFailures(t, newID("resume-original-video"), "resume-original-owner", newID("resume-original-request"))
	beforeDeadline := item.Deadline
	beforeProviderTaskID := item.ProviderTaskID
	beforeOperationLogID := item.OperationLogID
	ctx := WithPortalUser(context.Background(), PortalUser{UID: item.OwnerUID})
	view, err := ResumeVideoGenerationTask(ctx, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	resumed := readWorkerVideo(t, item)
	if view.ID != item.ID || resumed.ID != item.ID || resumed.ProviderTaskID != beforeProviderTaskID || resumed.OperationLogID != beforeOperationLogID || resumed.Attempts != 0 || resumed.Status != "running" || resumed.Deadline.Equal(beforeDeadline) || !resumed.Deadline.After(time.Now().UTC()) {
		t.Fatalf("resumed task = %#v view=%#v", resumed, view)
	}
	if provider.createCalls != 0 {
		t.Fatalf("resume called provider CreateVideo %d times", provider.createCalls)
	}
	if _, err := ResumeVideoGenerationTask(ctx, item.ID); err == nil {
		t.Fatal("second resume unexpectedly reset the running task")
	}
	afterDuplicate := readWorkerVideo(t, item)
	if afterDuplicate.ID != item.ID || afterDuplicate.ProviderTaskID != beforeProviderTaskID || afterDuplicate.OperationLogID != beforeOperationLogID || afterDuplicate.Attempts != 0 || !afterDuplicate.Deadline.Equal(resumed.Deadline) || provider.createCalls != 0 {
		t.Fatalf("duplicate resume changed task identity or budget: %#v", afterDuplicate)
	}

	claimed, found, err := repository.ClaimNextVideoGenerationTask(time.Now().UTC().Add(time.Second))
	if err != nil || !found || claimed.ID != item.ID {
		t.Fatalf("claim resumed task = %#v, %v, %v", claimed, found, err)
	}
	if err := processVideoTaskStep(context.Background(), claimed, time.Now().UTC().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if provider.createCalls != 0 || provider.getCalls != 6 {
		t.Fatalf("resumed polling create=%d get=%d", provider.createCalls, provider.getCalls)
	}
}
func TestVideoWorkerCompletionPersistsSavingBeforeDownload(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "running", workerVideoProvider{task: ai.VideoTask{Status: "completed", ResultURLs: []string{"https://example.com/video.mp4"}, Cost: "0.50", Currency: "USD"}, calls: &calls})
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	got := readWorkerVideo(t, item)
	if got.Status != "saving" || got.UpstreamCost != "0.50" || got.UpstreamCurrency != "USD" {
		t.Fatalf("%+v", got)
	}
}
func TestVideoWorkerTimeoutPreservesTaskID(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "running", workerVideoProvider{calls: &calls})
	item.Deadline = current
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	got := readWorkerVideo(t, item)
	if got.Status != "paused" || calls != 0 || got.ProviderTaskID != "upstream" {
		t.Fatal(got.Status, calls)
	}
}

func TestVideoOutputReservationSurvivesInterruptedSave(t *testing.T) {
	calls := 0
	item, current := seedWorkerVideo(t, "saving", workerVideoProvider{calls: &calls})
	item.ResultURLsJSON = `["http://invalid.example/video.mp4"]`
	item.RequestJSON = `{"seconds":5,"size":"16:9","resolution":"720p"}`
	db, _ := repository.DB()
	if err := db.Model(&item).Updates(map[string]any{"result_urls_json": item.ResultURLsJSON, "request_json": item.RequestJSON}).Error; err != nil {
		t.Fatal(err)
	}
	if err := processVideoTaskStep(context.Background(), item, current); err != nil {
		t.Fatal(err)
	}
	first := readWorkerVideo(t, item)
	if first.PendingOutputsJSON == "" {
		t.Fatal("object write had no durable reservation")
	}
	reclaimed, found, err := repository.ClaimNextVideoGenerationTask(current.Add(12 * time.Second))
	if err != nil || !found || reclaimed.ID != first.ID {
		t.Fatalf("reclaim interrupted save = %#v, %v, %v", reclaimed, found, err)
	}
	if err := processVideoTaskStep(context.Background(), reclaimed, current.Add(12*time.Second)); err != nil {
		t.Fatal(err)
	}
	second := readWorkerVideo(t, item)
	if first.PendingOutputsJSON != second.PendingOutputsJSON {
		t.Fatal("retry allocated new untracked output")
	}
}
