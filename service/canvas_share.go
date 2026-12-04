package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

const maxCanvasShareRecipients = 50
const canvasShareTimeout = 105 * time.Second

type CanvasShareInput struct {
	Revision          int      `json:"revision"`
	RecipientUserUIDs []string `json:"recipientUserUids"`
}

type CanvasShareDelivery struct {
	RecipientUserUID string `json:"recipientUserUid"`
	ProjectID        string `json:"projectId,omitempty"`
	Status           string `json:"status"`
	Message          string `json:"message,omitempty"`
}

type CanvasShareResult struct {
	Deliveries []CanvasShareDelivery `json:"deliveries"`
}

type CanvasShareRecipient struct {
	UserUID     string   `json:"userUid"`
	DisplayName string   `json:"displayName"`
	Roles       []string `json:"roles"`
}

type CanvasShareRecipientList struct {
	Items []CanvasShareRecipient `json:"items"`
	Total int                    `json:"total"`
}

type canvasShareTransfer struct {
	store         imageStore
	sources       map[string]model.Media
	verified      map[string]model.Media
	lookup        time.Duration
	verify        time.Duration
	copy          time.Duration
	slowestCopy   time.Duration
	write         time.Duration
	newDeliveries int
}

func ListCanvasShareRecipients(senderUID string, query model.PortalMemberQuery) (CanvasShareRecipientList, error) {
	items, total, err := repository.ListCanvasShareRecipients(strings.TrimSpace(senderUID), query)
	if err != nil {
		return CanvasShareRecipientList{}, err
	}
	result := CanvasShareRecipientList{Items: make([]CanvasShareRecipient, 0, len(items)), Total: int(total)}
	for _, item := range items {
		roles := item.Roles
		if roles == nil {
			roles = []string{}
		}
		result.Items = append(result.Items, CanvasShareRecipient{UserUID: item.UserUID, DisplayName: item.DisplayName, Roles: roles})
	}
	return result, nil
}

func ShareCanvasProject(ctx context.Context, user PortalUser, sourceID string, input CanvasShareInput) (result CanvasShareResult, err error) {
	ctx, cancel := context.WithTimeout(ctx, canvasShareTimeout)
	defer cancel()
	started := time.Now()
	var transfer canvasShareTransfer
	defer func() {
		failed := 0
		for _, delivery := range result.Deliveries {
			if delivery.Status == "failed" {
				failed++
			}
		}
		status := "completed"
		if err != nil {
			status = "rejected"
		} else if failed > 0 {
			status = "delivery_failed"
		}
		log.Printf("canvas_share status=%s recipients=%d media=%d delivered_new=%d failed=%d total_ms=%d lookup_ms=%d source_verify_ms=%d media_copy_ms=%d slowest_media_copy_ms=%d project_write_ms=%d",
			status, len(input.RecipientUserUIDs), len(transfer.sources), transfer.newDeliveries, failed,
			time.Since(started).Milliseconds(), transfer.lookup.Milliseconds(), transfer.verify.Milliseconds(), transfer.copy.Milliseconds(), transfer.slowestCopy.Milliseconds(), transfer.write.Milliseconds())
	}()
	if strings.TrimSpace(user.UID) == "" {
		return CanvasShareResult{}, canvasProjectValidationError{message: "未经过 Portal Gateway 身份验证"}
	}
	if input.Revision < 1 {
		return CanvasShareResult{}, ErrCanvasProjectConflict
	}
	recipients, err := normalizeCanvasShareRecipients(user.UID, input.RecipientUserUIDs)
	if err != nil {
		return CanvasShareResult{}, err
	}
	source, err := GetCanvasProject(ctx, user, sourceID)
	if err != nil {
		return CanvasShareResult{}, err
	}
	if source.Revision != input.Revision {
		return CanvasShareResult{}, ErrCanvasProjectConflict
	}
	document, mediaIDs, err := canvasShareDocument(source.Document)
	if err != nil {
		return CanvasShareResult{}, err
	}
	transfer.sources, err = canvasShareSourceMedia(user, mediaIDs)
	transfer.lookup = time.Since(started)
	if err != nil {
		return CanvasShareResult{}, err
	}
	result = CanvasShareResult{Deliveries: make([]CanvasShareDelivery, 0, len(recipients))}
	for _, recipient := range recipients {
		if ctx.Err() != nil {
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, Status: "failed", Message: "分享等待超时，请重试检查原分享结果"})
			continue
		}
		projectID := canvasShareProjectID(source.ID, source.Revision, recipient.UserUID)
		if existing, found, err := repository.GetCanvasProject(recipient.UserUID, projectID); err != nil {
			return CanvasShareResult{}, err
		} else if found {
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, ProjectID: existing.ID, Status: "shared"})
			continue
		}
		if transfer.store == nil {
			transfer.store, err = newImageStore()
			if err != nil {
				return CanvasShareResult{}, err
			}
		}
		project, err := transfer.copyProject(ctx, source, document, mediaIDs, recipient, projectID, user)
		if err != nil {
			message := "分享失败，请稍后重试"
			if ctx.Err() != nil {
				message = "分享等待超时，请重试检查原分享结果"
			}
			log.Printf("canvas share failed project_id=%s recipient_uid=%s category=%s", source.ID, recipient.UserUID, TaskErrorCategory(err))
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, Status: "failed", Message: message})
			continue
		}
		result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, ProjectID: project.ID, Status: "shared"})
	}
	return result, nil
}

