package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strings"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

const (
	canvasShareAll        = "all"
	canvasShareDropFailed = "drop_failed"
	canvasShareReadyOnly  = "ready_only"
)

// canvasShareNodeState is the send decision for one node. It is separate from
// task status, which uses some of the same words.
type canvasShareNodeState string

const (
	shareNodeReady   canvasShareNodeState = "ready"
	shareNodeFailed  canvasShareNodeState = "failed"
	shareNodePending canvasShareNodeState = "pending"
	shareNodeBlocked canvasShareNodeState = "blocked"
)

// Image and video tasks use the same status names.
const (
	shareTaskFailed     = model.VideoTaskFailed
	shareTaskPaused     = model.VideoTaskPaused
	shareTaskUncertain  = model.VideoTaskUncertain
	shareTaskSubmitting = model.VideoTaskSubmitting
)

var ErrCanvasSharePreviewChanged = errors.New("节点状态已变化，请重新检查后发送")

type CanvasSharePreview struct {
	Revision       int      `json:"revision"`
	ReadyCount     int      `json:"readyCount"`
	FailedNodeIDs  []string `json:"failedNodeIds"`
	PendingNodeIDs []string `json:"pendingNodeIds"`
	BlockedNodeIDs []string `json:"blockedNodeIds"`
	PreviewToken   string   `json:"previewToken"`
}

type canvasShareNode struct {
	id, kind string
	value    map[string]any
	metadata map[string]any
	state    canvasShareNodeState
}

type canvasSharePlan struct {
	preview  CanvasSharePreview
	document map[string]any
	nodes    []canvasShareNode
	sources  map[string]repository.MediaWithVisibility
}

func PreviewCanvasShare(ctx context.Context, user PortalUser, id string, revision int) (CanvasSharePreview, error) {
	source, err := GetCanvasProject(ctx, user, id)
	if err != nil {
		return CanvasSharePreview{}, err
	}
	if revision != source.Revision {
		return CanvasSharePreview{}, ErrCanvasProjectConflict
	}
	plan, err := planCanvasShare(source, user.UID)
	return plan.preview, err
}

func shareField(metadata map[string]any, field string) string {
	value, _ := metadata[field].(string)
	return strings.TrimSpace(value)
}

func planCanvasShare(source model.CanvasProject, owner string) (canvasSharePlan, error) {
	document, err := decodeCanvasDocument(json.RawMessage(source.Document))
	if err != nil {
		return canvasSharePlan{}, err
	}
	plan := canvasSharePlan{document: document, preview: CanvasSharePreview{
		Revision: source.Revision, FailedNodeIDs: []string{}, PendingNodeIDs: []string{}, BlockedNodeIDs: []string{},
	}}
	var mediaIDs, publicIDs []string
	for _, value := range document["nodes"].([]any) {
		data := value.(map[string]any)
		metadata, _ := data["metadata"].(map[string]any)
		node := canvasShareNode{id: data["id"].(string), kind: data["type"].(string), value: data, metadata: metadata}
		plan.nodes = append(plan.nodes, node)
		if node.kind == "image" || node.kind == "video" {
			if id := shareField(metadata, "mediaId"); id != "" {
				mediaIDs = append(mediaIDs, id)
			} else if id := shareField(metadata, "publicImageId"); node.kind == "image" && id != "" {
				publicIDs = append(publicIDs, id)
			}
		}
	}
	public, err := repository.GetCanvasSharePublicImages(publicIDs)
	if err != nil {
		return canvasSharePlan{}, err
	}
	for _, id := range public {
		mediaIDs = append(mediaIDs, id)
	}
	plan.sources, err = repository.GetMediaWithVisibility(mediaIDs)
	if err != nil {
		return canvasSharePlan{}, err
	}
	for _, kind := range []string{"image", "video"} {
		var ids, clientIDs []string
		for _, node := range plan.nodes {
			if node.kind != kind {
				continue
			}
			if id := shareField(node.metadata, kind+"TaskId"); id != "" {
				ids = append(ids, id)
			}
			if id := shareField(node.metadata, kind+"TaskClientRequestId"); id != "" {
				clientIDs = append(clientIDs, id)
			}
		}
		rows, err := repository.ListCanvasShareTaskStates(owner, kind, ids, clientIDs)
		if err != nil {
			return canvasSharePlan{}, err
		}
		byID, byClientID := map[string]string{}, map[string]string{}
		for _, row := range rows {
			byID[row.ID], byClientID[row.ClientRequestID] = row.Status, row.Status
		}
		for i, node := range plan.nodes {
			if node.kind != kind {
				continue
			}
			status := byID[shareField(node.metadata, kind+"TaskId")]
			if status == "" {
				status = byClientID[shareField(node.metadata, kind+"TaskClientRequestId")]
			}
			plan.nodes[i].state = plan.classify(node, owner, public, status)
		}
	}
	plan.repairBatchRoots()
	for _, node := range plan.nodes {
		switch node.state {
		case shareNodeFailed:
			plan.preview.FailedNodeIDs = append(plan.preview.FailedNodeIDs, node.id)
		case shareNodePending:
			plan.preview.PendingNodeIDs = append(plan.preview.PendingNodeIDs, node.id)
		case shareNodeBlocked:
			plan.preview.BlockedNodeIDs = append(plan.preview.BlockedNodeIDs, node.id)
		default:
			plan.preview.ReadyCount++
		}
	}
	// Task state may change even when the saved revision has not changed.
	encoded, err := json.Marshal(plan.preview)
	if err != nil {
		return canvasSharePlan{}, err
	}
	sum := sha256.Sum256(append([]byte(source.OwnerUID+"\x00"+source.ID+"\x00"), encoded...))
	plan.preview.PreviewToken = hex.EncodeToString(sum[:])
	return plan, nil
}

