package repository

import (
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrWorkflowRunNotFound      = errors.New("workflow run not found")
	ErrWorkflowRunActive        = errors.New("workflow run is active")
	ErrWorkflowLeaseLost        = errors.New("workflow attempt lease lost")
	ErrWorkflowRunStale         = errors.New("workflow run evaluation is stale")
	ErrWorkflowRunCorrupt       = errors.New("workflow run record is corrupt")
	ErrWorkflowRevisionConflict = errors.New("workflow revision conflict")
)

const workflowSchedulerAdvisoryLock int64 = 0x776f726b666c6f77
const workflowAdmissionAdvisoryNamespace int64 = 0x6672616d6552756e

type WorkflowRunAdmissionConflict struct {
	Code    string
	RunID   string
	NodeIDs []string
}

func (err *WorkflowRunAdmissionConflict) Error() string { return err.Code }

type WorkflowRunRecord struct {
	Run      model.WorkflowRun
	Steps    []model.WorkflowStepExecution
	Outputs  []model.WorkflowOutputExecution
	Attempts []model.WorkflowOutputAttempt
}

type WorkflowRunListFilter struct {
	WorkflowID string
	ScopeType  string
	FrameID    string
	Active     string
}

func AdmitWorkflowRun(run model.WorkflowRun, steps []model.WorkflowStepExecution, outputs []model.WorkflowOutputExecution, mediaIDs []string, expectedRevision int, restart *WorkflowRunRestart) (model.WorkflowRun, bool, error) {
	database, err := DB()
	if err != nil {
		return model.WorkflowRun{}, false, err
	}
	inserted := false
	err = database.Transaction(func(tx *gorm.DB) error {
		lockIdentity := fmt.Sprintf("%d:%s:%d:%s", len(run.OwnerUID), run.OwnerUID, len(run.WorkflowID), run.WorkflowID)
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, ?))", lockIdentity, workflowAdmissionAdvisoryNamespace).Error; err != nil {
			return err
		}
		var existing model.WorkflowRun
		result := tx.Where("owner_uid = ? AND request_id = ?", run.OwnerUID, run.RequestID).Limit(1).Find(&existing)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected > 0 {
			run = existing
			return nil
		}
		var definition model.Workflow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_uid = ? AND id = ?", run.OwnerUID, run.WorkflowID).First(&definition).Error; err != nil {
			return err
		}
		if definition.Revision != expectedRevision {
			return ErrWorkflowRevisionConflict
		}
		if restart != nil {
			if err := retireWorkflowRun(tx, run, restart); err != nil {
				return err
			}
		}
		if conflict, err := workflowRunConflict(tx, run, steps, ""); err != nil {
			return err
		} else if conflict != nil {
			return conflict
		}
		result = tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "owner_uid"}, {Name: "request_id"}}, DoNothing: true}).Create(&run)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			if err := tx.Where("owner_uid = ? AND request_id = ?", run.OwnerUID, run.RequestID).First(&existing).Error; err != nil {
				return err
			}
			run = existing
			return nil
		}
		inserted = true
		if len(steps) > 0 {
			if err := tx.Create(&steps).Error; err != nil {
				return err
			}
		}
		if len(outputs) > 0 {
			if err := tx.Create(&outputs).Error; err != nil {
				return err
			}
		}
		return ReplaceWorkflowMediaRefs(tx, run.OwnerUID, "run", run.ID, mediaIDs)
	})
	return run, inserted, err
}

func workflowActiveStatuses() []string {
	return []string{model.WorkflowStatusPending, model.WorkflowStatusRunning, model.WorkflowStatusStopping, model.WorkflowStatusAttentionRequired}
}

func normalizeWorkflowRunScopeType(value model.WorkflowRunScopeType) model.WorkflowRunScopeType {
	if value == model.WorkflowRunScopeFrame {
		return value
	}
	return model.WorkflowRunScopeWorkflow
}

func canonicalizeWorkflowRunScope(run *model.WorkflowRun) {
	if run.ScopeType == model.WorkflowRunScopeFrame && run.FrameID != "" && run.FrameName != "" {
		return
	}
	run.ScopeType = model.WorkflowRunScopeWorkflow
	run.FrameID = ""
	run.FrameName = ""
}

