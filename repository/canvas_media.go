package repository

import (
	"errors"
	"sort"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var ErrCanvasMediaUnavailable = errors.New("canvas media is missing or unavailable")

const canvasMediaCleanupDelay = 5 * time.Minute

type canvasMediaChange struct {
	ownerUID                string
	projectID               string
	before, after           map[string]struct{}
	beforeNodes, afterNodes []canvasDocumentNode
	unchanged               map[string]bool
}

func newCanvasMediaChange(ownerUID, projectID string, before, after []byte) (canvasMediaChange, error) {
	change := canvasMediaChange{ownerUID: ownerUID, projectID: projectID, before: make(map[string]struct{})}
	var err error
	if before != nil {
		change.beforeNodes, change.before, err = readCanvasMediaChangeDocument(before)
		if err != nil {
			return change, err
		}
	}
	change.afterNodes, change.after, err = readCanvasMediaChangeDocument(after)
	if err != nil {
		return change, err
	}
	previous := map[string]canvasDocumentNode{}
	for _, node := range change.beforeNodes {
		previous[node.ID] = node
	}
	change.unchanged = map[string]bool{}
	for _, node := range change.afterNodes {
		if node.Type != "image" && node.Type != "video" {
			continue
		}
		id := canvasReferenceString(node, "mediaId")
		if id == "" {
			continue
		}
		old, found := previous[node.ID]
		same := found && node.ID != "" && canvasReferenceString(old, "publicImageId") != "" && sameCanvasImageReference(node, old)
		prior, seen := change.unchanged[id]
		change.unchanged[id] = same && (!seen || prior)
	}
	return change, nil
}

// Call only after all affected canvas rows have been locked/inserted. Cleanup
// takes these same media row locks before checking references and claiming work.
func applyCanvasMediaChanges(tx *gorm.DB, changes []canvasMediaChange) error {
	records, err := lockCanvasMediaRecords(tx, changes)
	if err != nil || records == nil {
		return err
	}
	if err := validateCanvasMediaChanges(changes, records); err != nil {
		return err
	}
	if err := recordCanvasMediaReferenceChanges(tx, changes, records); err != nil {
		return err
	}
	return reconcileCanvasMediaExpiry(tx, changes, records)
}

type canvasMediaRecords struct {
	ordered    []string
	media      map[string]model.Media
	public     map[string]struct{}
	publicByID map[string]model.PublicImage
}

func lockCanvasMediaRecords(tx *gorm.DB, changes []canvasMediaChange) (*canvasMediaRecords, error) {
	ids := make(map[string]struct{})
	for _, change := range changes {
		for id := range change.before {
			ids[id] = struct{}{}
		}
		for id := range change.after {
			ids[id] = struct{}{}
		}
	}
	publicIDs := map[string]bool{}
	for _, change := range changes {
		for _, node := range change.afterNodes {
			if node.Type == "image" {
				if id := canvasReferenceString(node, "publicImageId"); id != "" {
					publicIDs[id] = true
				}
			}
		}
	}
	publicIDList := make([]string, 0, len(publicIDs))
	for id := range publicIDs {
		publicIDList = append(publicIDList, id)
	}
	var namedPublic []model.PublicImage
	if len(publicIDList) > 0 {
		if err := tx.Where("id IN ?", publicIDList).Find(&namedPublic).Error; err != nil {
			return nil, err
		}
		for _, item := range namedPublic {
			ids[item.MediaID] = struct{}{}
		}
	}
	if len(ids) == 0 && len(publicIDs) == 0 {
		return nil, nil
	}
	ordered := make([]string, 0, len(ids))
	for id := range ids {
		ordered = append(ordered, id)
	}
	sort.Strings(ordered)
	var items []model.Media
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id IN ?", ordered).Order("id").Find(&items).Error; err != nil {
		return nil, err
	}
	media := make(map[string]model.Media, len(items))
	for _, item := range items {
		media[item.ID] = item
	}
	var publicItems []model.PublicImage
	if err := tx.Select("media_id").Where("media_id IN ?", ordered).Find(&publicItems).Error; err != nil {
		return nil, err
	}
	public := make(map[string]struct{}, len(publicItems))
	for _, item := range publicItems {
		public[item.MediaID] = struct{}{}
	}
	// Re-read public names after taking their media locks. Deletion may have won
	// between the initial lookup and this lock acquisition.
	namedPublic = nil
	if len(publicIDList) > 0 {
		if err := tx.Where("id IN ?", publicIDList).Find(&namedPublic).Error; err != nil {
			return nil, err
		}
	}
	byPublicID := map[string]model.PublicImage{}
	for _, item := range namedPublic {
		byPublicID[item.ID] = item
	}
	return &canvasMediaRecords{ordered: ordered, media: media, public: public, publicByID: byPublicID}, nil
}