func normalizeCanvasShareRecipients(senderUID string, values []string) ([]model.PortalMember, error) {
	if len(values) == 0 || len(values) > maxCanvasShareRecipients {
		return nil, canvasProjectValidationError{message: "分享成员数量应为 1-50 人"}
	}
	seen := make(map[string]struct{}, len(values))
	uids := make([]string, 0, len(values))
	for _, value := range values {
		uid := strings.TrimSpace(value)
		if uid == "" || uid == senderUID {
			return nil, canvasProjectValidationError{message: "分享成员无效"}
		}
		if _, ok := seen[uid]; ok {
			return nil, canvasProjectValidationError{message: "分享成员重复"}
		}
		seen[uid] = struct{}{}
		uids = append(uids, uid)
	}
	members, err := repository.GetEnabledPortalMembers(uids)
	if err != nil {
		return nil, err
	}
	items := make([]model.PortalMember, 0, len(uids))
	for _, uid := range uids {
		member, found := members[uid]
		if !found {
			return nil, canvasProjectValidationError{message: "分享成员不可用"}
		}
		items = append(items, member)
	}
	return items, nil
}

func canvasShareDocument(raw model.CanvasProjectDocument) (map[string]any, []string, error) {
	var document map[string]any
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, nil, errors.New("画布内容格式无效")
	}
	nodes, _ := document["nodes"].([]any)
	mediaSet := make(map[string]struct{})
	for _, item := range nodes {
		node, _ := item.(map[string]any)
		typeName, _ := node["type"].(string)
		if typeName != "image" && typeName != "video" {
			continue
		}
		metadata, _ := node["metadata"].(map[string]any)
		mediaID, _ := metadata["mediaId"].(string)
		if pending, _ := metadata["videoMuteRequestId"].(string); typeName == "video" && pending != "" {
			return nil, nil, canvasProjectValidationError{message: "请等待视频静音完成后再分享"}
		}
		if typeName == "video" && (strings.TrimSpace(mediaID) == "" || metadata["status"] == "loading") {
			return nil, nil, canvasProjectValidationError{message: "请先完成视频上传或生成，再分享画布"}
		}
		if strings.TrimSpace(mediaID) == "" {
			return nil, nil, canvasProjectValidationError{message: "画布包含无法复制的图片"}
		}
		mediaSet[mediaID] = struct{}{}
	}
	mediaIDs := make([]string, 0, len(mediaSet))
	for id := range mediaSet {
		mediaIDs = append(mediaIDs, id)
	}
	sort.Strings(mediaIDs)
	return document, mediaIDs, nil
}

