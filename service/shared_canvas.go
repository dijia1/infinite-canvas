package service

import (
	"encoding/json"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"gorm.io/gorm"
)

func ListSharedCanvases(user PortalUser) ([]model.SharedCanvasSummary, error) {
	return repository.ListSharedCanvases(user.UID)
}

func GetSharedCanvas(scope repository.CanvasScope) (model.CanvasProject, error) {
	var project model.CanvasProject
	_, err := repository.ReadSharedCanvas(scope, &project)
	return project, err
}

func SharedCanvasRevision(scope repository.CanvasScope) (repository.SharedCanvasState, error) {
	state, err := repository.ReadSharedCanvas(scope, nil)
	state.MaterialFavoritesEnabled = config.Cfg.CanvasMaterialFavoritesEnabled
	return state, err
}

func SetCanvasShared(scope repository.CanvasScope, value bool) error {
	return repository.UpdateSharedCanvas(scope, value)
}

func ListSharedCanvasViewers(scope repository.CanvasScope) ([]CanvasShareRecipient, error) {
	items, err := repository.ListSharedCanvasViewers(scope)
	if err != nil {
		return nil, err
	}
	result := make([]CanvasShareRecipient, 0, len(items))
	for _, item := range items {
		result = append(result, CanvasShareRecipient{UserUID: item.UserUID, DisplayName: item.DisplayName, Roles: append([]string{}, item.Roles...)})
	}
	return result, nil
}

func InviteSharedCanvasViewers(scope repository.CanvasScope, uids []string) error {
	if !scope.IsOwner() {
		return gorm.ErrRecordNotFound
	}
	members, err := normalizeCanvasShareRecipients(scope.ActorUID, uids)
	if err != nil {
		return err
	}
	valid := make([]string, 0, len(members))
	for _, member := range members {
		valid = append(valid, member.UserUID)
	}
	return repository.UpdateSharedCanvasViewers(scope, valid, "")
}

func RemoveSharedCanvasViewer(scope repository.CanvasScope, uid string) error {
	return repository.UpdateSharedCanvasViewers(scope, nil, uid)
}

// A shared viewer resolves each current media reference on demand. Strip
// expiring or embedded URLs for these nodes from the shared document.
func SharedCanvasDocument(scope repository.CanvasScope) (model.CanvasProject, error) {
	project, err := GetSharedCanvas(scope)
	if err != nil || scope.IsOwner() {
		return project, err
	}
	var document map[string]json.RawMessage
	if err := json.Unmarshal(project.Document, &document); err != nil {
		return project, err
	}
	var nodes []map[string]json.RawMessage
	if err := json.Unmarshal(document["nodes"], &nodes); err != nil {
		return project, err
	}
	for _, node := range nodes {
		var kind string
		_ = json.Unmarshal(node["type"], &kind)
		if kind != "image" && kind != "video" {
			continue
		}
		var metadata map[string]json.RawMessage
		_ = json.Unmarshal(node["metadata"], &metadata)
		// Keep the graph and its saved task status. The scoped media endpoint
		// supplies URLs; original personal-media endpoints are owner-only.
		for _, key := range []string{"url", "imageUrl", "videoUrl", "previewUrl", "posterUrl", "downloadUrl", "sourceUrl", "thumbnailUrl", "coverUrl", "access"} {
			delete(metadata, key)
		}
		if metadata["mediaId"] != nil || metadata["publicImageId"] != nil || metadata["storageKey"] != nil {
			delete(metadata, "content")
		}
		node["metadata"], err = json.Marshal(metadata)
		if err != nil {
			return project, err
		}
	}
	document["nodes"], err = json.Marshal(nodes)
	if err != nil {
		return project, err
	}
	project.Document, err = json.Marshal(document)
	return project, err
}
