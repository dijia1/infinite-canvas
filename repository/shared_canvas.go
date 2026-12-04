package repository

import (
	"errors"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type CanvasScope struct {
	OwnerUID, ProjectID, ActorUID string
}

func (s CanvasScope) IsOwner() bool { return s.OwnerUID == s.ActorUID }

func (s CanvasScope) rows(db *gorm.DB) *gorm.DB {
	return db.Where("owner_uid = ? AND project_id = ?", s.OwnerUID, s.ProjectID)
}

func (s CanvasScope) project(db *gorm.DB) *gorm.DB {
	return db.Model(&model.CanvasProject{}).Where("canvas_projects.owner_uid = ? AND canvas_projects.id = ?", s.OwnerUID, s.ProjectID)
}

func (s CanvasScope) readable(db *gorm.DB) *gorm.DB {
	query := s.project(db)
	if !s.IsOwner() {
		query = query.Where(sharedCanvasInvitation, s.ActorUID)
	}
	return query
}

const sharedCanvasInvitation = `EXISTS (SELECT 1 FROM shared_canvas_viewers v
	JOIN shared_canvases s ON s.owner_uid = v.owner_uid AND s.project_id = v.project_id
	WHERE v.owner_uid = canvas_projects.owner_uid AND v.project_id = canvas_projects.id AND v.viewer_uid = ?)`

func (s CanvasScope) lockProject(tx *gorm.DB, item *model.CanvasProject) error {
	// Read membership after acquiring the same project lock used by invitation
	// changes. An in-flight upload cannot publish after access was revoked.
	query := s.project(tx).Clauses(clause.Locking{Strength: "UPDATE"})
	if item == nil {
		query = query.Select("id")
		item = &model.CanvasProject{}
	}
	if err := query.Take(item).Error; err != nil {
		return err
	}
	if s.IsOwner() {
		return nil
	}
	return s.rows(tx).Select("viewer_uid").Where("viewer_uid = ?", s.ActorUID).Take(&model.SharedCanvasViewer{}).Error
}

func ListSharedCanvases(actor string) ([]model.SharedCanvasSummary, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	items := make([]model.SharedCanvasSummary, 0)
	err = db.Model(&model.CanvasProject{}).
		Select(canvasSummaryColumns+", canvas_projects.owner_uid, COALESCE(NULLIF(m.display_name, ''), canvas_projects.owner_uid) AS owner_name, canvas_projects.owner_uid = ? AS mine, "+
			"CASE WHEN canvas_projects.owner_uid = ? THEN (SELECT COUNT(*) FROM shared_canvas_viewers c WHERE c.owner_uid = canvas_projects.owner_uid AND c.project_id = canvas_projects.id) ELSE 0 END AS viewer_count", actor, actor).
		Joins(canvasSummaryDocument).
		Joins("JOIN shared_canvases s ON s.owner_uid = canvas_projects.owner_uid AND s.project_id = canvas_projects.id").
		Joins("LEFT JOIN portal_members m ON m.user_uid = canvas_projects.owner_uid").
		Where("canvas_projects.owner_uid = ? OR "+sharedCanvasInvitation, actor, actor).
		Order("canvas_projects.updated_at DESC, canvas_projects.id").
		Scan(&items).Error
	return items, err
}

type SharedCanvasState struct {
	Revision  int    `json:"revision"`
	Shared    bool   `json:"shared"`
	OwnerName string `json:"ownerName,omitempty"`
	// Materials is a fingerprint of the sidebar uploads. Adding or removing one
	// leaves the canvas revision alone, so pages compare this value instead of
	// reloading the whole material list on a timer.
	Materials                string `json:"materials"`
	MaterialFavoritesEnabled bool   `json:"materialFavoritesEnabled"`
	MaterialFavorites        string `json:"materialFavorites"`
}

func ReadSharedCanvas(scope CanvasScope, project *model.CanvasProject) (SharedCanvasState, error) {
	db, err := DB()
	if err != nil {
		return SharedCanvasState{}, err
	}
	if project != nil {
		// The document and revision come from one read.
		err = scope.readable(db).Take(project).Error
		return SharedCanvasState{}, err
	}
	var state SharedCanvasState
	err = scope.readable(db).
		Select("canvas_projects.revision, s.project_id IS NOT NULL AS shared, COALESCE(NULLIF(m.display_name, ''), canvas_projects.owner_uid) AS owner_name, " +
			"COALESCE((SELECT md5(string_agg(cm.id, ',' ORDER BY cm.id)) FROM canvas_materials cm WHERE cm.owner_uid = canvas_projects.owner_uid AND cm.project_id = canvas_projects.id AND cm.media_id <> ''), '') AS materials, " +
			"COALESCE((SELECT md5(string_agg(cf.media_id, ',' ORDER BY cf.media_id)) FROM canvas_material_favorites cf WHERE cf.owner_uid = canvas_projects.owner_uid AND cf.project_id = canvas_projects.id), '') AS material_favorites").
		Joins("LEFT JOIN shared_canvases s ON s.owner_uid = canvas_projects.owner_uid AND s.project_id = canvas_projects.id").
		Joins("LEFT JOIN portal_members m ON m.user_uid = canvas_projects.owner_uid").
		Take(&state).Error
	return state, err
}

func UpdateSharedCanvas(scope CanvasScope, shared bool) error {
	if !scope.IsOwner() {
		return gorm.ErrRecordNotFound
	}
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := scope.lockProject(tx, nil); err != nil {
			return err
		}
		if shared {
			item := model.SharedCanvas{OwnerUID: scope.OwnerUID, ProjectID: scope.ProjectID}
			return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&item).Error
		}
		return clearCanvasSharing(tx, scope)
	})
}