func (plan canvasSharePlan) classify(node canvasShareNode, owner string, public map[string]string, taskStatus string) canvasShareNodeState {
	metadata := node.metadata
	mediaID := shareField(metadata, "mediaId")
	if mediaID == "" && node.kind == "image" {
		mediaID = public[shareField(metadata, "publicImageId")]
	}
	if mediaID != "" {
		item, found := plan.sources[mediaID]
		if found && item.OwnerUID != owner && !item.Public {
			return shareNodeBlocked
		}
		if !found || item.CleanupStatus == model.MediaCleanupDeleting {
			if taskStatus != "" && taskStatus != shareTaskFailed {
				return shareNodePending
			}
			return shareNodeFailed
		}
		if node.kind == "video" && item.ContentType != "video/mp4" {
			return shareNodeBlocked
		}
		metadata["mediaId"] = mediaID
		return shareNodeReady
	}
	if node.kind == "image" {
		content := shareField(metadata, "content")
		parsed, err := url.Parse(content)
		if err == nil && parsed.Hostname() != "" && parsed.User == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && !isTransientCanvasImageContent(content) {
			return shareNodeReady
		}
		if shareField(metadata, "publicImageId") != "" {
			return shareNodeFailed
		}
	}
	if taskStatus != "" {
		if taskStatus == shareTaskFailed {
			return shareNodeFailed
		}
		// A completed task without a saved media ID can still be adopted by the editor.
		return shareNodePending
	}
	if status := shareField(metadata, node.kind+"TaskStatus"); status == shareTaskPaused || status == shareTaskUncertain || status == shareTaskSubmitting {
		return shareNodePending
	}
	switch shareField(metadata, "localUploadState") {
	case "failed":
		return shareNodeFailed
	case "uploading", "verifying":
		return shareNodePending
	}
	switch shareField(metadata, "status") {
	case "error":
		return shareNodeFailed
	case "loading":
		return shareNodePending
	}
	if shareField(metadata, node.kind+"TaskId") != "" || shareField(metadata, node.kind+"TaskClientRequestId") != "" || shareField(metadata, "storageKey") != "" {
		return shareNodePending
	}
	return shareNodeReady
}

func (plan *canvasSharePlan) repairBatchRoots() {
	byID := make(map[string]canvasShareNode, len(plan.nodes))
	for _, node := range plan.nodes {
		byID[node.id] = node
	}
	for i, root := range plan.nodes {
		if root.kind != "image" || root.metadata["isBatchRoot"] != true || root.state == shareNodeBlocked {
			continue
		}
		children, _ := root.metadata["batchChildIds"].([]any)
		var primary canvasShareNode
		for _, value := range children {
			id, _ := value.(string)
			child, ok := byID[id]
			if !ok || child.kind != "image" || child.state != shareNodeReady || (shareField(child.metadata, "mediaId") == "" && shareField(child.metadata, "content") == "") {
				continue
			}
			if primary.id == "" || id == shareField(root.metadata, "primaryImageId") {
				primary = child
			}
		}
		if primary.id == "" || (root.state == shareNodeReady && shareField(root.metadata, "primaryImageId") == root.id) {
			continue
		}
		root.metadata["primaryImageId"] = primary.id
		for _, field := range []string{"mediaId", "publicImageId", "storageKey", "content", "naturalWidth", "naturalHeight", "bytes", "mimeType"} {
			delete(root.metadata, field)
			if value, ok := primary.metadata[field]; ok {
				root.metadata[field] = value
			}
		}
		plan.nodes[i].state = shareNodeReady
	}
}