func GetWorkflowRun(ownerUID, id string) (WorkflowRunRecord, bool, error) {
	database, err := DB()
	if err != nil {
		return WorkflowRunRecord{}, false, err
	}
	record := WorkflowRunRecord{}
	result := database.Where("owner_uid = ? AND id = ?", ownerUID, id).Limit(1).Find(&record.Run)
	if result.Error != nil || result.RowsAffected == 0 {
		return record, false, result.Error
	}
	canonicalizeWorkflowRunScope(&record.Run)
	if err := database.Where("run_id = ?", id).Order("node_id").Find(&record.Steps).Error; err != nil {
		return record, false, err
	}
	if err := database.Where("run_id = ?", id).Order("node_id, slot_id").Find(&record.Outputs).Error; err != nil {
		return record, false, err
	}
	if err := database.Where("run_id = ?", id).Order("created_at, id").Find(&record.Attempts).Error; err != nil {
		return record, false, err
	}
	return record, true, nil
}

func GetWorkflowRunByRequest(ownerUID, requestID string) (model.WorkflowRun, bool, error) {
	database, err := DB()
	if err != nil {
		return model.WorkflowRun{}, false, err
	}
	item := model.WorkflowRun{}
	result := database.Where("owner_uid = ? AND request_id = ?", ownerUID, requestID).Limit(1).Find(&item)
	canonicalizeWorkflowRunScope(&item)
	return item, result.RowsAffected > 0, result.Error
}

func ListWorkflowRuns(ownerUID, workflowID string, page, pageSize int) ([]model.WorkflowRun, int64, error) {
	return ListWorkflowRunsFiltered(ownerUID, WorkflowRunListFilter{WorkflowID: workflowID}, page, pageSize)
}

