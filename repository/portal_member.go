package repository

import (
	"strings"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func UpsertPortalMembers(items []model.PortalMember) error {
	if len(items) == 0 {
		return nil
	}
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if _, err := lockAppRBACState(tx); err != nil {
			return err
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "user_uid"}},
			DoUpdates: clause.AssignmentColumns([]string{"display_name", "enabled", "roles", "synced_at"}),
		}).Create(&items).Error; err != nil {
			return err
		}
		return nil
	})
}

func SyncPortalMembers(items []model.PortalMember) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if _, err := lockAppRBACState(tx); err != nil {
			return err
		}
		return syncPortalMembersLocked(tx, items)
	})
}

func syncPortalMembersLocked(tx *gorm.DB, items []model.PortalMember) error {
	if len(items) > 0 {
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "user_uid"}},
			DoUpdates: clause.AssignmentColumns([]string{"display_name", "enabled", "roles", "synced_at"}),
		}).Create(&items).Error; err != nil {
			return err
		}
	}
	userUIDs := make([]string, 0, len(items))
	for _, item := range items {
		userUIDs = append(userUIDs, item.UserUID)
	}
	updates := map[string]any{"enabled": false}
	if len(userUIDs) == 0 {
		if err := tx.Model(&model.PortalMember{}).Where("enabled = ?", true).Updates(updates).Error; err != nil {
			return err
		}
		return nil
	}
	if err := tx.Model(&model.PortalMember{}).Where("enabled = ? AND user_uid NOT IN ?", true, userUIDs).Updates(updates).Error; err != nil {
		return err
	}
	return nil
}

func GetPortalMember(userUID string) (model.PortalMember, bool, error) {
	db, err := DB()
	if err != nil {
		return model.PortalMember{}, false, err
	}
	item := model.PortalMember{}
	result := db.Where("user_uid = ?", userUID).Limit(1).Find(&item)
	if result.Error != nil {
		return model.PortalMember{}, false, result.Error
	}
	return item, result.RowsAffected > 0, nil
}

func GetEnabledPortalMembers(userUIDs []string) (map[string]model.PortalMember, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var rows []model.PortalMember
	if err := db.Where("enabled = ? AND user_uid IN ?", true, userUIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	byUID := make(map[string]model.PortalMember, len(rows))
	for _, row := range rows {
		byUID[row.UserUID] = row
	}
	return byUID, nil
}

func PortalMemberDisplayNames(userUIDs []string) (map[string]string, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	uniqueUIDs := make([]string, 0, len(userUIDs))
	seen := make(map[string]struct{}, len(userUIDs))
	for _, userUID := range userUIDs {
		userUID = strings.TrimSpace(userUID)
		if userUID == "" {
			continue
		}
		if _, exists := seen[userUID]; exists {
			continue
		}
		seen[userUID] = struct{}{}
		uniqueUIDs = append(uniqueUIDs, userUID)
	}
	if len(uniqueUIDs) == 0 {
		return map[string]string{}, nil
	}
	items := make([]model.PortalMember, 0, len(uniqueUIDs))
	if err := db.Where("user_uid IN ?", uniqueUIDs).Find(&items).Error; err != nil {
		return nil, err
	}
	result := make(map[string]string, len(items))
	for _, item := range items {
		result[item.UserUID] = item.DisplayName
	}
	return result, nil
}

func ListPortalMembers(q model.PortalMemberQuery) ([]model.PortalMember, int64, error) {
	db, err := DB()
	if err != nil {
		return nil, 0, err
	}
	q.Normalize()
	tx := db.Model(&model.PortalMember{}).Where("enabled = ?", true)
	if query := strings.TrimSpace(q.Query); query != "" {
		like := "%" + query + "%"
		tx = tx.Where("user_uid LIKE ? OR display_name LIKE ?", like, like)
	}
	var total int64
	if err := tx.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	items := make([]model.PortalMember, 0)
	err = tx.Order("display_name asc, user_uid asc").Offset(q.Offset()).Limit(q.PageSize).Find(&items).Error
	return items, total, err
}

func ListCanvasShareRecipients(senderUID string, q model.PortalMemberQuery) ([]model.PortalMember, int64, error) {
	db, err := DB()
	if err != nil {
		return nil, 0, err
	}
	q.Normalize()
	tx := db.Model(&model.PortalMember{}).Where("enabled = ? AND user_uid <> ?", true, senderUID)
	if query := strings.TrimSpace(q.Query); query != "" {
		like := "%" + query + "%"
		tx = tx.Where("user_uid LIKE ? OR display_name LIKE ?", like, like)
	}
	var total int64
	if err := tx.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	items := make([]model.PortalMember, 0)
	err = tx.Order("display_name asc, user_uid asc").Offset(q.Offset()).Limit(q.PageSize).Find(&items).Error
	return items, total, err
}
