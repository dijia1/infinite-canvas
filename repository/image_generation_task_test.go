package repository

import (
	"bytes"
	"errors"
	"log"
	"strings"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func useImageTaskTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	useRepositoryTestDB(t, newRepositoryTestConfig(t, "image_generation_task"))
	database, err := DB()
	if err != nil {
		t.Fatal(err)
	}
	return database
}

func TestListSucceededImageGenerationTasksFinishedBetweenReturnsOnlyCompletedTasks(t *testing.T) {
	database := useImageTaskTestDB(t)
	items := []model.ImageGenerationTask{
		{ID: "before", OwnerUID: "user", ClientRequestID: "before", Status: model.ImageTaskSucceeded, FinishedAt: "2026-09-02T15:59:59Z"},
		{ID: "included", OwnerUID: "included-user", Prompt: strings.Repeat("large", 1000), ProviderConfig: "sensitive-config", ReferencesJSON: `["large-reference"]`, ProviderID: "provider", ProviderName: "model", Resolution: "2K", ResultMediaIDsJSON: `["media"]`, ClientRequestID: "included", Status: model.ImageTaskSucceeded, FinishedAt: "2026-09-02T16:00:00Z", Amount: decimal.RequireFromString("0.1234"), AmountRecorded: true},
		{ID: "failed", OwnerUID: "user", ClientRequestID: "failed", Status: model.ImageTaskFailed, FinishedAt: "2026-09-02T20:00:00Z"},
		{ID: "after", OwnerUID: "user", ClientRequestID: "after", Status: model.ImageTaskSucceeded, FinishedAt: "2026-09-03T16:00:00Z"},
	}
	for _, item := range items {
		if err := database.Create(&item).Error; err != nil {
			t.Fatal(err)
		}
	}

	result, err := ListSucceededImageGenerationTasksFinishedBetween(time.Date(2026, 9, 2, 16, 0, 0, 0, time.UTC), time.Date(2026, 9, 3, 16, 0, 0, 0, time.UTC))
	if err != nil || len(result) != 1 || result[0].OwnerUID != "included-user" || !result[0].Amount.Equal(decimal.RequireFromString("0.1234")) || !result[0].AmountRecorded {
		t.Fatalf("ListSucceededImageGenerationTasksFinishedBetween() = %#v, %v", result, err)
	}
	if result[0].Prompt != "" || result[0].ProviderConfig != "" || result[0].ReferencesJSON != "" {
		t.Fatal("statistics loaded unrelated payload fields")
	}
	if result[0].ProviderID != "provider" || result[0].ProviderName != "model" || result[0].Resolution != "2K" || result[0].ResultMediaIDsJSON != `["media"]` {
		t.Fatalf("missing statistics fields: %#v", result[0])
	}

}

func TestImageTaskTimeRangesCompareInstantsAcrossTimestampFormats(t *testing.T) {
	db := useImageTaskTestDB(t)
	start := time.Date(2026, 9, 2, 16, 0, 0, 0, time.UTC)
	end := start.Add(24 * time.Hour)
	fixtures := []struct {
		finished string
		inRange  bool
		expired  bool
	}{
		{"", false, false},
		{"2026-09-02T15:59:59.999999Z", false, true},
		{"2026-09-02T16:00:00Z", true, false},
		{"2026-09-02T16:00:00.000001Z", true, false},
		{"2026-09-03T00:00:00.000001+08:00", true, false},
		{"2026-09-03T15:59:59.999999Z", true, false},
		{"2026-09-03T16:00:00Z", false, false},
		{"2026-09-03T16:00:00.000001Z", false, false},
		{"2026-09-04T00:00:00+08:00", false, false},
	}
	for _, fixture := range fixtures {
		t.Run(fixture.finished, func(t *testing.T) {
			if err := db.Where("1 = 1").Delete(&model.ImageGenerationTask{}).Error; err != nil {
				t.Fatal(err)
			}
			item := model.ImageGenerationTask{ID: "boundary", OwnerUID: "owner", ClientRequestID: "boundary", Status: model.ImageTaskSucceeded, FinishedAt: fixture.finished}
			if err := db.Create(&item).Error; err != nil {
				t.Fatal(err)
			}
			items, err := ListSucceededImageGenerationTasksFinishedBetween(start, end)
			if err != nil || (len(items) == 1) != fixture.inRange {
				t.Fatalf("range count=%d want=%v err=%v", len(items), fixture.inRange, err)
			}
			items, err = ListExpiredTerminalImageGenerationTasks(start)
			if err != nil || (len(items) == 1) != fixture.expired {
				t.Fatalf("expired count=%d want=%v err=%v", len(items), fixture.expired, err)
			}
		})
	}
}