func ListWorkflowRunsFiltered(ownerUID string, filter WorkflowRunListFilter, page, pageSize int) ([]model.WorkflowRun, int64, error) {
	database, err := DB()
	if err != nil {
		return nil, 0, err
	}
	query := database.Model(&model.WorkflowRun{}).Where("owner_uid = ?", ownerUID)
	if filter.WorkflowID != "" {
		query = query.Where("workflow_id = ?", filter.WorkflowID)
	}
	if filter.ScopeType != "" {
		query = query.Where("scope_type = ?", filter.ScopeType)
	}
	if filter.FrameID != "" {
		query = query.Where("frame_id = ?", filter.FrameID)
	}
	if filter.Active == "1" {
		query = query.Where("status IN ?", workflowActiveStatuses())
	}
	if filter.Active == "0" {
		query = query.Where("status NOT IN ?", workflowActiveStatuses())
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	items := []model.WorkflowRun{}
	err = query.Omit("snapshot").Order("created_at DESC, id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&items).Error
	for index := range items {
		canonicalizeWorkflowRunScope(&items[index])
	}
	return items, total, err
}

type WorkflowRunIdentity struct {
	ID       string
	OwnerUID string
}

func ListOpenWorkflowRuns(afterID string, limit int) ([]WorkflowRunIdentity, error) {
	database, err := DB()
	if err != nil {
		return nil, err
	}
	items := []WorkflowRunIdentity{}
	query := database.Model(&model.WorkflowRun{}).Select("id", "owner_uid").Where("status IN ?", workflowActiveStatuses())
	if afterID != "" {
		query = query.Where("id > ?", afterID)
	}
	err = query.Order("id").Limit(limit).Find(&items).Error
	return items, err
}

func UpdateWorkflowEvaluation(runID string, expectedStateVersion int64, outputUpdates []model.WorkflowOutputExecution, stepUpdates []model.WorkflowStepExecution, status string, finishedAt *time.Time, current time.Time) error {
	database, err := DB()
	if err != nil {
		return err
	}
	return database.Transaction(func(tx *gorm.DB) error {
		var run model.WorkflowRun
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", runID).First(&run).Error; err != nil {
			return err
		}
		if run.StateVersion != expectedStateVersion {
			return ErrWorkflowRunStale
		}
		for _, output := range outputUpdates {
			updates := map[string]any{"status": output.Status, "error": output.Error, "updated_at": current}
			if err := tx.Model(&model.WorkflowOutputExecution{}).
				Where("run_id = ? AND node_id = ? AND slot_id = ? AND status IN ?", output.RunID, output.NodeID, output.SlotID, []string{model.WorkflowStatusWaiting, model.WorkflowStatusReady, model.WorkflowStatusBlocked}).
				Updates(updates).Error; err != nil {
				return err
			}
		}
		for _, step := range stepUpdates {
			if err := tx.Model(&model.WorkflowStepExecution{}).Where("run_id = ? AND node_id = ?", step.RunID, step.NodeID).
				Updates(map[string]any{"status": step.Status, "error": step.Error}).Error; err != nil {
				return err
			}
		}
		updates := map[string]any{"status": status, "updated_at": current, "finished_at": finishedAt, "state_version": gorm.Expr("state_version + 1")}
		return tx.Model(&model.WorkflowRun{}).Where("id = ? AND status IN ?", runID, workflowActiveStatuses()).Updates(updates).Error
	})
}

// ClaimWorkflowAttempt serializes capacity acquisition across service instances.
// Existing due attempts do not consume new capacity; a ready output does.
func ClaimWorkflowAttempt(globalLimit, runLimit int, allowNew bool, current time.Time, lease time.Duration) (model.WorkflowOutputAttempt, bool, error) {
	database, err := DB()
	if err != nil {
		return model.WorkflowOutputAttempt{}, false, err
	}
	claimed := model.WorkflowOutputAttempt{}
	found := false
	err = database.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", workflowSchedulerAdvisoryLock).Error; err != nil {
			return err
		}
		var due model.WorkflowOutputAttempt
		dueResult := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("status IN ? AND next_poll_at <= ? AND (lease_until IS NULL OR lease_until < ?)", []string{model.WorkflowStatusClaimed, model.WorkflowStatusSubmitting, model.WorkflowStatusRunning, model.WorkflowStatusUncertain}, current, current).
			Order("next_poll_at, created_at, id").Limit(1).Find(&due)
		if dueResult.Error != nil {
			return dueResult.Error
		}
		if dueResult.RowsAffected > 0 {
			claimID := workflowClaimID()
			leaseUntil := current.Add(lease)
			result := tx.Model(&model.WorkflowOutputAttempt{}).Where("id = ? AND (lease_until IS NULL OR lease_until < ?)", due.ID, current).
				Updates(map[string]any{"claim_id": claimID, "lease_until": leaseUntil, "updated_at": current})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 1 {
				due.ClaimID, due.LeaseUntil = claimID, &leaseUntil
				claimed, found = due, true
			}
			return nil
		}
		if !allowNew {
			return nil
		}

		var runID string
		result := tx.Raw(`
			SELECT run.id
			FROM workflow_runs run
			WHERE run.stop_requested = false
			  AND run.status IN ?
			  AND EXISTS (SELECT 1 FROM workflow_output_executions output WHERE output.run_id = run.id AND output.status = ?)
			  AND (SELECT COUNT(*) FROM workflow_output_attempts attempt
			       WHERE attempt.run_id = run.id AND attempt.status IN ?) < ?
			ORDER BY run.created_at, run.id
			LIMIT 1`,
			[]string{model.WorkflowStatusPending, model.WorkflowStatusRunning, model.WorkflowStatusAttentionRequired},
			model.WorkflowStatusReady,
			[]string{model.WorkflowStatusClaimed, model.WorkflowStatusSubmitting, model.WorkflowStatusRunning, model.WorkflowStatusUncertain},
			runLimit).Scan(&runID)
		if result.Error != nil || runID == "" {
			return result.Error
		}
		var run model.WorkflowRun
		result = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", runID).First(&run)
		if result.Error != nil {
			return result.Error
		}
		if run.StopRequested || (run.Status != model.WorkflowStatusPending && run.Status != model.WorkflowStatusRunning && run.Status != model.WorkflowStatusAttentionRequired) {
			return nil
		}
		var active int64
		if err := tx.Model(&model.WorkflowOutputAttempt{}).Where("status IN ?", []string{model.WorkflowStatusClaimed, model.WorkflowStatusSubmitting, model.WorkflowStatusRunning}).Count(&active).Error; err != nil {
			return err
		}
		if int(active) >= globalLimit {
			return nil
		}
		var activeForRun int64
		if err := tx.Model(&model.WorkflowOutputAttempt{}).Where("run_id = ? AND status IN ?", run.ID, []string{model.WorkflowStatusClaimed, model.WorkflowStatusSubmitting, model.WorkflowStatusRunning, model.WorkflowStatusUncertain}).Count(&activeForRun).Error; err != nil {
			return err
		}
		if int(activeForRun) >= runLimit {
			return nil
		}
		var output model.WorkflowOutputExecution
		result = tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("run_id = ? AND status = ?", run.ID, model.WorkflowStatusReady).
			Order("node_id, slot_id").Limit(1).Find(&output)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		claimID := workflowClaimID()
		leaseUntil := current.Add(lease)
		queuedAt := output.UpdatedAt
		attempt := model.WorkflowOutputAttempt{
			ID: workflowAttemptID(), RunID: output.RunID, NodeID: output.NodeID, SlotID: output.SlotID,
			Attempt: output.Attempt, RequestID: workflowAttemptRequestID(output.RunID, output.NodeID, output.SlotID, output.Attempt),
			RetryRequestID: output.RetryRequestID,
			Status:         model.WorkflowStatusClaimed, ClaimID: claimID, LeaseUntil: &leaseUntil, NextPollAt: current,
			QueuedAt: &queuedAt, CreatedAt: current, UpdatedAt: current,
		}
		attempt.OwnerUID = run.OwnerUID
		if err := tx.Create(&attempt).Error; err != nil {
			return err
		}
		result = tx.Model(&model.WorkflowOutputExecution{}).Where("run_id = ? AND node_id = ? AND slot_id = ? AND status = ?", output.RunID, output.NodeID, output.SlotID, model.WorkflowStatusReady).
			Updates(map[string]any{"status": model.WorkflowStatusSubmitting, "updated_at": current})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
		if err := tx.Model(&model.WorkflowRun{}).Where("id = ?", output.RunID).Updates(map[string]any{"updated_at": current, "state_version": gorm.Expr("state_version + 1")}).Error; err != nil {
			return err
		}
		claimed, found = attempt, true
		return nil
	})
	return claimed, found, err
}

