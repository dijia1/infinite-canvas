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
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

const maxCanvasShareRecipients = 50

const (
	canvasShareDelivered      = "shared"
	canvasShareDeliveryFailed = "failed"
)
const canvasShareTimeout = 105 * time.Second

type CanvasShareInput struct {
	Revision          int      `json:"revision"`
	RecipientUserUIDs []string `json:"recipientUserUids"`
	Mode              string   `json:"mode"`
	PreviewToken      string   `json:"previewToken"`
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
	reuseFiles := config.Cfg.CanvasShareReuseFilesEnabled
	var sharedSources []model.Media
	var sharedSourceErr error
	defer func() {
		failed := 0
		for _, delivery := range result.Deliveries {
			if delivery.Status == canvasShareDeliveryFailed {
				failed++
			}
		}
		status := "completed"
		if err != nil {
			status = "rejected"
		} else if failed > 0 {
			status = "delivery_failed"
		}
		log.Printf("canvas_share status=%s reuse_files=%t recipients=%d media=%d delivered_new=%d failed=%d total_ms=%d lookup_ms=%d source_verify_ms=%d media_copy_ms=%d slowest_media_copy_ms=%d project_write_ms=%d",
			status, reuseFiles, len(input.RecipientUserUIDs), len(transfer.sources), transfer.newDeliveries, failed,
			time.Since(started).Milliseconds(), transfer.lookup.Milliseconds(), transfer.verify.Milliseconds(), transfer.copy.Milliseconds(), transfer.slowestCopy.Milliseconds(), transfer.write.Milliseconds())
	}()
	if strings.TrimSpace(user.UID) == "" {
		return CanvasShareResult{}, canvasProjectValidationError{message: "未经过 Portal Gateway 身份验证"}
	}
	if input.Revision < 1 {
		return CanvasShareResult{}, ErrCanvasProjectConflict
	}
	if input.Mode == "" {
		input.Mode = canvasShareAll
	}
	switch input.Mode {
	case canvasShareAll, canvasShareDropFailed, canvasShareReadyOnly:
	default:
		return CanvasShareResult{}, canvasProjectValidationError{message: "发送方式无效"}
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
	plan, err := planCanvasShare(source, user.UID)
	if err != nil {
		return CanvasShareResult{}, err
	}
	if (input.Mode != canvasShareAll || input.PreviewToken != "") && input.PreviewToken != plan.preview.PreviewToken {
		return CanvasShareResult{}, ErrCanvasSharePreviewChanged
	}
	mediaIDs, sources, err := plan.prepare(input.Mode)
	transfer.sources = sources
	transfer.lookup = time.Since(started)
	if err != nil {
		return CanvasShareResult{}, err
	}
	result = CanvasShareResult{Deliveries: make([]CanvasShareDelivery, 0, len(recipients))}
	for _, recipient := range recipients {
		if ctx.Err() != nil {
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, Status: canvasShareDeliveryFailed, Message: "分享等待超时，请重试检查原分享结果"})
			continue
		}
		projectID := canvasShareProjectID(source.ID, source.Revision, recipient.UserUID)
		if input.Mode != canvasShareAll {
			projectID = canvasShareProjectID(source.ID, source.Revision, recipient.UserUID, input.Mode, input.PreviewToken)
		}
		if existing, found, err := repository.GetCanvasProject(recipient.UserUID, projectID); err != nil {
			return CanvasShareResult{}, err
		} else if found {
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, ProjectID: existing.ID, Status: canvasShareDelivered})
			continue
		}
		if transfer.store == nil {
			transfer.store, err = newImageStore()
			if err != nil {
				return CanvasShareResult{}, err
			}
			if reuseFiles {
				sharedSources, sharedSourceErr = transfer.verifySharedSources(ctx, mediaIDs)
			}
		}
		var project model.CanvasProject
		var err error
		if reuseFiles {
			err = sharedSourceErr
			if err == nil {
				project, err = transfer.reuseProject(ctx, source, plan.document, sharedSources, recipient, projectID, user)
			}
		} else {
			project, err = transfer.copyProject(ctx, source, plan.document, mediaIDs, recipient, projectID, user)
		}
		if err != nil {
			message := "分享失败，请稍后重试"
			if ctx.Err() != nil {
				message = "分享等待超时，请重试检查原分享结果"
			}
			log.Printf("canvas share failed project_id=%s recipient_uid=%s category=%s", source.ID, recipient.UserUID, TaskErrorCategory(err))
			result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, Status: canvasShareDeliveryFailed, Message: message})
			continue
		}
		result.Deliveries = append(result.Deliveries, CanvasShareDelivery{RecipientUserUID: recipient.UserUID, ProjectID: project.ID, Status: canvasShareDelivered})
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

