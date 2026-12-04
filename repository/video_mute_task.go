package repository

import (
	"context"
	"errors"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func GetVideoMuteTask(ctx context.Context, owner, project, id string) (model.VideoMuteTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.VideoMuteTask{}, false, err
	}
	var task model.VideoMuteTask
	err = db.WithContext(ctx).Take(&task, "id = ? AND owner_uid = ? AND project_id = ?", id, owner, project).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return task, false, nil
	}
	return task, err == nil, err
}

func CreateVideoMuteTask(ctx context.Context, task model.VideoMuteTask) (model.VideoMuteTask, error) {
	db, err := DB()
	if err != nil {
		return task, err
	}
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&task)
		if created.Error != nil {
			return created.Error
		}
		if created.RowsAffected == 0 {
			return tx.Take(&task, "id = ? AND owner_uid = ? AND project_id = ?", task.ID, task.OwnerUID, task.ProjectID).Error
		}
		return tx.Create(&model.MediaUploadIntent{
			ID: uuid.NewString(), OwnerUID: task.OwnerUID, ObjectKey: task.TargetKey, Intent: InternalMediaUploadIntent,
			CreatedAt: task.CreatedAt.Format(time.RFC3339Nano), ExpiresAt: task.CreatedAt.Add(24 * time.Hour).Format(time.RFC3339Nano),
		}).Error
	})
	return task, err
}

func ClaimVideoMuteTask(ctx context.Context, now time.Time) (model.VideoMuteTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.VideoMuteTask{}, false, err
	}
	var task model.VideoMuteTask
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Nonterminal jobs from the previous implementation can be resumed using the reserved output key.
		err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("status IN ? AND next_poll_at <= ? AND (lease_until IS NULL OR lease_until <= ?)", []string{model.VideoMuteQueued, model.VideoMuteSubmitting, model.VideoMuteProcessing, model.VideoMuteUncertain}, now, now).
			Order("next_poll_at").Take(&task).Error
		if err != nil {
			return err
		}
		lease := now.Add(time.Minute)
		task.ClaimID, task.LeaseUntil, task.Status = uuid.NewString(), &lease, model.VideoMuteProcessing
		return tx.Model(&task).Updates(map[string]any{"claim_id": task.ClaimID, "lease_until": lease, "status": task.Status}).Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return task, false, nil
	}
	return task, err == nil, err
}

func UpdateVideoMuteTask(ctx context.Context, task model.VideoMuteTask, changes map[string]any, media *model.Media) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.VideoMuteTask{}).Where("id = ? AND claim_id = ? AND lease_until > ?", task.ID, task.ClaimID, time.Now().UTC()).Updates(changes)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errors.New("video mute task lease lost")
		}
		if media != nil {
			return tx.Create(media).Error
		}
		return nil
	})
}