func validateCanvasMediaChanges(changes []canvasMediaChange, records *canvasMediaRecords) error {
	for _, change := range changes {
		previous := map[string]canvasDocumentNode{}
		for _, node := range change.beforeNodes {
			previous[node.ID] = node
		}
		for _, node := range change.afterNodes {
			if node.Type != "image" {
				continue
			}
			publicID := canvasReferenceString(node, "publicImageId")
			if publicID == "" {
				continue
			}
			if private, exists := records.media[canvasReferenceString(node, "mediaId")]; exists && private.OwnerUID == change.ownerUID && private.CleanupStatus == model.MediaCleanupActive {
				continue
			}
			old, existed := previous[node.ID]
			unchanged := existed && node.ID != "" && sameCanvasImageReference(node, old)
			public, found := records.publicByID[publicID]
			item, available := records.media[public.MediaID]
			if !found || !available || item.CleanupStatus != model.MediaCleanupActive {
				if !unchanged {
					return ErrCanvasMediaUnavailable
				}
				continue
			}
			if id := canvasReferenceString(node, "mediaId"); id != "" && id != public.MediaID {
				return ErrCanvasMediaUnavailable
			}
		}
	}
	for _, change := range changes {
		for id := range change.after {
			item, found := records.media[id]
			_, isPublic := records.public[id]
			if !found || item.CleanupStatus != model.MediaCleanupActive || (item.OwnerUID != change.ownerUID && !isPublic) {
				if !change.unchanged[id] {
					return ErrCanvasMediaUnavailable
				}
			}
		}
		for _, node := range change.afterNodes {
			if node.Type != "video" {
				continue
			}
			original := canvasReferenceString(node, "videoOriginalMediaId")
			muted := canvasReferenceString(node, "videoMutedMediaId")
			if original == "" && muted == "" {
				continue
			}
			current := canvasReferenceString(node, "mediaId")
			if original == muted || (current != original && current != muted) {
				return ErrCanvasMediaUnavailable
			}
			for _, id := range []string{original, muted} {
				item := records.media[id]
				if id == "" || item.OwnerUID != change.ownerUID || item.ContentType != "video/mp4" || item.CleanupStatus != model.MediaCleanupActive {
					return ErrCanvasMediaUnavailable
				}
			}
		}
	}
	return nil
}

func recordCanvasMediaReferenceChanges(tx *gorm.DB, changes []canvasMediaChange, records *canvasMediaRecords) error {
	for _, change := range changes {
		for _, id := range records.ordered {
			_, before := change.before[id]
			_, after := change.after[id]
			if before == after {
				continue
			}
			event := "reference_added"
			if before {
				event = "reference_removed"
			}
			item := records.media[id]
			item.ID = id
			if err := recordMediaLifecycle(tx, item, change.ownerUID, event, change.projectID, "canvas_saved"); err != nil {
				return err
			}
		}
	}
	return nil
}

func reconcileCanvasMediaExpiry(tx *gorm.DB, changes []canvasMediaChange, records *canvasMediaRecords) error {
	// Read persisted references once per owner after every canvas write in this
	// transaction, including all actual inserts in an import batch.
	check := mediaReferenceCheck{tx: tx}
	expiresAt := time.Now().UTC().Add(canvasMediaCleanupDelay)
	updates := make(map[string]*time.Time)
	for _, change := range changes {
		for id := range change.after {
			if records.media[id].OwnerUID == change.ownerUID {
				updates[id] = nil
			}
		}
		for id := range change.before {
			if _, retained := change.after[id]; retained {
				continue
			}
			item, exists := records.media[id]
			if !exists || item.OwnerUID != change.ownerUID || item.CleanupStatus != model.MediaCleanupActive {
				continue
			}
			if _, isPublic := records.public[id]; isPublic {
				continue
			}
			if err := check.ownerCanvasHold(item); err != nil {
				if errors.Is(err, errMediaInCanvas) {
					continue
				}
				return err
			}
			held, err := mediaReferencedOutsideCanvasDocuments(tx, id)
			if err != nil {
				return err
			}
			if !held {
				updates[id] = &expiresAt
			}
		}
	}
	for _, id := range records.ordered {
		expiry, changed := updates[id]
		if !changed {
			continue
		}
		item := records.media[id]
		expiry = preserveMaskExpiry(item, expiry)
		if mediaExpiryEqual(item.ExpiresAt, expiry) {
			continue
		}
		if (item.ExpiresAt == nil && expiry != nil) || (item.ExpiresAt != nil && expiry == nil) {
			event, reason := "cleanup_scheduled", "no_saved_canvas_reference"
			if expiry == nil {
				event, reason = "cleanup_cancelled", "canvas_reference_restored"
			}
			item.ExpiresAt = expiry
			if err := recordMediaLifecycle(tx, item, "", event, "", reason); err != nil {
				return err
			}
		}
		if err := tx.Model(&model.Media{}).Where("id = ?", id).Update("expires_at", expiry).Error; err != nil {
			return err
		}
	}
	return nil
}

func canvasMediaReferences(tx *gorm.DB, ownerUID string) (map[string]struct{}, error) {
	rows, err := tx.Model(&model.CanvasProject{}).Select("document").Where("owner_uid = ?", ownerUID).Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	references := make(map[string]struct{})
	for rows.Next() {
		var document []byte
		if err := rows.Scan(&document); err != nil {
			return nil, err
		}
		ids, err := CanvasDocumentMediaIDs(document)
		if err != nil {
			return nil, err
		}
		for id := range ids {
			references[id] = struct{}{}
		}
	}
	return references, rows.Err()
}
