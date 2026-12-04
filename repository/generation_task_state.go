package repository

import (
	"time"

	"github.com/basketikun/infinite-canvas/model"
)

type GenerationTaskState struct {
	ID, Status, Error, ErrorKind, ErrorStage, ClaimID, ProviderTaskID string
	Failures                                                          int
	NextRetryAt                                                       *time.Time
}

func ListGenerationTaskStates(owner, kind string, ids []string) ([]GenerationTaskState, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	db, err := DB()
	if err != nil {
		return nil, err
	}
	table, message, failures, next := "image_generation_tasks", "error_message", "poll_failures", "lease_until"
	if kind == "video" {
		table, message, failures, next = "video_generation_tasks", "error", "attempts", "next_poll_at"
	}
	var states []GenerationTaskState
	err = db.Table(table).Select("id", "status", message+" AS error", "error_kind", "error_stage", "claim_id", "provider_task_id", failures+" AS failures", next+" AS next_retry_at").Where("owner_uid = ? AND id IN ?", owner, ids).Find(&states).Error
	return states, err
}

type CanvasShareTaskState struct{ ID, ClientRequestID, Status string }

func ListCanvasShareTaskStates(owner, kind string, ids, clientIDs []string) ([]CanvasShareTaskState, error) {
	if len(ids) == 0 && len(clientIDs) == 0 {
		return nil, nil
	}
	db, err := DB()
	if err != nil {
		return nil, err
	}
	query := db.Model(&model.ImageGenerationTask{})
	if kind == "video" {
		query = db.Model(&model.VideoGenerationTask{})
	}
	var rows []CanvasShareTaskState
	err = query.Select("id", "client_request_id", "status").
		Where("owner_uid = ? AND (id IN ? OR client_request_id IN ?)", owner, ids, clientIDs).Find(&rows).Error
	return rows, err
}