func UpdateClaimedWorkflowAttempt(item model.WorkflowOutputAttempt, outputStatus string, nextPollAt time.Time, terminal bool) error {
	database, err := DB()
	if err != nil {
		return err
	}
	current := time.Now().UTC()
	return database.Transaction(func(tx *gorm.DB) error {
		var run model.WorkflowRun
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", item.RunID).First(&run).Error; err != nil {
			return err
		}
		updates := map[string]any{
			"task_type": item.TaskType, "task_id": item.TaskID, "status": item.Status, "error": item.Error,
			"media_id": item.MediaID, "next_poll_at": nextPollAt, "updated_at": current,
			"claim_id": "", "lease_until": nil,
		}
		if terminal {
			updates["finished_at"] = current
		}
		result := tx.Model(&model.WorkflowOutputAttempt{}).Where("id = ? AND claim_id = ? AND lease_until > ?", item.ID, item.ClaimID, current).Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrWorkflowLeaseLost
		}
		outputUpdates := map[string]any{"status": outputStatus, "error": item.Error, "updated_at": current}
		if terminal && item.Status == model.WorkflowStatusSucceeded {
			outputUpdates["media_id"] = item.MediaID
		}
		outputResult := tx.Model(&model.WorkflowOutputExecution{}).
			Where("run_id = ? AND node_id = ? AND slot_id = ? AND attempt = ? AND status IN ?", item.RunID, item.NodeID, item.SlotID, item.Attempt, []string{model.WorkflowStatusSubmitting, model.WorkflowStatusRunning, model.WorkflowStatusUncertain}).
			Updates(outputUpdates)
		if outputResult.Error != nil {
			return outputResult.Error
		}
		if outputResult.RowsAffected != 1 {
			return ErrWorkflowLeaseLost
		}
		return tx.Model(&model.WorkflowRun{}).Where("id = ?", item.RunID).Updates(map[string]any{"updated_at": current, "state_version": gorm.Expr("state_version + 1")}).Error
	})
}