func canvasShareSourceMedia(user PortalUser, ids []string) (map[string]model.Media, error) {
	rows, err := repository.GetCanvasShareMedia(ids)
	if err != nil {
		return nil, err
	}
	items := make(map[string]model.Media, len(ids))
	for _, id := range ids {
		item, found := rows[id]
		if !found || item.CleanupStatus == model.MediaCleanupDeleting {
			return nil, canvasProjectValidationError{message: "画布素材不存在"}
		}
		if item.OwnerUID != user.UID && !item.Public {
			return nil, canvasProjectValidationError{message: "画布包含无权分享的素材"}
		}
		items[id] = item.Media
	}
	return items, nil
}

func (transfer *canvasShareTransfer) copyProject(ctx context.Context, source model.CanvasProject, document map[string]any, mediaIDsInOrder []string, recipient model.PortalMember, projectID string, sender PortalUser) (model.CanvasProject, error) {
	targetDocument, err := cloneCanvasShareDocument(document)
	if err != nil {
		return model.CanvasProject{}, err
	}
	mediaIDs := make(map[string]string, len(mediaIDsInOrder))
	created := make([]model.Media, 0, len(mediaIDsInOrder))
	store := transfer.store
	for _, sourceID := range mediaIDsInOrder {
		copied, err := transfer.copyMedia(ctx, sourceID, recipient.UserUID)
		if err != nil {
			cleanupCanvasShareMedia(ctx, store, created)
			return model.CanvasProject{}, err
		}
		created = append(created, copied)
		mediaIDs[sourceID] = copied.ID
	}
	if err := rewriteCanvasShareMedia(targetDocument, mediaIDs); err != nil {
		cleanupCanvasShareMedia(ctx, store, created)
		return model.CanvasProject{}, err
	}
	encoded, err := json.Marshal(targetDocument)
	if err != nil {
		cleanupCanvasShareMedia(ctx, store, created)
		return model.CanvasProject{}, err
	}
	encoded, err = sanitizeCanvasDocumentAgainstBaseline(encoded, json.RawMessage(source.Document))
	if err != nil {
		cleanupCanvasShareMedia(ctx, store, created)
		return model.CanvasProject{}, err
	}
	item := model.CanvasProject{ID: projectID, OwnerUID: recipient.UserUID, Title: canvasShareTitle(source.Title, PortalDisplayName(sender)), Document: model.CanvasProjectDocument(encoded), Revision: 1, CreatedAt: now(), UpdatedAt: now()}
	if err := ctx.Err(); err != nil {
		cleanupCanvasShareMedia(ctx, store, created)
		return model.CanvasProject{}, err
	}
	started := time.Now()
	createdProject, inserted, err := repository.CreateCanvasProject(item, ctx)
	transfer.write += time.Since(started)
	if err != nil {
		// A commit response can be lost. Keep tracked copies until the retention worker
		// checks persisted references, rather than deleting a possibly published result.
		return model.CanvasProject{}, err
	}
	if !inserted {
		cleanupCanvasShareMedia(ctx, store, created)
		return createdProject, nil
	}
	transfer.newDeliveries++
	return createdProject, nil
}

func (transfer *canvasShareTransfer) sourceForCopy(ctx context.Context, id string) (model.Media, error) {
	if verified, ok := transfer.verified[id]; ok {
		return verified, nil
	}
	source := transfer.sources[id]
	if versioned, ok := transfer.store.(mediaVersionStore); ok {
		started := time.Now()
		verified, err := bindMediaVersion(ctx, versioned, source)
		transfer.verify += time.Since(started)
		if err != nil {
			return model.Media{}, err
		}
		// Each recipient copies the same pinned source version. CopyVersion still
		// checks that version and its ETag at OSS when making the copy.
		if transfer.verified == nil {
			transfer.verified = make(map[string]model.Media, len(transfer.sources))
		}
		transfer.verified[id] = verified
		return verified, nil
	}
	return source, nil
}