func (transfer *canvasShareTransfer) copyProject(ctx context.Context, source model.CanvasProject, document map[string]any, mediaIDsInOrder []string, recipient model.PortalMember, projectID string, sender PortalUser) (model.CanvasProject, error) {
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
	item, err := buildCanvasShareProject(source, document, mediaIDs, recipient.UserUID, projectID, sender)
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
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

func (transfer *canvasShareTransfer) verifySharedSources(ctx context.Context, mediaIDs []string) ([]model.Media, error) {
	sources := make([]model.Media, 0, len(mediaIDs))
	_, versioned := transfer.store.(mediaVersionStore)
	for _, id := range mediaIDs {
		source, err := transfer.verifiedSource(ctx, id)
		if err != nil {
			return nil, err
		}
		if source.Bytes <= 0 || source.Bytes > mediaSizeLimit(source.ContentType) {
			return nil, errors.New("分享素材大小无效")
		}
		if !versioned {
			// Local storage has no object versions. Opening the file checks it
			// exists without reading its contents, including large videos.
			started := time.Now()
			file, err := transfer.store.Get(ctx, source.ObjectKey)
			if err == nil {
				err = file.Close()
			}
			transfer.verify += time.Since(started)
			if err != nil {
				return nil, err
			}
		}
		sources = append(sources, source)
	}
	return sources, nil
}

func (transfer *canvasShareTransfer) reuseProject(ctx context.Context, source model.CanvasProject, document map[string]any, sources []model.Media, recipient model.PortalMember, projectID string, sender PortalUser) (model.CanvasProject, error) {
	replacements := make(map[string]string, len(sources))
	links := make([]repository.CanvasShareMediaLink, 0, len(sources))
	for _, item := range sources {
		id := newID("media")
		replacements[item.ID] = id
		links = append(links, repository.CanvasShareMediaLink{Source: item, RecipientID: id})
	}
	project, err := buildCanvasShareProject(source, document, replacements, recipient.UserUID, projectID, sender)
	if err != nil {
		return model.CanvasProject{}, err
	}
	started := time.Now()
	created, inserted, err := repository.CreateCanvasProjectWithSharedMedia(ctx, project, sender.UID, links)
	transfer.write += time.Since(started)
	if inserted {
		transfer.newDeliveries++
	}
	return created, err
}

func buildCanvasShareProject(source model.CanvasProject, document map[string]any, replacements map[string]string, recipientUID, projectID string, sender PortalUser) (model.CanvasProject, error) {
	targetDocument, err := cloneCanvasShareDocument(document)
	if err != nil {
		return model.CanvasProject{}, err
	}
	if err := rewriteCanvasShareMedia(targetDocument, replacements); err != nil {
		return model.CanvasProject{}, err
	}
	encoded, err := json.Marshal(targetDocument)
	if err != nil {
		return model.CanvasProject{}, err
	}
	encoded, err = sanitizeCanvasDocumentAgainstBaseline(encoded, json.RawMessage(source.Document))
	if err != nil {
		return model.CanvasProject{}, err
	}
	timestamp := now()
	return model.CanvasProject{
		ID: projectID, OwnerUID: recipientUID, Title: canvasShareTitle(source.Title, PortalDisplayName(sender)),
		Document: model.CanvasProjectDocument(encoded), Revision: 1, CreatedAt: timestamp, UpdatedAt: timestamp,
	}, nil
}

func (transfer *canvasShareTransfer) verifiedSource(ctx context.Context, id string) (model.Media, error) {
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
		// Each recipient gets the same verified version. The physical-copy
		// path also checks the version and ETag at OSS when copying.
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
	source, err := transfer.verifiedSource(ctx, sourceID)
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
	receivedFromShare := true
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
		item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ReceivedFromShare: &receivedFromShare, ObjectKey: privateImageObjectKey(recipientUID, model.MediaSourceUpload, extension, time.Now()), ContentType: source.ContentType, Bytes: source.Bytes, Width: source.Width, Height: source.Height, Duration: source.Duration, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiry}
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
		item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ReceivedFromShare: &receivedFromShare, ObjectKey: key, ContentType: source.ContentType, Bytes: metadata.Bytes, Width: source.Width, Height: source.Height, Duration: source.Duration, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiresAt}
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
	item := model.Media{ID: newID("media"), OwnerUID: recipientUID, Source: model.MediaSourceUpload, ReceivedFromShare: &receivedFromShare, ObjectKey: key, ContentType: source.ContentType, Bytes: int64(len(data)), Width: source.Width, Height: source.Height, Filename: source.Filename, Title: source.Title, CreatedAt: now(), ExpiresAt: &expiresAt}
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
		sourceID := shareField(metadata, "mediaId")
		if sourceID != "" {
			targetID, ok := replacements[sourceID]
			if !ok {
				return errors.New("分享素材引用无效")
			}
			metadata["mediaId"] = targetID
			if node["type"] == "image" {
				metadata["storageKey"] = "media:" + targetID + ":v1:original"
			}
		}
		for key := range metadata {
			if strings.HasPrefix(key, "videoTask") || strings.HasPrefix(key, "imageTask") || strings.HasPrefix(key, "localUpload") {
				delete(metadata, key)
			}
		}
		if node["type"] == "video" {
			for _, key := range []string{"storageKey", "content", "url", "previewUrl", "thumbnailUrl", "coverUrl", "access", "videoOriginalMediaId", "videoMutedMediaId", "videoMuteRequestId", "sourceDraftTaskId"} {
				delete(metadata, key)
			}
		}
		if sourceID != "" || shareField(metadata, "content") != "" {
			metadata["status"] = "success"
		}
		delete(metadata, "errorDetails")
		delete(metadata, "mediaExpiresAt")
		delete(metadata, "publicImageId")
		delete(metadata, "assetId")
	}
	return nil
}

func canvasShareProjectID(sourceID string, revision int, recipientUID string, options ...string) string {
	parts := append([]string{sourceID, fmt.Sprint(revision), recipientUID}, options...)
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "share-" + hex.EncodeToString(sum[:16])
}

func canvasShareTitle(title, sender string) string {
	value := strings.TrimSpace(title) + "（来自 " + strings.TrimSpace(sender) + "）"
	if len([]rune(value)) <= 128 {
		return value
	}
	return string([]rune(value)[:128])
}
