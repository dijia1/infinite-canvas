package model

import "time"

type VideoMuteTask struct {
	ID            string `gorm:"primaryKey"`
	OwnerUID      string
	ProjectID     string
	NodeID        string
	SourceMediaID string
	SourceKey     string
	TargetKey     string
	IMMProject    string
	CloudTaskID   string
	ResultMediaID string
	Status        string `gorm:"index:idx_video_mute_due"`
	Error         string
	ClaimID       string
	LeaseUntil    *time.Time
	NextPollAt    time.Time `gorm:"index:idx_video_mute_due"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}