func TestListTerminalImageGenerationTasksWithInputsIncludesLegacyAndExcludesActive(t *testing.T) {
	db := useImageTaskTestDB(t)
	fixtures := []struct {
		id         string
		status     model.ImageGenerationTaskStatus
		references string
		inputRows  int
		want       bool
	}{
		{"prepared", model.ImageTaskSucceeded, "[]", 2, true},
		{"legacy", model.ImageTaskFailed, `[{"objectKey":"legacy-task-input.png"}]`, 0, true},
		{"paused", model.ImageTaskPaused, `[{"objectKey":"paused-input.png"}]`, 1, false},
		{"uncertain", model.ImageTaskUncertain, `[{"objectKey":"uncertain-input.png"}]`, 1, false},
		{"running", model.ImageTaskRunning, `[{"objectKey":"running-input.png"}]`, 1, false},
		{"empty", model.ImageTaskFailed, "", 0, false},
		{"empty-list", model.ImageTaskSucceeded, "[]", 0, false},
		{"null-list", model.ImageTaskSucceeded, "null", 0, false},
	}
	for _, fixture := range fixtures {
		item := model.ImageGenerationTask{ID: fixture.id, OwnerUID: "owner", ClientRequestID: fixture.id, Status: fixture.status, ReferencesJSON: fixture.references, ProviderConfig: "provider-secret", Prompt: "unused-prompt"}
		if err := db.Create(&item).Error; err != nil {
			t.Fatal(err)
		}
		for position := 0; position < fixture.inputRows; position++ {
			if err := db.Create(&model.ImageGenerationTaskInput{ID: fixture.id + time.Duration(position).String(), TaskID: item.ID, Position: position}).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	items, err := ListTerminalImageGenerationTasksWithInputs()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]bool{}
	for _, item := range items {
		if byID[item.ID] || item.ProviderConfig != "" || item.Prompt != "" {
			t.Fatalf("cleanup scan duplicated a task or loaded unrelated data: %+v", item)
		}
		byID[item.ID] = true
	}
	for _, fixture := range fixtures {
		if byID[fixture.id] != fixture.want {
			t.Fatalf("task %s selected=%v, want=%v", fixture.id, byID[fixture.id], fixture.want)
		}
	}
}

func TestCreateImageGenerationTaskWithOperationLogIsIdempotentPerOwnerAndClientRequest(t *testing.T) {
	database := useImageTaskTestDB(t)
	item := model.ImageGenerationTask{ID: "task-1", OwnerUID: "user-1", ClientRequestID: "client-1", RequestHash: strings.Repeat("a", 64), Status: model.ImageTaskQueued, OperationLogID: "operation-1", CreatedAt: "2026-08-24T10:00:00Z", UpdatedAt: "2026-08-24T10:00:00Z"}
	operation := model.OperationLog{ID: item.OperationLogID, ActorUID: item.OwnerUID, TargetID: item.ID, Status: model.OperationStatusSubmitted, CreatedAt: time.Now().UTC()}
	created, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(item, operation, nil, nil)
	if err != nil || !inserted || created.ID != item.ID || created.OperationLogID != operation.ID {
		t.Fatalf("first task = %#v, inserted=%t, err=%v", created, inserted, err)
	}
	duplicate := item
	duplicate.ID, duplicate.OperationLogID = "task-2", "operation-2"
	repeated, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(duplicate, model.OperationLog{ID: duplicate.OperationLogID, ActorUID: duplicate.OwnerUID, TargetID: duplicate.ID, Status: model.OperationStatusSubmitted}, nil, nil)
	if err != nil || inserted || repeated.ID != item.ID || repeated.OperationLogID != item.OperationLogID {
		t.Fatalf("repeated task = %#v, inserted=%t, err=%v", repeated, inserted, err)
	}
	var operations []model.OperationLog
	if err := database.Find(&operations).Error; err != nil || len(operations) != 1 || operations[0].ID != operation.ID || operations[0].Status != model.OperationStatusSubmitted {
		t.Fatalf("duplicate request changed audit records: %#v, err=%v", operations, err)
	}
	other := item
	other.ID, other.OwnerUID, other.OperationLogID = "task-3", "user-2", "operation-3"
	if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(other, model.OperationLog{ID: other.OperationLogID, ActorUID: other.OwnerUID, TargetID: other.ID, Status: model.OperationStatusSubmitted}, nil, nil); err != nil || !inserted {
		t.Fatalf("different owner task creation = inserted %t, err=%v", inserted, err)
	}
	if err := database.Order("id").Find(&operations).Error; err != nil || len(operations) != 2 || operations[1].ActorUID != other.OwnerUID || operations[1].TargetID != other.ID {
		t.Fatalf("owner-scoped audit records = %#v, err=%v", operations, err)
	}
}

func TestIdempotentImageTaskReplayDoesNotReplaceSnapshotInputs(t *testing.T) {
	database := useImageTaskTestDB(t)
	media := model.Media{ID: "snapshot-media", OwnerUID: "owner", ObjectKey: "private/source.png", CleanupStatus: model.MediaCleanupActive}
	if err := database.Create(&media).Error; err != nil {
		t.Fatal(err)
	}
	item := model.ImageGenerationTask{ID: "snapshot-task", OwnerUID: "owner", ClientRequestID: "snapshot-request", RequestHash: strings.Repeat("a", 64), Status: model.ImageTaskPreparing, OperationLogID: "snapshot-operation"}
	input := model.ImageGenerationTaskInput{ID: "snapshot-input", TaskID: item.ID, Position: 0, Purpose: "image", SourceMediaID: media.ID, SourceObjectKey: media.ObjectKey, PreparationStatus: "pending"}
	created, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(item, model.OperationLog{ID: item.OperationLogID}, []model.ImageGenerationTaskInput{input}, nil)
	if err != nil || !inserted || created.ID != item.ID {
		t.Fatalf("create task = %#v, inserted=%t, err=%v", created, inserted, err)
	}
	duplicate := item
	duplicate.ID, duplicate.OperationLogID = "replacement-task", "replacement-operation"
	replacement := input
	replacement.ID, replacement.TaskID = "replacement-input", duplicate.ID
	replayed, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(duplicate, model.OperationLog{ID: duplicate.OperationLogID}, []model.ImageGenerationTaskInput{replacement}, nil)
	if err != nil || inserted || replayed.ID != item.ID {
		t.Fatalf("replay task = %#v, inserted=%t, err=%v", replayed, inserted, err)
	}
	var inputs []model.ImageGenerationTaskInput
	if err := database.Find(&inputs).Error; err != nil || len(inputs) != 1 || inputs[0].ID != input.ID || inputs[0].TaskID != item.ID {
		t.Fatalf("idempotent replay changed snapshot inputs: %#v, err=%v", inputs, err)
	}
}

func TestPreparedImageTaskCannotQueueUntilEveryInputIsReady(t *testing.T) {
	database := useImageTaskTestDB(t)
	task := model.ImageGenerationTask{ID: "task-preparing-all-inputs", OwnerUID: "owner", ClientRequestID: "request-preparing-all-inputs", Status: model.ImageTaskPreparing, CreatedAt: "2026-09-16T00:00:00Z", UpdatedAt: "2026-09-16T00:00:00Z"}
	if err := database.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	inputs := []model.ImageGenerationTaskInput{
		{ID: "input-ready", TaskID: task.ID, Position: 0, PreparationStatus: "ready"},
		{ID: "input-copying", TaskID: task.ID, Position: 1, PreparationStatus: "copying"},
	}
	if err := database.Create(&inputs).Error; err != nil {
		t.Fatal(err)
	}

	if err := QueuePreparedImageGenerationTask(task.ID, `[]`, "2026-09-16T00:00:01Z"); err == nil {
		t.Fatal("task queued while one input was still copying")
	}
	stored, found, err := GetImageGenerationTask(task.ID)
	if err != nil || !found || stored.Status != model.ImageTaskPreparing {
		t.Fatalf("task after rejected queue = %#v, found=%t, err=%v", stored, found, err)
	}
}

func TestCreateImageGenerationTaskRejectsDifferentOrMissingHashForHashedTask(t *testing.T) {
	useImageTaskTestDB(t)
	item := model.ImageGenerationTask{ID: "hashed-image", OwnerUID: "owner", ClientRequestID: "client", RequestHash: strings.Repeat("a", 64), Status: model.ImageTaskQueued, OperationLogID: "hashed-image-operation"}
	if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(item, model.OperationLog{ID: item.OperationLogID}, nil, nil); err != nil || !inserted {
		t.Fatalf("create hashed image = inserted %t, err=%v", inserted, err)
	}
	for _, hash := range []string{strings.Repeat("b", 64), ""} {
		duplicate := item
		duplicate.ID, duplicate.OperationLogID, duplicate.RequestHash = "duplicate-"+hash, "duplicate-operation-"+hash, hash
		if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(duplicate, model.OperationLog{ID: duplicate.OperationLogID}, nil, nil); !errors.Is(err, ErrGenerationRequestConflict) || inserted {
			t.Fatalf("duplicate hash %q = inserted %t, err=%v", hash, inserted, err)
		}
	}
}

func TestCreateImageGenerationTaskKeepsLegacyHashlessReplayBehavior(t *testing.T) {
	useImageTaskTestDB(t)
	legacy := model.ImageGenerationTask{ID: "legacy-image", OwnerUID: "owner", ClientRequestID: "legacy-client", Status: model.ImageTaskQueued, OperationLogID: "legacy-operation"}
	if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(legacy, model.OperationLog{ID: legacy.OperationLogID}, nil, nil); err != nil || !inserted {
		t.Fatalf("create legacy image = inserted %t, err=%v", inserted, err)
	}
	duplicate := legacy
	duplicate.ID, duplicate.OperationLogID, duplicate.RequestHash = "duplicate-image", "duplicate-operation", strings.Repeat("b", 64)
	got, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(duplicate, model.OperationLog{ID: duplicate.OperationLogID}, nil, nil)
	if err != nil || inserted || got.ID != legacy.ID {
		t.Fatalf("legacy replay = %#v, inserted=%t, err=%v", got, inserted, err)
	}
}

func TestConcurrentImageGenerationHashConflictWaitsForUniqueKeyWinner(t *testing.T) {
	database := useImageTaskTestDB(t)
	winner := model.ImageGenerationTask{ID: "image-winner", OwnerUID: "image-race-owner", ClientRequestID: "image-race-client", RequestHash: strings.Repeat("a", 64), Status: model.ImageTaskQueued, OperationLogID: "image-winner-operation", CreatedAt: "2026-09-14T08:00:00Z", UpdatedAt: "2026-09-14T08:00:00Z"}
	holder := database.Begin()
	if holder.Error != nil {
		t.Fatal(holder.Error)
	}
	t.Cleanup(func() { _ = holder.Rollback().Error })
	if err := holder.Create(&winner).Error; err != nil {
		t.Fatal(err)
	}
	if err := holder.Create(&model.OperationLog{ID: winner.OperationLogID, ActorUID: winner.OwnerUID, TargetID: winner.ID}).Error; err != nil {
		t.Fatal(err)
	}
	var holderXID string
	if err := holder.Raw("SELECT txid_current()::text").Scan(&holderXID).Error; err != nil {
		t.Fatal(err)
	}

	type createResult struct {
		inserted bool
		err      error
	}
	result := make(chan createResult, 1)
	loser := winner
	loser.ID, loser.OperationLogID, loser.RequestHash = "image-loser", "image-loser-operation", strings.Repeat("b", 64)
	go func() {
		_, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(loser, model.OperationLog{ID: loser.OperationLogID, ActorUID: loser.OwnerUID, TargetID: loser.ID}, nil, nil)
		result <- createResult{inserted: inserted, err: err}
	}()
	waitForTransactionIDLock(t, database, holderXID)
	select {
	case completed := <-result:
		t.Fatalf("loser returned before winner committed: %+v", completed)
	default:
	}
	if err := holder.Commit().Error; err != nil {
		t.Fatal(err)
	}
	completed := <-result
	if completed.inserted || !errors.Is(completed.err, ErrGenerationRequestConflict) {
		t.Fatalf("loser = inserted %t, err=%v", completed.inserted, completed.err)
	}
	var tasks, operations int64
	if err := database.Model(&model.ImageGenerationTask{}).Where("owner_uid = ? AND client_request_id = ?", winner.OwnerUID, winner.ClientRequestID).Count(&tasks).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Model(&model.OperationLog{}).Where("id IN ?", []string{winner.OperationLogID, loser.OperationLogID}).Count(&operations).Error; err != nil {
		t.Fatal(err)
	}
	if tasks != 1 || operations != 1 {
		t.Fatalf("race persisted tasks=%d operations=%d", tasks, operations)
	}
	current := time.Now().UTC()
	if _, found, err := ClaimNextImageGenerationTask(current, time.Minute); err != nil || !found {
		t.Fatalf("first claim = found %t, err=%v", found, err)
	}
	if _, found, err := ClaimNextImageGenerationTask(current, time.Minute); err != nil || found {
		t.Fatalf("second claim = found %t, err=%v", found, err)
	}
}

func waitForTransactionIDLock(t *testing.T, database *gorm.DB, transactionID string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		var waiting int64
		if err := database.Raw("SELECT count(*) FROM pg_locks WHERE locktype = 'transactionid' AND NOT granted AND transactionid::text = ?", transactionID).Scan(&waiting).Error; err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("contending insert never waited on the winner transaction")
}

func TestCreateImageGenerationTaskWithOperationLogRollsBackWhenAuditInsertFails(t *testing.T) {
	database := useImageTaskTestDB(t)
	operation := model.OperationLog{ID: "occupied-operation", ActorUID: "existing-owner", Status: model.OperationStatusSubmitted}
	if err := database.Create(&operation).Error; err != nil {
		t.Fatal(err)
	}
	task := model.ImageGenerationTask{ID: "rollback-task", OwnerUID: "owner", ClientRequestID: "rollback-request", Status: model.ImageTaskQueued, OperationLogID: operation.ID}
	if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(task, operation, nil, nil); err == nil || inserted {
		t.Fatalf("failed audit insert created task: inserted=%t, err=%v", inserted, err)
	}
	if _, found, err := GetImageGenerationTask(task.ID); err != nil || found {
		t.Fatalf("task leaked after audit rollback: found=%t, err=%v", found, err)
	}
	var operations []model.OperationLog
	if err := database.Find(&operations).Error; err != nil || len(operations) != 1 || operations[0].ActorUID != "existing-owner" {
		t.Fatalf("original audit changed after rollback: %#v, err=%v", operations, err)
	}
}

func TestImageGenerationTaskLookupAndClaimAreOwnerScoped(t *testing.T) {
	database := useImageTaskTestDB(t)
	item := model.ImageGenerationTask{ID: "task-1", OwnerUID: "user-1", ClientRequestID: "client-1", Status: model.ImageTaskQueued, CreatedAt: "2026-08-24T10:00:00Z", UpdatedAt: "2026-08-24T10:00:00Z"}
	if err := database.Create(&item).Error; err != nil {
		t.Fatalf("create task fixture error = %v", err)
	}
	if _, found, err := GetImageGenerationTaskForOwner("task-1", "user-2"); err != nil || found {
		t.Fatalf("cross-owner lookup = found %v, err %v", found, err)
	}
	current := time.Now().UTC()
	claimed, found, err := ClaimNextImageGenerationTask(current, 45*time.Second)
	if err != nil || !found || claimed.ID != "task-1" || claimed.Status != model.ImageTaskQueued || claimed.ClaimID == "" || claimed.LeaseUntil == nil || !claimed.LeaseUntil.Equal(current.Add(45*time.Second)) {
		t.Fatalf("ClaimNextImageGenerationTask() = %#v, %v, %v", claimed, found, err)
	}
	if _, found, err := ClaimNextImageGenerationTask(current.Add(time.Second), 45*time.Second); err != nil || found {
		t.Fatalf("second claim = found %v, err %v", found, err)
	}
}

func TestClaimNextImageGenerationTaskDoesNotLogAnEmptyQueueAsAnError(t *testing.T) {
	database := useImageTaskTestDB(t)
	var logs bytes.Buffer
	db = database.Session(&gorm.Session{Logger: logger.New(log.New(&logs, "", 0), logger.Config{LogLevel: logger.Warn})})

	_, found, err := ClaimNextImageGenerationTask(time.Date(2026, 9, 2, 12, 0, 1, 0, time.UTC), 45*time.Second)
	if err != nil || found {
		t.Fatalf("empty claim = found %v, err %v", found, err)
	}
	if strings.Contains(logs.String(), "record not found") {
		t.Fatalf("idle claim logged an error: %s", logs.String())
	}
}

func TestClaimNextImageGenerationTaskOrdersEqualCreatedAtByID(t *testing.T) {
	database := useImageTaskTestDB(t)
	createdAt := "2026-09-02T12:00:00Z"
	for _, item := range []model.ImageGenerationTask{
		{ID: "task-z", OwnerUID: "user-1", ClientRequestID: "client-z", Status: model.ImageTaskQueued, CreatedAt: createdAt, UpdatedAt: createdAt},
		{ID: "task-a", OwnerUID: "user-1", ClientRequestID: "client-a", Status: model.ImageTaskQueued, CreatedAt: createdAt, UpdatedAt: createdAt},
	} {
		if err := database.Create(&item).Error; err != nil {
			t.Fatalf("create task fixture %q error = %v", item.ID, err)
		}
	}

	claimed, found, err := ClaimNextImageGenerationTask(time.Now().UTC(), 45*time.Second)
	if err != nil || !found || claimed.ID != "task-a" {
		t.Fatalf("ClaimNextImageGenerationTask() = %#v, %v, %v", claimed, found, err)
	}
}

func TestImageGenerationTaskClaimFencesAnExpiredWorker(t *testing.T) {
	database := useImageTaskTestDB(t)
	current := time.Now().UTC()
	item := model.ImageGenerationTask{
		ID:              "task-stale",
		OwnerUID:        "user-1",
		ClientRequestID: "client-stale",
		Status:          model.ImageTaskSubmitting,
		CreatedAt:       "2026-09-02T11:00:00Z",
		UpdatedAt:       "2026-09-02T11:00:00Z",
	}
	if err := database.Create(&item).Error; err != nil {
		t.Fatalf("create task fixture error = %v", err)
	}
	first, found, err := ClaimNextImageGenerationTask(current, 45*time.Second)
	if err != nil || !found {
		t.Fatalf("first claim = %#v, %v, %v", first, found, err)
	}
	second, found, err := ClaimNextImageGenerationTask(current.Add(time.Minute), 45*time.Second)
	if err != nil || !found || second.ClaimID == first.ClaimID {
		t.Fatalf("replacement claim = %#v, %v, %v", second, found, err)
	}
	if err := UpdateClaimedImageGenerationTask(first, map[string]any{"status": model.ImageTaskFailed}); !errors.Is(err, ErrImageLeaseLost) {
		t.Fatalf("expired worker write = %v, want ErrImageLeaseLost", err)
	}
	if err := UpdateClaimedImageGenerationTask(second, map[string]any{"status": model.ImageTaskRunning}); err != nil {
		t.Fatalf("current worker write = %v", err)
	}
}

func TestImageGenerationTaskRejectsWritesAfterItsLeaseExpiresWithoutReplacement(t *testing.T) {
	database := useImageTaskTestDB(t)
	item := model.ImageGenerationTask{
		ID: "task-expired", OwnerUID: "user-1", ClientRequestID: "client-expired", Status: model.ImageTaskRunning,
		CreatedAt: "2026-09-02T11:00:00Z", UpdatedAt: "2026-09-02T11:00:00Z",
	}
	if err := database.Create(&item).Error; err != nil {
		t.Fatalf("create task fixture error = %v", err)
	}
	claimed, found, err := ClaimNextImageGenerationTask(time.Now().UTC().Add(-time.Minute), 10*time.Second)
	if err != nil || !found {
		t.Fatalf("expired claim fixture = %#v, %t, %v", claimed, found, err)
	}
	if err := UpdateClaimedImageGenerationTask(claimed, map[string]any{"status": model.ImageTaskSucceeded}); !errors.Is(err, ErrImageLeaseLost) {
		t.Fatalf("write after lease expiry = %v, want ErrImageLeaseLost", err)
	}
	if renewed, err := RenewImageGenerationTaskLease(claimed, time.Now().UTC(), 45*time.Second); err != nil || renewed {
		t.Fatalf("renew after lease expiry = %t, %v", renewed, err)
	}
}

func TestRenewImageGenerationTaskLeasePreventsASecondWorkerFromReclaimingAnActiveTask(t *testing.T) {
	database := useImageTaskTestDB(t)
	item := model.ImageGenerationTask{
		ID:              "task-active",
		OwnerUID:        "user-1",
		ClientRequestID: "client-active",
		Status:          model.ImageTaskSubmitting,
		CreatedAt:       "2026-08-27T10:00:00Z",
		UpdatedAt:       "2026-08-27T10:00:00Z",
	}
	if err := database.Create(&item).Error; err != nil {
		t.Fatalf("create task fixture error = %v", err)
	}

	current := time.Now().UTC()
	claimed, found, err := ClaimNextImageGenerationTask(current, 45*time.Second)
	if err != nil || !found {
		t.Fatalf("ClaimNextImageGenerationTask() = %#v, %v, %v", claimed, found, err)
	}
	renewedAt := current.Add(40 * time.Second)
	renewed, err := RenewImageGenerationTaskLease(claimed, renewedAt, 45*time.Second)
	if err != nil || !renewed {
		t.Fatalf("RenewImageGenerationTaskLease() = %v, %v", renewed, err)
	}

	if _, found, err := ClaimNextImageGenerationTask(renewedAt.Add(30*time.Second), 45*time.Second); err != nil || found {
		t.Fatalf("ClaimNextImageGenerationTask() reclaimed an active task: claimed=%v, err=%v", found, err)
	}
}

func TestCompleteImageGenerationTaskPublishesMediaWorkflowHoldAndAuditAtomically(t *testing.T) {
	database := useImageTaskTestDB(t)
	current := time.Now().UTC()
	leaseUntil := current.Add(time.Minute)
	task := model.ImageGenerationTask{
		ID: "image-complete", OwnerUID: "image-owner", ClientRequestID: "workflow-image-request",
		Status: model.ImageTaskRunning, ProviderTaskID: "upstream-image", OperationLogID: "image-complete-operation",
		ClaimID: "image-complete-claim", LeaseUntil: &leaseUntil, CreatedAt: current.Format(time.RFC3339), UpdatedAt: current.Format(time.RFC3339),
	}
	if _, inserted, err := CreateImageGenerationTaskWithInputsAndOperationLog(task, model.OperationLog{ID: task.OperationLogID, ActorUID: task.OwnerUID, Status: model.OperationStatusSubmitted, CreatedAt: current}, nil, nil); err != nil || !inserted {
		t.Fatalf("create task and audit: inserted=%t err=%v", inserted, err)
	}
	if err := database.Create(&model.WorkflowRun{ID: "image-complete-run", OwnerUID: task.OwnerUID, RequestID: "image-complete-run-request", Status: "running"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&model.WorkflowOutputAttempt{
		ID: "image-complete-attempt", RunID: "image-complete-run", NodeID: "node", SlotID: "slot", Attempt: 1,
		OwnerUID: task.OwnerUID, RequestID: task.ClientRequestID, Status: "running",
	}).Error; err != nil {
		t.Fatal(err)
	}
	result := model.Media{ID: "image-complete-result", OwnerUID: task.OwnerUID, Source: model.MediaSourceGenerated, ObjectKey: "image/complete.png", ContentType: "image/png", CreatedAt: current.Format(time.RFC3339)}
	if err := CompleteImageGenerationTask(task, []model.Media{result}); err != nil {
		t.Fatal(err)
	}
	stored, found, err := GetImageGenerationTask(task.ID)
	if err != nil || !found || stored.Status != model.ImageTaskSucceeded || stored.ResultMediaIDsJSON != `["image-complete-result"]` || stored.ClaimID != "" || stored.LeaseUntil != nil {
		t.Fatalf("completed task = %#v, found=%t, err=%v", stored, found, err)
	}
	if media, found, err := GetMedia(result.ID); err != nil || !found || media.OwnerUID != task.OwnerUID {
		t.Fatalf("result media = %#v, found=%t, err=%v", media, found, err)
	}
	var refs []model.WorkflowMediaRef
	if err := database.Where("media_id = ?", result.ID).Find(&refs).Error; err != nil || len(refs) != 1 || refs[0].ScopeID != "image-complete-run" || refs[0].Scope != "run" || refs[0].OwnerUID != task.OwnerUID {
		t.Fatalf("workflow result refs = %+v, err=%v", refs, err)
	}
	if _, err := PreparePrivateMediaDeletion(result.ID, task.OwnerUID, time.Now()); err == nil {
		t.Fatal("result deletable before scheduler receives it")
	}
	var operation model.OperationLog
	if err := database.First(&operation, "id = ?", task.OperationLogID).Error; err != nil || operation.Status != model.OperationStatusSuccess || len(operation.MediaIDs) != 1 || operation.MediaIDs[0] != result.ID {
		t.Fatalf("operation = %#v, err=%v", operation, err)
	}
}

func TestCompleteImageGenerationTaskRejectsExpiredLeaseBeforePublishingMedia(t *testing.T) {
	database := useImageTaskTestDB(t)
	past := time.Now().UTC().Add(-time.Minute)
	task := model.ImageGenerationTask{
		ID: "image-expired-complete", OwnerUID: "image-owner", ClientRequestID: "image-expired-request",
		Status: model.ImageTaskRunning, ClaimID: "expired-claim", LeaseUntil: &past, CreatedAt: nowStringForRepositoryTest(), UpdatedAt: nowStringForRepositoryTest(),
	}
	if err := database.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	result := model.Media{ID: "image-expired-result", OwnerUID: task.OwnerUID, ObjectKey: "image/expired.png", ContentType: "image/png"}
	if err := CompleteImageGenerationTask(task, []model.Media{result}); !errors.Is(err, ErrImageLeaseLost) {
		t.Fatalf("CompleteImageGenerationTask() error = %v, want ErrImageLeaseLost", err)
	}
	if _, found, err := GetMedia(result.ID); err != nil || found {
		t.Fatalf("expired worker published result: found=%t err=%v", found, err)
	}
	stored, found, err := GetImageGenerationTask(task.ID)
	if err != nil || !found || stored.Status != model.ImageTaskRunning || stored.ClaimID != task.ClaimID {
		t.Fatalf("expired task mutated = %#v, found=%t, err=%v", stored, found, err)
	}
}

func TestCompleteImageGenerationTaskRollsBackWhenAuditCannotBeCompleted(t *testing.T) {
	database := useImageTaskTestDB(t)
	future := time.Now().UTC().Add(time.Minute)
	task := model.ImageGenerationTask{
		ID: "image-audit-rollback", OwnerUID: "image-owner", ClientRequestID: "image-audit-request",
		Status: model.ImageTaskRunning, OperationLogID: "missing-image-operation", ClaimID: "image-audit-claim", LeaseUntil: &future,
		CreatedAt: nowStringForRepositoryTest(), UpdatedAt: nowStringForRepositoryTest(),
	}
	if err := database.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	result := model.Media{ID: "image-audit-result", OwnerUID: task.OwnerUID, ObjectKey: "image/audit.png", ContentType: "image/png"}
	if err := CompleteImageGenerationTask(task, []model.Media{result}); err == nil {
		t.Fatal("completion without its audit record succeeded")
	}
	if _, found, err := GetMedia(result.ID); err != nil || found {
		t.Fatalf("failed atomic completion published media: found=%t err=%v", found, err)
	}
	stored, found, err := GetImageGenerationTask(task.ID)
	if err != nil || !found || stored.Status != model.ImageTaskRunning || stored.ClaimID != task.ClaimID {
		t.Fatalf("failed atomic completion mutated task = %#v, found=%t, err=%v", stored, found, err)
	}
}

func nowStringForRepositoryTest() string { return time.Now().UTC().Format(time.RFC3339) }
