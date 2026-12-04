package model

import "time"

type SharedCanvas struct {
	OwnerUID  string `gorm:"primaryKey"`
	ProjectID string `gorm:"primaryKey"`
	CreatedAt time.Time
}

func (SharedCanvas) TableName() string { return "shared_canvases" }

type SharedCanvasViewer struct {
	OwnerUID  string `gorm:"primaryKey"`
	ProjectID string `gorm:"primaryKey"`
	ViewerUID string `gorm:"primaryKey;index"`
	CreatedAt time.Time
}

type CanvasMaterial struct {
	ID          string `gorm:"primaryKey"` // Direct uploads use their upload intent ID.
	OwnerUID    string `gorm:"index:idx_canvas_material_project"`
	ProjectID   string `gorm:"index:idx_canvas_material_project"`
	UploaderUID string
	MediaID     string `gorm:"index"` // Empty until a direct upload completes.
	CreatedAt   time.Time
}

type CanvasMaterialFavorite struct {
	OwnerUID  string `gorm:"primaryKey"`
	ProjectID string `gorm:"primaryKey"`
	MediaID   string `gorm:"primaryKey;index"`
	PublicID  string
}

type SharedCanvasSummary struct {
	CanvasSummary
	OwnerUID  string `json:"ownerUid"`
	OwnerName string `json:"ownerName"`
	Mine      bool   `json:"mine"`
	// Only the owner learns how many people are invited.
	ViewerCount int `json:"viewerCount"`
}
