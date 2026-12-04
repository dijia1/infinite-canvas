package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
)

const CanvasMaterialUploadIntent = "canvas-material"

var ErrCanvasMaterialRemovalForbidden = errors.New("canvas material registration cannot be removed by this user")

func ListCanvasMaterialRegistrations(scope CanvasScope) ([]model.CanvasMaterial, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var items []model.CanvasMaterial
	err = scope.rows(db).Where("media_id <> ''").Find(&items).Error
	return items, err
}

func GetCanvasMaterialUpload(scope CanvasScope, id string) (model.CanvasMaterial, error) {
	db, err := DB()
	if err != nil {
		return model.CanvasMaterial{}, err
	}
	return canvasMaterialUpload(db, scope, id)
}

func canvasMaterialUpload(db *gorm.DB, scope CanvasScope, id string) (model.CanvasMaterial, error) {
	var item model.CanvasMaterial
	err := scope.rows(db).Where("id = ? AND uploader_uid = ?", id, scope.ActorUID).Take(&item).Error
	return item, err
}

func ListCanvasMaterialMedia(scope CanvasScope, ids, publicIDs []string) ([]model.Media, []model.PublicImage, error) {
	db, err := DB()
	if err != nil {
		return nil, nil, err
	}
	var media []model.Media
	var public []model.PublicImage
	if len(ids) != 0 {
		err = db.Where("id IN ? AND owner_uid = ? AND cleanup_status = ? AND source IN ?", ids, scope.OwnerUID,
			model.MediaCleanupActive, []model.MediaSource{model.MediaSourceUpload, model.MediaSourceGenerated}).Find(&media).Error
		if err != nil {
			return nil, nil, err
		}
	}
	if len(publicIDs) != 0 {
		err = db.Preload("Media", "cleanup_status = ?", model.MediaCleanupActive).Where("id IN ?", publicIDs).Find(&public).Error
	}
	return media, public, err
}

func newCanvasMaterial(scope CanvasScope, id, mediaID string) model.CanvasMaterial {
	return model.CanvasMaterial{ID: id, OwnerUID: scope.OwnerUID, ProjectID: scope.ProjectID, UploaderUID: scope.ActorUID, MediaID: mediaID}
}

func SaveCanvasMaterialUploadIntent(scope CanvasScope, intent model.MediaUploadIntent) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := scope.lockProject(tx, nil); err != nil {
			return err
		}
		if err := tx.Create(&intent).Error; err != nil {
			return err
		}
		registration := newCanvasMaterial(scope, intent.ID, "")
		return tx.Create(&registration).Error
	})
}

func SaveCanvasMaterialImage(ctx context.Context, scope CanvasScope, media model.Media) (model.Media, error) {
	db, err := DB()
	if err != nil {
		return model.Media{}, err
	}
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := scope.lockProject(tx, nil); err != nil {
			return err
		}
		if err := completeMediaObjectReservation(tx, media); err != nil {
			return err
		}
		if err := tx.Create(&media).Error; err != nil {
			return err
		}
		registration := newCanvasMaterial(scope, media.ID, media.ID)
		if err := tx.Create(&registration).Error; err != nil {
			return err
		}
		return recordMediaLifecycle(tx, media, scope.ActorUID, "created", scope.ProjectID, "canvas_material_upload")
	})
	return media, err
}

func RemoveCanvasMaterial(scope CanvasScope, mediaID string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		var project model.CanvasProject
		if err := scope.lockProject(tx, &project); err != nil {
			return err
		}
		var item model.CanvasMaterial
		if err := scope.rows(tx).Where("media_id = ?", mediaID).Take(&item).Error; err != nil {
			return err
		}
		if !scope.IsOwner() {
			refs, err := CanvasDocumentMediaIDs(project.Document)
			if err != nil {
				return err
			}
			visible, _, err := CanvasVisibleMaterialIDs(project.Document)
			if err != nil {
				return err
			}
			if _, inUse := refs[mediaID]; inUse || visible[mediaID] || item.UploaderUID != scope.ActorUID {
				return ErrCanvasMaterialRemovalForbidden
			}
		}
		return tx.Delete(&item).Error
	})
}

func canvasMaterialReferenced(tx *gorm.DB, mediaID string) (bool, error) {
	var exists bool
	err := tx.Raw("SELECT EXISTS (SELECT 1 FROM canvas_materials WHERE media_id = ?)", mediaID).Scan(&exists).Error
	return exists, err
}

func mediaReferencedOutsideCanvasDocuments(tx *gorm.DB, mediaID string) (bool, error) {
	held, err := canvasMaterialReferenced(tx, mediaID)
	if held || err != nil {
		return held, err
	}
	return workflowMediaReferenced(tx, mediaID)
}

func deletePendingCanvasMaterial(tx *gorm.DB, id string) error {
	return tx.Delete(&model.CanvasMaterial{}, "id = ? AND media_id = ''", id).Error
}

func FinalizeCanvasMaterialUploadIntent(scope CanvasScope, id string, now time.Time, media model.Media, claimID string) (model.MediaUploadIntent, model.Media, bool, error) {
	return finalizeMediaUploadIntent(id, scope.OwnerUID, now.Format(time.RFC3339Nano), media, claimID, &scope)
}

func HasCanvasMaterialRegistration(scope CanvasScope, mediaID string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	return hasCanvasMaterialRegistration(db, scope, mediaID)
}

func hasCanvasMaterialRegistration(db *gorm.DB, scope CanvasScope, mediaID string) (bool, error) {
	result := scope.rows(db).Select("id").Where("media_id = ?", mediaID).Limit(1).Find(&model.CanvasMaterial{})
	return result.RowsAffected != 0, result.Error
}

func CanvasVisibleMaterialIDs(document []byte) (map[string]bool, map[string]bool, error) {
	media, public, _, err := CanvasMaterialReferences(document)
	return media, public, err
}

// mutedOrigins includes only active muted versions. The other side of a pair
// is retained by the document but does not represent another visible node.
func CanvasMaterialReferences(document []byte) (media, public map[string]bool, mutedOrigins map[string]string, err error) {
	var parsed struct {
		Nodes []struct {
			Type     string `json:"type"`
			Metadata struct {
				MediaID    string `json:"mediaId"`
				PublicID   string `json:"publicImageId"`
				StorageKey string `json:"storageKey"`
				OriginalID string `json:"videoOriginalMediaId"`
				MutedID    string `json:"videoMutedMediaId"`
			} `json:"metadata"`
		} `json:"nodes"`
	}
	if err := json.Unmarshal(document, &parsed); err != nil {
		return nil, nil, nil, err
	}
	media, public, mutedOrigins = map[string]bool{}, map[string]bool{}, map[string]string{}
	for _, node := range parsed.Nodes {
		if node.Type != "image" && node.Type != "video" {
			continue
		}
		meta := node.Metadata
		switch {
		case meta.PublicID != "":
			public[meta.PublicID] = true
		case meta.MediaID != "":
			media[meta.MediaID] = true
			if node.Type == "video" && meta.MediaID == meta.MutedID && meta.OriginalID != "" && meta.OriginalID != meta.MutedID {
				mutedOrigins[meta.MutedID] = meta.OriginalID
			}
		case strings.HasPrefix(meta.StorageKey, "media:"):
			if id := strings.SplitN(strings.TrimPrefix(meta.StorageKey, "media:"), ":", 2)[0]; id != "" {
				media[id] = true
			}
		}
	}
	return media, public, mutedOrigins, nil
}
