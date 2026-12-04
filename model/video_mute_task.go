package model

import "time"

const (
	VideoMuteQueued     = "queued"
	VideoMuteSubmitting = "submitting"
	VideoMuteProcessing = "processing"
	VideoMuteUncertain  = "uncertain"
	VideoMuteSucceeded  = "succeeded"
	VideoMuteFailed     = "failed"
)

type VideoMuteTask struct {
	ID             string `gorm:"primaryKey"`
	OwnerUID       string
	ProjectID      string
	NodeID         string
	SourceMediaID  string
	TargetKey      string
	StorageRetries int `gorm:"not null;default:0"`
	ResultMediaID  string
	Status         string `gorm:"index:idx_video_mute_due"`
	Error          string
	ClaimID        string
	LeaseUntil     *time.Time
	NextPollAt     time.Time `gorm:"index:idx_video_mute_due"`
	CreatedAt      time.Time
	UpdatedAt      time.Time
}