// AuthorizeWorkflowAttemptSubmission is the durable Stop boundary. Once it
// returns true the local generation task may be created or recovered even if a
// Stop request arrives immediately afterwards.
func AuthorizeWorkflowAttemptSubmission(item model.WorkflowOutputAttempt, allowSubmission bool, current time.Time) (bool, error) {
	database, err := DB()
	if err != nil {
		return false, err
	}
	authorized := false
	err = database.Transaction(func(tx *gorm.DB) error {
		var run model.WorkflowRun
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", item.RunID).First(&run).Error; err != nil {
			return err
		}
		if run.StopRequested {
			updates := map[string]any{"status": model.WorkflowStatusStopped, "error": "运行已停止", "claim_id": "", "lease_until": nil, "finished_at": current, "updated_at": current}
			result := tx.Model(&model.WorkflowOutputAttempt{}).Where("id = ? AND claim_id = ? AND lease_until > ? AND status = ?", item.ID, item.ClaimID, current, model.WorkflowStatusClaimed).Updates(updates)
			if result.Error != nil || result.RowsAffected != 1 {
				if result.Error != nil {
					return result.Error
				}
				return ErrWorkflowLeaseLost
			}
			if err := tx.Model(&model.WorkflowOutputExecution{}).Where("run_id = ? AND node_id = ? AND slot_id = ? AND attempt = ?", item.RunID, item.NodeID, item.SlotID, item.Attempt).
				Updates(map[string]any{"status": model.WorkflowStatusStopped, "error": "运行已停止", "updated_at": current}).Error; err != nil {
				return err
			}
			return tx.Model(&model.WorkflowRun{}).Where("id = ?", item.RunID).Updates(map[string]any{"updated_at": current, "state_version": gorm.Expr("state_version + 1")}).Error
		}
		if !allowSubmission {
			result := tx.Model(&model.WorkflowOutputAttempt{}).Where("id = ? AND claim_id = ? AND lease_until > ? AND status = ?", item.ID, item.ClaimID, current, model.WorkflowStatusClaimed).
				Updates(map[string]any{"claim_id": "", "lease_until": nil, "next_poll_at": current.Add(5 * time.Second), "updated_at": current})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return ErrWorkflowLeaseLost
			}
			return nil
		}
		result := tx.Model(&model.WorkflowOutputAttempt{}).Where("id = ? AND claim_id = ? AND lease_until > ? AND status = ?", item.ID, item.ClaimID, current, model.WorkflowStatusClaimed).
			Updates(map[string]any{"status": model.WorkflowStatusSubmitting, "started_at": gorm.Expr("COALESCE(started_at, ?)", current), "updated_at": current})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrWorkflowLeaseLost
		}
		authorized = true
		return tx.Model(&model.WorkflowRun{}).Where("id = ?", item.RunID).Updates(map[string]any{"updated_at": current, "state_version": gorm.Expr("state_version + 1")}).Error
	})
	return authorized, err
}

func RequestWorkflowRunStop(ownerUID, id string, current time.Time) (bool, error) {
	database, err := DB()
	if err != nil {
		return false, err
	}
	result := database.Model(&model.WorkflowRun{}).Where("owner_uid = ? AND id = ? AND status IN ?", ownerUID, id, workflowActiveStatuses()).
		Updates(map[string]any{"stop_requested": true, "status": model.WorkflowStatusStopping, "updated_at": current, "state_version": gorm.Expr("state_version + 1")})
	return result.RowsAffected > 0, result.Error
}

type WorkflowOutputRetryResult struct {
	Output            model.WorkflowOutputExecution
	ClosedImageTaskID string
}

