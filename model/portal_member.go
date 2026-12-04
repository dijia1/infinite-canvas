package model

import "time"

// PortalMember is the application's local, synchronized view of a Portal user.
type PortalMember struct {
	UserUID     string    `json:"userUid" gorm:"primaryKey"`
	DisplayName string    `json:"displayName"`
	Enabled     bool      `json:"enabled" gorm:"index"`
	Roles       []string  `json:"roles" gorm:"serializer:json"`
	SyncedAt    time.Time `json:"syncedAt"`
}

type PortalMemberQuery struct {
	Query    string
	Page     int
	PageSize int
}

// PortalMemberWithAppRole is an API response DTO. AppRole is owned by
// app_member_roles and must never be persisted as Portal directory metadata.
type PortalMemberWithAppRole struct {
	PortalMember
	AppRole AppRole `json:"appRole" gorm:"-"`
}

func (q *PortalMemberQuery) Normalize() {
	q.Page, q.PageSize = normalizePagination(q.Page, q.PageSize)
}

func (q *PortalMemberQuery) Offset() int { return (q.Page - 1) * q.PageSize }

type PortalMemberList struct {
	Items []PortalMemberWithAppRole `json:"items"`
	Total int                       `json:"total"`
}