func (plan canvasSharePlan) prepare(mode string) ([]string, map[string]model.Media, error) {
	if len(plan.preview.BlockedNodeIDs) != 0 {
		return nil, nil, canvasProjectValidationError{message: "画布包含无权分享或不支持的素材"}
	}
	if mode != canvasShareReadyOnly && len(plan.preview.PendingNodeIDs) != 0 {
		for _, node := range plan.nodes {
			if node.state == shareNodePending && node.kind == "video" {
				return nil, nil, canvasProjectValidationError{message: "请先完成视频上传或生成，再分享画布"}
			}
		}
		return nil, nil, canvasProjectValidationError{message: "画布仍有节点在处理中，请重新检查"}
	}
	if mode == canvasShareAll && len(plan.preview.FailedNodeIDs) != 0 {
		return nil, nil, canvasProjectValidationError{message: "画布包含失败节点，请清理后发送"}
	}
	dropped := map[string]bool{}
	for _, id := range plan.preview.FailedNodeIDs {
		dropped[id] = true
	}
	for _, id := range plan.preview.PendingNodeIDs {
		dropped[id] = true
	}
	if len(dropped) != 0 && plan.preview.ReadyCount == 0 {
		return nil, nil, canvasProjectValidationError{message: "画布没有可发送的节点"}
	}
	media := make(map[string]model.Media)
	kept := make([]any, 0, len(plan.nodes))
	usedMasks := map[string]bool{}
	for _, node := range plan.nodes {
		if dropped[node.id] {
			continue
		}
		if id := shareField(node.metadata, "mediaId"); (node.kind == "image" || node.kind == "video") && id != "" {
			media[id] = plan.sources[id].Media
		}
		if dropped[shareField(node.metadata, "sourceNodeId")] {
			for _, field := range []string{"sourceNodeId", "maskId", "imageMask", "referenceMasks"} {
				delete(node.metadata, field)
			}
		}
		if dropped[shareField(node.metadata, "batchRootId")] {
			delete(node.metadata, "batchRootId")
		}
		for _, field := range []string{"batchChildIds", "inputOrder"} {
			if values, ok := node.metadata[field].([]any); ok {
				keptIDs := make([]any, 0, len(values))
				for _, value := range values {
					id, _ := value.(string)
					if !dropped[id] {
						keptIDs = append(keptIDs, value)
					}
				}
				node.metadata[field] = keptIDs
			}
		}
		if dropped[shareField(node.metadata, "primaryImageId")] {
			delete(node.metadata, "primaryImageId")
		}
		if values, ok := node.metadata["references"].([]any); ok && len(dropped) != 0 {
			refs, masks := make([]any, 0, len(values)), make([]any, 0, len(values))
			originalMasks, hasMasks := node.metadata["referenceMasks"].([]any)
			for i, value := range values {
				id, _ := value.(string)
				if dropped[id] {
					continue
				}
				refs = append(refs, value)
				if i < len(originalMasks) {
					masks = append(masks, originalMasks[i])
				}
			}
			node.metadata["references"] = refs
			if hasMasks {
				node.metadata["referenceMasks"] = masks
			}
		}
		usedMasks[shareField(node.metadata, "maskId")] = true
		kept = append(kept, node.value)
	}
	plan.document["nodes"] = kept
	if len(dropped) != 0 {
		connections := make([]any, 0)
		for _, value := range plan.document["connections"].([]any) {
			link := value.(map[string]any)
			if !dropped[shareField(link, "fromNodeId")] && !dropped[shareField(link, "toNodeId")] {
				connections = append(connections, value)
			}
		}
		plan.document["connections"] = connections
		if masks, ok := plan.document["maskResources"].(map[string]any); ok {
			for id := range masks {
				if !usedMasks[id] {
					delete(masks, id)
				}
			}
		}
	}
	ids := make([]string, 0, len(media))
	for id := range media {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids, media, nil
}