func RetryWorkflowOutput(ownerUID, runID, nodeID, slotID, retryRequestID string, confirmation *model.OperationLog, current time.Time) (WorkflowOutputRetryResult, error) {
	database, err := DB()
	if err != nil {
		return WorkflowOutputRetryResult{}, err
	}
	output := model.WorkflowOutputExecution{}
	closedImageTaskID := ""
	err = database.Transaction(func(tx *gorm.DB) error {
		var run model.WorkflowRun
		if err := tx.Where("owner_uid = ? AND id = ?", ownerUID, runID).First(&run).Error; err != nil {
			return ErrWorkflowRunNotFound
		}
		if run.WorkflowID == "" {
			return ErrWorkflowRunCorrupt
		}
		lockIdentity := fmt.Sprintf("%d:%s:%d:%s", len(run.OwnerUID), run.OwnerUID, len(run.WorkflowID), run.WorkflowID)
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, ?))", lockIdentity, workflowAdmissionAdvisoryNamespace).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_uid = ? AND id = ?", ownerUID, runID).First(&run).Error; err != nil {
			return ErrWorkflowRunNotFound
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("run_id = ? AND node_id = ? AND slot_id = ?", runID, nodeID, slotID).First(&output).Error; err != nil {
			return err
		}
		if output.RetryRequestID == retryRequestID {
			return nil
		}
		var priorRetry int64
		if err := tx.Model(&model.WorkflowOutputAttempt{}).
			Where("run_id = ? AND node_id = ? AND slot_id = ? AND retry_request_id = ?", runID, nodeID, slotID, retryRequestID).
			Count(&priorRetry).Error; err != nil {
			return err
		}
		if priorRetry > 0 {
			return nil
		}
		if run.StopRequested || run.Status == model.WorkflowStatusStopped {
			return ErrWorkflowRunActive
		}
		if output.Status != model.WorkflowStatusFailed && (output.Status != model.WorkflowStatusUncertain || confirmation == nil) {
			return ErrWorkflowRunActive
		}
		var steps []model.WorkflowStepExecution
		if err := tx.Where("run_id = ?", run.ID).Order("node_id").Find(&steps).Error; err != nil {
			return err
		}
		if conflict, err := workflowRunConflict(tx, run, steps, run.ID); err != nil {
			return err
		} else if conflict != nil {
			return conflict
		}
		if output.Status == model.WorkflowStatusUncertain {
			var attempt model.WorkflowOutputAttempt
			if err := tx.Where("run_id = ? AND node_id = ? AND slot_id = ? AND attempt = ? AND owner_uid = ?", runID, nodeID, slotID, output.Attempt, ownerUID).First(&attempt).Error; err != nil {
				return err
			}
			if attempt.Status != model.WorkflowStatusUncertain {
				return ErrGenerationTaskResolutionConflict
			}
			table := "image_generation_tasks"
			if attempt.TaskType == "video" {
				table = "video_generation_tasks"
			}
			// A timed-out create response may not have linked the local task yet.
			taskID := attempt.TaskID
			if taskID == "" {
				var task struct{ ID string }
				if err := tx.Table(table).Where("owner_uid = ? AND client_request_id = ?", ownerUID, attempt.RequestID).Limit(1).Find(&task).Error; err != nil {
					return err
				}
				taskID = task.ID
			}
			if taskID != "" {
				if err := resolveGenerationTask(tx, attempt.TaskType, taskID, ownerUID, "close", "", current, 0, 0, *confirmation); err != nil {
					return err
				}
				if attempt.TaskType == "image" {
					closedImageTaskID = taskID
				}
			} else if err := tx.Create(confirmation).Error; err != nil {
				return err
			}
			result := tx.Model(&attempt).Where("status = ? AND (lease_until IS NULL OR lease_until <= ?)", model.WorkflowStatusUncertain, current).
				Updates(map[string]any{"status": model.WorkflowStatusFailed, "error": "用户已确认结束原尝试并重新生成", "task_id": taskID, "claim_id": "", "lease_until": nil, "finished_at": current, "updated_at": current})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return ErrGenerationTaskResolutionConflict
			}
		}
		output.Attempt++
		output.Status, output.Error, output.MediaID, output.RetryRequestID, output.UpdatedAt = model.WorkflowStatusWaiting, "", "", retryRequestID, current
		if err := tx.Save(&output).Error; err != nil {
			return err
		}
		return tx.Model(&model.WorkflowRun{}).Where("id = ?", runID).Updates(map[string]any{"status": model.WorkflowStatusRunning, "finished_at": nil, "updated_at": current, "state_version": gorm.Expr("state_version + 1")}).Error
	})
	return WorkflowOutputRetryResult{Output: output, ClosedImageTaskID: closedImageTaskID}, err
}

