package repository

import (
	"context"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type CanvasShareMediaLink struct {
	Source      model.Media
	RecipientID string
}

// CreateCanvasProjectWithSharedMedia publishes the recipient's independent
// media records and document together. A repeated delivery creates neither.
func CreateCanvasProjectWithSharedMedia(ctx context.Context, project model.CanvasProject, senderUID string, links []CanvasShareMediaLink) (model.CanvasProject, bool, error) {
	if len(links) == 0 {
		return CreateCanvasProject(project, ctx)
	}
	return createCanvasProject(project, func(tx *gorm.DB) error {
		return insertCanvasShareMedia(tx, project, senderUID, links)
	}, ctx)
}

func insertCanvasShareMedia(tx *gorm.DB, project model.CanvasProject, senderUID string, links []CanvasShareMediaLink) error {
	keys := make([]string, 0, len(links))
	ids := make([]string, 0, len(links))
	for _, link := range links {
		keys = append(keys, link.Source.ObjectKey)
		ids = append(ids, link.Source.ID)
	}

	// A later deletion must see the new references, and an earlier claim
	// must prevent us from creating a new reference to a disappearing file.
	if err := lockMediaObjectKeys(tx, keys...); err != nil {
		return err
	}
	current, err := getMediaWithVisibility(tx.Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "media"}}), ids)
	if err != nil {
		return err
	}

	receivedFromShare := true
	items := make([]model.Media, 0, len(links))
	audit := make([]model.OperationLog, 0, len(links))
	for _, link := range links {
		verified := link.Source
		source, found := current[verified.ID]
		if !found || source.CleanupStatus != model.MediaCleanupActive ||
			(source.OwnerUID != senderUID && !source.Public) ||
			source.ObjectKey == "" || source.ObjectKey != verified.ObjectKey ||
			source.ObjectVersionID != verified.ObjectVersionID || source.ObjectETag != verified.ObjectETag {
			return ErrCanvasMediaUnavailable
		}
		item := model.Media{
			ID: link.RecipientID, OwnerUID: project.OwnerUID,
			Source: model.MediaSourceUpload, ReceivedFromShare: &receivedFromShare,
			ObjectKey: source.ObjectKey, ObjectVersionID: source.ObjectVersionID, ObjectETag: source.ObjectETag,
			ContentType: source.ContentType, Bytes: source.Bytes, Width: source.Width, Height: source.Height,
			Duration: source.Duration, Filename: source.Filename, Title: source.Title, CreatedAt: project.CreatedAt,
		}
		items = append(items, item)
		audit = append(audit, mediaLifecycleEntry(item, project.OwnerUID, "created", project.ID, "shared_copy_received"))
	}
	// These are references to an existing upload. Keep its reservation intact.
	if err := tx.CreateInBatches(items, 500).Error; err != nil {
		return err
	}
	return tx.CreateInBatches(audit, 500).Error
}