func cloneCanvasShareDocument(source map[string]any) (map[string]any, error) {
	encoded, err := json.Marshal(source)
	if err != nil {
		return nil, err
	}
	var target map[string]any
	if err := json.Unmarshal(encoded, &target); err != nil {
		return nil, err
	}
	return target, nil
}

func (transfer *canvasShareTransfer) copyMedia(ctx context.Context, sourceID string, recipientUID string) (model.Media, error) {
	if err := ctx.Err(); err != nil {
		return model.Media{}, err
	}
	source, err := transfer.sourceForCopy(ctx, sourceID)
	if err != nil {
		return model.Media{}, err
	}
	started := time.Now()
	defer func() {
		elapsed := time.Since(started)
		transfer.copy += elapsed
		transfer.slowestCopy = max(transfer.slowestCopy, elapsed)
	}()
	store := transfer.store
	if versioned, ok := store.(mediaVersionStore); ok {
		if source.Bytes <= 0 || source.Bytes > mediaSizeLimit(source.ContentType) {
			return model.Media{}, errors.New("分享素材大小无效")
		}
		if strings.HasPrefix(source.ContentType, "video/") && source.ContentType != "video/mp4" {
			return model.Media{}, errors.New("仅支持分享 MP4 视频")
		}
		extension := strings.TrimPrefix(filepath.Ext(source.ObjectKey), ".")
		if extension == "" {
			extension = strings.TrimPrefix(filepath.Ext(source.Filename), ".")
		}
		if extension == "" {
			return model.Media{}, errors.New("分享素材格式无效")
		}
		expiry := time.Now().Add(24 * time.Hour)
		item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ObjectKey: privateImageObjectKey(recipientUID, model.MediaSourceUpload, extension, time.Now()), ContentType: source.ContentType, Bytes: source.Bytes, Width: source.Width, Height: source.Height, Duration: source.Duration, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiry}
		if _, err := repository.SaveMedia(item, ctx); err != nil {
			return model.Media{}, err
		}
		metadata, err := versioned.CopyVersion(ctx, source.ObjectKey, source.ObjectVersionID, source.ObjectETag, item.ObjectKey)
		if err != nil {
			return model.Media{}, err
		}
		return persistMediaCopyIdentity(ctx, item, metadata)
	}
	// Unpublished copies remain eligible for the existing media cleanup worker after a crash.
	expiresAt := time.Now().Add(24 * time.Hour)
	if strings.HasPrefix(source.ContentType, "video/") {
		if source.ContentType != "video/mp4" {
			return model.Media{}, errors.New("仅支持分享 MP4 视频")
		}
		metadata, err := store.Head(ctx, source.ObjectKey)
		if err != nil {
			return model.Media{}, err
		}
		if metadata.Bytes <= 0 || metadata.Bytes > maxVideoBytes {
			return model.Media{}, errors.New("分享视频大小无效，最大 100 MB")
		}
		copier, ok := store.(interface {
			Copy(context.Context, string, string) error
		})
		if !ok {
			return model.Media{}, errors.New("当前存储不支持视频复制")
		}
		key := privateImageObjectKey(recipientUID, model.MediaSourceUpload, "mp4", time.Now())
		item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ObjectKey: key, ContentType: source.ContentType, Bytes: metadata.Bytes, Width: source.Width, Height: source.Height, Duration: source.Duration, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiresAt}
		if _, err := repository.SaveMedia(item, ctx); err != nil {
			return model.Media{}, err
		}
		if err := copier.Copy(ctx, source.ObjectKey, key); err != nil {
			// A timed-out OSS copy may still finish. Retain its expiring record for deferred cleanup.
			return model.Media{}, err
		}
		return item, nil
	}
	file, err := store.Get(ctx, source.ObjectKey)
	if err != nil {
		return model.Media{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxMediaBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxMediaBytes {
		return model.Media{}, errors.New("读取分享图片失败")
	}
	extension := strings.TrimPrefix(filepath.Ext(source.Filename), ".")
	if extension == "" {
		extension = strings.TrimPrefix(filepath.Ext(source.ObjectKey), ".")
	}
	if extension == "" {
		return model.Media{}, errors.New("分享图片格式无效")
	}
	key := privateImageObjectKey(recipientUID, model.MediaSourceUpload, extension, time.Now())
	item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ObjectKey: key, ContentType: source.ContentType, Bytes: int64(len(data)), Width: source.Width, Height: source.Height, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiresAt}
	if _, err := repository.SaveMedia(item, ctx); err != nil {
		return model.Media{}, err
	}
	if err := store.Put(ctx, key, data, source.ContentType); err != nil {
		return model.Media{}, err
	}
	return item, nil
}