func workflowRunConflict(tx *gorm.DB, candidate model.WorkflowRun, steps []model.WorkflowStepExecution, excludeRunID string) (*WorkflowRunAdmissionConflict, error) {
	active := []model.WorkflowRun{}
	query := tx.Where("owner_uid = ? AND workflow_id = ? AND status IN ?", candidate.OwnerUID, candidate.WorkflowID, workflowActiveStatuses())
	if excludeRunID != "" {
		query = query.Where("id <> ?", excludeRunID)
	}
	if err := query.Order("created_at DESC, id DESC").Find(&active).Error; err != nil {
		return nil, err
	}
	for _, other := range active {
		if normalizeWorkflowRunScopeType(candidate.ScopeType) == model.WorkflowRunScopeWorkflow || normalizeWorkflowRunScopeType(other.ScopeType) == model.WorkflowRunScopeWorkflow || (candidate.FrameID != "" && candidate.FrameID == other.FrameID) {
			return &WorkflowRunAdmissionConflict{Code: "workflow_run_scope_active", RunID: other.ID}, nil
		}
	}
	if len(active) == 0 || len(steps) == 0 {
		return nil, nil
	}
	candidateNodes := make(map[string]struct{}, len(steps))
	for _, step := range steps {
		candidateNodes[step.NodeID] = struct{}{}
	}
	activeIDs := make([]string, 0, len(active))
	for _, other := range active {
		activeIDs = append(activeIDs, other.ID)
	}
	var activeSteps []model.WorkflowStepExecution
	if err := tx.Where("run_id IN ?", activeIDs).Order("run_id, node_id").Find(&activeSteps).Error; err != nil {
		return nil, err
	}
	byRun := make(map[string][]string)
	for _, step := range activeSteps {
		if _, ok := candidateNodes[step.NodeID]; ok {
			byRun[step.RunID] = append(byRun[step.RunID], step.NodeID)
		}
	}
	for _, other := range active {
		if ids := byRun[other.ID]; len(ids) > 0 {
			sort.Strings(ids)
			return &WorkflowRunAdmissionConflict{Code: "workflow_run_nodes_active", RunID: other.ID, NodeIDs: ids}, nil
		}
	}
	return nil, nil
}

func DeleteWorkflowRun(ownerUID, id string) error {
	database, err := DB()
	if err != nil {
		return err
	}
	return database.Transaction(func(tx *gorm.DB) error {
		var run model.WorkflowRun
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_uid = ? AND id = ?", ownerUID, id).First(&run).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrWorkflowRunNotFound
			}
			return err
		}
		if run.Status == model.WorkflowStatusPending || run.Status == model.WorkflowStatusRunning || run.Status == model.WorkflowStatusStopping || run.Status == model.WorkflowStatusAttentionRequired {
			return ErrWorkflowRunActive
		}
		if err := ReplaceWorkflowMediaRefs(tx, ownerUID, "run", id, nil); err != nil {
			return err
		}
		for _, target := range []any{&model.WorkflowOutputAttempt{}, &model.WorkflowOutputExecution{}, &model.WorkflowStepExecution{}} {
			if err := tx.Where("run_id = ?", id).Delete(target).Error; err != nil {
				return err
			}
		}
		return tx.Delete(&run).Error
	})
}

func workflowClaimID() string   { return "workflow-claim-" + randomUUID() }
func workflowAttemptID() string { return "workflow-attempt-" + randomUUID() }
