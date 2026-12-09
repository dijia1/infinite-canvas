package model

import "time"

type MediaSource string

type MediaCleanupStatus string

const (
	MediaCleanupActive   MediaCleanupStatus = "active"
	MediaCleanupDeleting MediaCleanupStatus = "deleting"
)

const (
	MediaSourceGenerated MediaSource = "generated"
	MediaSourceUpload    MediaSource = "upload"
	MediaSourceMask      MediaSource = "mask"
)

// Media is a private image object owned by one Portal user.
type Media struct {
	GenerationTaskID  string             `json:"generationTaskId,omitempty" gorm:"index"`
	ID                string             `json:"id" gorm:"primaryKey"`
	OwnerUID          string             `json:"-" gorm:"index"`
	Source            MediaSource        `json:"source" gorm:"index;index:idx_media_source_expires"`
	ReceivedFromShare *bool              `json:"receivedFromShare,omitempty"`
	ObjectKey         string             `json:"-" gorm:"index:idx_media_object_key_lookup"`
	ObjectVersionID   string             `json:"-"`
	ObjectETag        string             `json:"-" gorm:"column:object_etag"`
	ContentType       string             `json:"contentType"`
	Bytes             int64              `json:"bytes"`
	Duration          float64            `json:"duration"`
	Width             int                `json:"width"`
	Height            int                `json:"height"`
	Filename          string             `json:"filename"`
	Title             string             `json:"title" gorm:"index"`
	FolderID          string             `json:"folderId" gorm:"index"`
	CreatedAt         string             `json:"createdAt"`
	ExpiresAt         *time.Time         `json:"expiresAt,omitempty" gorm:"index;index:idx_media_source_expires"`
	CleanupStatus     MediaCleanupStatus `json:"-" gorm:"not null;default:active;index"`
	CleanupStartedAt  *time.Time         `json:"-"`
	CleanupClaimID    string             `json:"-"`
	CleanupLeaseUntil *time.Time         `json:"-" gorm:"index"`
}
