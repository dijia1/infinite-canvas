package repository

import (
	"context"
	"errors"
	"strings"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var ErrCanvasMaterialFavorited = errors.New("素材正在被画布收藏")

func ListCanvasMaterialFavorites(scope CanvasScope) ([]model.CanvasMaterialFavorite, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var items []model.CanvasMaterialFavorite
	err = scope.rows(db).Find(&items).Error
	return items, err
}

func canvasMaterialFavoriteByID(tx *gorm.DB, scope CanvasScope, id string) *gorm.DB {
	query := scope.rows(tx).Model(&model.CanvasMaterialFavorite{})
	if publicID, public := strings.CutPrefix(id, "public:"); public {
		return query.Where("public_id = ? AND public_id <> ''", publicID)
	}
	return query.Where("media_id = ?", id)
}

func HasCanvasMaterialFavorite(scope CanvasScope, id string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	result := canvasMaterialFavoriteByID(db, scope, id).Select("media_id").Limit(1).Find(&model.CanvasMaterialFavorite{})
	return result.RowsAffected != 0, result.Error
}

func AddCanvasMaterialFavorite(ctx context.Context, scope CanvasScope, id string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var project model.CanvasProject
		if err := scope.lockProject(tx, &project); err != nil {
			return err
		}
		result := canvasMaterialFavoriteByID(tx, scope, id).Select("media_id").Limit(1).Find(&model.CanvasMaterialFavorite{})
		if result.Error != nil || result.RowsAffected != 0 {
			return result.Error
		}
		refs, publicRefs, err := CanvasVisibleMaterialIDs(project.Document)
		if err != nil {
			return err
		}
		item := model.CanvasMaterialFavorite{OwnerUID: scope.OwnerUID, ProjectID: scope.ProjectID, MediaID: id}
		if publicID, public := strings.CutPrefix(id, "public:"); public {
			if !publicRefs[publicID] {
				return gorm.ErrRecordNotFound
			}
			var image model.PublicImage
			if err := tx.Select("id", "media_id").Take(&image, "id = ?", publicID).Error; err != nil {
				return err
			}
			item.MediaID, item.PublicID = image.MediaID, image.ID
		} else if !refs[id] {
			registered, err := hasCanvasMaterialRegistration(tx, scope, id)
			if err != nil {
				return err
			}
			if !registered {
				return gorm.ErrRecordNotFound
			}
		}
		var media model.Media
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&media, "id = ? AND cleanup_status = ?", item.MediaID, model.MediaCleanupActive).Error; err != nil {
			return err
		}
		if !strings.HasPrefix(media.ContentType, "image/") && !strings.HasPrefix(media.ContentType, "video/") {
			return gorm.ErrRecordNotFound
		}
		if item.PublicID == "" {
			if media.OwnerUID != scope.OwnerUID || (media.Source != model.MediaSourceUpload && media.Source != model.MediaSourceGenerated) {
				return gorm.ErrRecordNotFound
			}
		} else if err := tx.Select("id").Take(&model.PublicImage{}, "id = ? AND media_id = ?", item.PublicID, item.MediaID).Error; err != nil {
			return err
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&item).Error
	})
}

func RemoveCanvasMaterialFavorite(ctx context.Context, scope CanvasScope, id string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := scope.lockProject(tx, nil); err != nil {
			return err
		}
		return canvasMaterialFavoriteByID(tx, scope, id).Delete(&model.CanvasMaterialFavorite{}).Error
	})
}

func ensureCanvasMaterialNotFavorited(tx *gorm.DB, mediaID string) error {
	var held bool
	if err := tx.Raw("SELECT EXISTS (SELECT 1 FROM canvas_material_favorites WHERE media_id = ?)", mediaID).Scan(&held).Error; err != nil {
		return err
	}
	if held {
		return ErrCanvasMaterialFavorited
	}
	return nil
}