func clearCanvasSharing(tx *gorm.DB, scope CanvasScope) error {
	if err := scope.rows(tx).Delete(&model.SharedCanvasViewer{}).Error; err != nil {
		return err
	}
	return scope.rows(tx).Delete(&model.SharedCanvas{}).Error
}

func ListSharedCanvasViewers(scope CanvasScope) ([]model.PortalMember, error) {
	if !scope.IsOwner() {
		return nil, gorm.ErrRecordNotFound
	}
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if err := scope.rows(db).Select("project_id").Take(&model.SharedCanvas{}).Error; err != nil {
		return nil, err
	}
	items := make([]model.PortalMember, 0)
	err = db.Model(&model.PortalMember{}).
		Joins("JOIN shared_canvas_viewers v ON v.viewer_uid = portal_members.user_uid").
		Where("v.owner_uid = ? AND v.project_id = ?", scope.OwnerUID, scope.ProjectID).
		Order("v.created_at, v.viewer_uid").Find(&items).Error
	return items, err
}

func UpdateSharedCanvasViewers(scope CanvasScope, invite []string, remove string) error {
	if !scope.IsOwner() {
		return gorm.ErrRecordNotFound
	}
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := scope.lockProject(tx, nil); err != nil {
			return err
		}
		if err := scope.rows(tx).Take(&model.SharedCanvas{}).Error; err != nil {
			return err
		}
		if remove != "" {
			return scope.rows(tx).Where("viewer_uid = ?", remove).Delete(&model.SharedCanvasViewer{}).Error
		}
		items := make([]model.SharedCanvasViewer, 0, len(invite))
		for _, uid := range invite {
			items = append(items, model.SharedCanvasViewer{OwnerUID: scope.OwnerUID, ProjectID: scope.ProjectID, ViewerUID: uid})
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&items).Error
	})
}

func deleteCanvasSharing(tx *gorm.DB, scope CanvasScope) error {
	if err := clearCanvasSharing(tx, scope); err != nil {
		return err
	}
	if err := scope.rows(tx).Delete(&model.CanvasMaterialFavorite{}).Error; err != nil {
		return err
	}
	return scope.rows(tx).Delete(&model.CanvasMaterial{}).Error
}

func CanvasScopeNotFound(err error) bool { return errors.Is(err, gorm.ErrRecordNotFound) }