func cleanupCanvasShareMedia(ctx context.Context, store imageStore, items []model.Media) {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	for _, item := range items {
		if cleanupCtx.Err() != nil {
			return
		}
		claimed, err := repository.PreparePrivateMediaDeletion(item.ID, item.OwnerUID, time.Now().UTC())
		if err != nil {
			log.Printf("canvas share cleanup claim failed media_id=%s: %v", item.ID, err)
			continue
		}
		deleted, err := deleteClaimedMediaObject(cleanupCtx, store, claimed, time.Now().UTC())
		if err != nil {
			auditMediaFailure(item, "", "delete_failed", "share_cleanup_failed")
			log.Printf("canvas share cleanup deferred media_id=%s: %v", item.ID, err)
			continue
		}
		if !deleted {
			continue
		}
		if _, err := repository.DeleteClaimedCanvasMedia(claimed.ID, claimed.CleanupClaimID); err != nil {
			log.Printf("canvas share cleanup record failed media_id=%s: %v", item.ID, err)
		}
	}
}

func rewriteCanvasShareMedia(document map[string]any, replacements map[string]string) error {
	nodes, _ := document["nodes"].([]any)
	for _, item := range nodes {
		node, _ := item.(map[string]any)
		if node["type"] != "image" && node["type"] != "video" {
			continue
		}
		metadata, _ := node["metadata"].(map[string]any)
		sourceID, _ := metadata["mediaId"].(string)
		targetID, ok := replacements[sourceID]
		if !ok {
			return errors.New("分享图片引用无效")
		}
		metadata["mediaId"] = targetID
		if node["type"] == "video" {
			for key := range metadata {
				if strings.HasPrefix(key, "videoTask") {
					delete(metadata, key)
				}
			}
			for _, key := range []string{"storageKey", "content", "url", "previewUrl", "thumbnailUrl", "coverUrl", "access", "errorDetails", "videoOriginalMediaId", "videoMutedMediaId", "videoMuteRequestId"} {
				delete(metadata, key)
			}
			metadata["status"] = "success"
		} else {
			metadata["storageKey"] = "media:" + targetID + ":v1:original"
		}
		delete(metadata, "mediaExpiresAt")
		delete(metadata, "publicImageId")
		delete(metadata, "assetId")
	}
	return nil
}

func canvasShareProjectID(sourceID string, revision int, recipientUID string) string {
	sum := sha256.Sum256([]byte(sourceID + "\x00" + fmt.Sprint(revision) + "\x00" + recipientUID))
	return "share-" + hex.EncodeToString(sum[:16])
}

func canvasShareTitle(title, sender string) string {
	value := strings.TrimSpace(title) + "（来自 " + strings.TrimSpace(sender) + "）"
	if len([]rune(value)) <= 128 {
		return value
	}
	return string([]rune(value)[:128])
}
