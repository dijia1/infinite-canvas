package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"math"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/google/uuid"
)

const maxMediaBytes = 50 << 20
const maxVideoBytes = 100 << 20
const mediaPreviewProcess = "image/resize,w_320/quality,q_80/format,webp"
const mediaVideoPreviewProcess = "video/snapshot,t_0,f_jpg,w_480"
const mediaUploadIntentTTL = 15 * time.Minute

type MediaAccess struct {
	VideoGeneration *VideoGenerationSource `json:"videoGeneration,omitempty"`
	Duration        float64                `json:"duration"`
	MediaID         string                 `json:"mediaId"`
	URL             string                 `json:"url"`
	PreviewURL      string                 `json:"previewUrl"`
	ExpiresAt       time.Time              `json:"expiresAt"`
	MediaExpiresAt  *time.Time             `json:"mediaExpiresAt,omitempty"`
	ContentType     string                 `json:"contentType"`
	Bytes           int64                  `json:"bytes"`
	Width           int                    `json:"width"`
	Height          int                    `json:"height"`
}

type MediaUploadIntentInput struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Bytes       int64  `json:"bytes"`
	Intent      string `json:"intent"`
}

type MediaUploadCompletionInput struct {
	Duration float64 `json:"duration"`
	Width    int     `json:"width"`
	Height   int     `json:"height"`
}

type MediaUploadIntentView struct {
	Mode      string    `json:"mode"`
	ID        string    `json:"id,omitempty"`
	UploadURL string    `json:"uploadUrl,omitempty"`
	ExpiresAt time.Time `json:"expiresAt,omitempty"`
}

func privateImageObjectKey(userUID string, source model.MediaSource, extension string, now time.Time) string {
	prefix := strings.Trim(strings.TrimSpace(config.Cfg.OSSObjectPrefix), "/")
	if prefix == "" {
		prefix = "images"
	}
	category := "library"
	switch source {
	case model.MediaSourceGenerated:
		category = "generated"
	}
	return fmt.Sprintf("%s/private/%s/%s/%04d/%02d/%s.%s", prefix, category, userUID, now.Year(), now.Month(), uuid.NewString(), extension)
}

func publicImageObjectKey(extension string, now time.Time) string {
	prefix := strings.Trim(strings.TrimSpace(config.Cfg.OSSObjectPrefix), "/")
	if prefix == "" {
		prefix = "images"
	}
	return fmt.Sprintf("%s/public/%04d/%02d/%s.%s", prefix, now.Year(), now.Month(), uuid.NewString(), extension)
}

func canAccessMedia(ctx context.Context, user PortalUser, item model.Media) (bool, error) {
	if item.CleanupStatus == model.MediaCleanupDeleting {
		return false, nil
	}
	if user.UID == item.OwnerUID {
		return true, nil
	}
	permissions, err := ResolveAppPermissions(ctx, user)
	if err != nil {
		return false, err
	}
	return permissions.IsAdmin, nil
}

func SaveUploadedImage(ctx context.Context, user PortalUser, filename, contentType string, data []byte, intent ...string) (MediaAccess, error) {
	source, err := uploadMediaSource(intent)
	if err != nil {
		return MediaAccess{}, err
	}
	return saveImage(ctx, user, source, filename, contentType, data, false)
}

func CreateMediaUploadIntent(ctx context.Context, user PortalUser, input MediaUploadIntentInput) (MediaUploadIntentView, error) {
	return createMediaUploadIntent(ctx, user, input, nil)
}

func createMediaUploadIntent(ctx context.Context, user PortalUser, input MediaUploadIntentInput, scope *repository.CanvasScope) (MediaUploadIntentView, error) {
	if user.UID == "" {
		return MediaUploadIntentView{}, errors.New("未经过 Portal Gateway 身份验证")
	}
	source, filename, extension, err := validateMediaUploadIntentInput(input)
	if err != nil {
		return MediaUploadIntentView{}, err
	}
	store, err := newImageStore()
	if err != nil {
		return MediaUploadIntentView{}, err
	}
	if _, unsupported := store.(localImageStore); unsupported {
		if extension == "mp4" {
			return MediaUploadIntentView{}, safeMessageError{message: "视频上传需要 OSS 存储"}
		}
		return MediaUploadIntentView{Mode: "proxy"}, nil
	}
	createdAt := time.Now().UTC()
	expiresAt := createdAt.Add(mediaUploadIntentTTL)
	item := model.MediaUploadIntent{
		ID:            newID("media-upload"),
		OwnerUID:      user.UID,
		ObjectKey:     privateImageObjectKey(user.UID, source, extension, createdAt),
		Filename:      filename,
		ContentType:   normalizedImageContentType(input.ContentType),
		ExpectedBytes: input.Bytes,
		Intent:        strings.TrimSpace(input.Intent),
		ExpiresAt:     expiresAt.Format(time.RFC3339Nano),
		CreatedAt:     createdAt.Format(time.RFC3339Nano),
	}
	if scope != nil {
		item.Intent = repository.CanvasMaterialUploadIntent
		err = repository.SaveCanvasMaterialUploadIntent(*scope, item)
	} else {
		err = repository.SaveMediaUploadIntent(item)
	}
	if err != nil {
		return MediaUploadIntentView{}, err
	}
	uploadURL, signedExpiry, err := store.PresignPut(ctx, item.ObjectKey, item.ContentType)
	if err != nil {
		_ = repository.DeleteMediaUploadIntent(item.ID)
		return MediaUploadIntentView{}, fmt.Errorf("生成上传地址失败: %w", err)
	}
	if err := repository.UpdateMediaUploadSignedExpiry(item.ID, signedExpiry); err != nil {
		return MediaUploadIntentView{}, err
	}
	return MediaUploadIntentView{Mode: "direct", ID: item.ID, UploadURL: uploadURL, ExpiresAt: signedExpiry}, nil
}

func CompleteMediaUploadIntent(ctx context.Context, user PortalUser, id string, input MediaUploadCompletionInput) (MediaAccess, bool, error) {
	return completeMediaUploadIntent(ctx, user, id, input, nil)
}

func completeMediaUploadIntent(ctx context.Context, user PortalUser, id string, input MediaUploadCompletionInput, scope *repository.CanvasScope) (MediaAccess, bool, error) {
	if user.UID == "" {
		return MediaAccess{}, false, errors.New("未经过 Portal Gateway 身份验证")
	}
	intent, found, err := repository.GetMediaUploadIntentForOwner(id, user.UID)
	if err != nil {
		return MediaAccess{}, false, err
	}
	if !found {
		return MediaAccess{}, false, safeMessageError{message: "上传请求不存在"}
	}
	if intent.Intent == repository.InternalMediaUploadIntent || intent.Intent == repository.PublicImageImportIntent ||
		(intent.Intent == repository.CanvasMaterialUploadIntent) != (scope != nil) {
		return MediaAccess{}, false, safeMessageError{message: "上传请求无效"}
	}
	if intent.CompletedMediaID != "" {
		access, err := MediaAccessURL(ctx, user, intent.CompletedMediaID)
		return access, false, err
	}
	if intent.ContentType == "video/mp4" && (input.Duration <= 0 || math.IsNaN(input.Duration) || math.IsInf(input.Duration, 0) || input.Width <= 0 || input.Height <= 0) {
		return MediaAccess{}, false, safeMessageError{message: "无法读取视频时长或尺寸，请重新选择视频"}
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, intent.ExpiresAt)
	if err != nil || !time.Now().UTC().Before(expiresAt) {
		return MediaAccess{}, false, safeMessageError{message: "上传请求已过期，请重新选择图片"}
	}
	store, err := newImageStore()
	if err != nil {
		return MediaAccess{}, false, err
	}
	metadata, err := store.Head(ctx, intent.ObjectKey)
	if err != nil {
		return MediaAccess{}, false, safeMessageError{message: "图片尚未上传完成，请稍后重试"}
	}
	if metadata.Bytes != intent.ExpectedBytes || normalizedImageContentType(metadata.ContentType) != intent.ContentType {
		return MediaAccess{}, false, safeMessageError{message: "图片上传校验失败，请重新上传"}
	}
	uploadIntent := intent.Intent
	if scope != nil {
		uploadIntent = "library"
	}
	source, err := uploadMediaSource([]string{uploadIntent})
	if err != nil {
		return MediaAccess{}, false, err
	}
	completedAt := time.Now().UTC()
	item := model.Media{ID: newID("media"), OwnerUID: user.UID, Source: source, ObjectKey: intent.ObjectKey, ObjectVersionID: metadata.VersionID, ObjectETag: metadata.ETag, ContentType: intent.ContentType, Bytes: intent.ExpectedBytes, Filename: intent.Filename, Title: strings.TrimSuffix(intent.Filename, filepath.Ext(intent.Filename)), CreatedAt: completedAt.Format(time.RFC3339)}
	if source == model.MediaSourceMask {
		if intent.ContentType != "image/png" {
			return MediaAccess{}, false, safeMessageError{message: "遮罩必须为 PNG 图片"}
		}
		expiry := completedAt.Add(24 * time.Hour)
		item.ExpiresAt = &expiry
	}
	if intent.ContentType == "video/mp4" {
		intent, err = repository.ClaimVideoUploadCompletion(intent.ID, user.UID, privateImageObjectKey(user.UID, model.MediaSourceUpload, "mp4", completedAt), time.Now().UTC())
		if err != nil {
			return MediaAccess{}, false, safeMessageError{message: "视频确认进行中或已过期，请稍后重试"}
		}
		if intent.CompletedMediaID != "" {
			access, err := MediaAccessURL(ctx, user, intent.CompletedMediaID)
			return access, false, err
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Minute)
		defer cancel()
		item.Duration, item.Width, item.Height = input.Duration, input.Width, input.Height
		item.ObjectKey = intent.FinalObjectKey
		// Canvas uploads are temporary until saved; library uploads are formal assets.
		if strings.EqualFold(intent.Intent, "canvas") {
			expiry := completedAt.Add(24 * time.Hour)
			item.ExpiresAt = &expiry
		}
		// Copy the HEAD-bound version inside OSS. Uploaded video bytes never
		// pass through this server; the browser supplies playback metadata.
		versioned, ok := store.(versionedImageStore)
		if !ok {
			return MediaAccess{}, false, safeMessageError{message: "视频上传需要支持版本的 OSS 存储"}
		}
		metadata, err = versioned.CopyVersion(ctx, intent.ObjectKey, item.ObjectVersionID, item.ObjectETag, item.ObjectKey)
		if err != nil {
			return MediaAccess{}, false, err
		}
		item.ObjectVersionID, item.ObjectETag = metadata.VersionID, metadata.ETag
	}
	var updatedIntent model.MediaUploadIntent
	var media model.Media
	var created bool
	if scope != nil {
		updatedIntent, media, created, err = repository.FinalizeCanvasMaterialUploadIntent(*scope, intent.ID, time.Now().UTC(), item, intent.FinalizeClaimID)
	} else {
		updatedIntent, media, created, err = repository.FinalizeMediaUploadIntent(intent.ID, user.UID, time.Now().UTC().Format(time.RFC3339Nano), item, intent.FinalizeClaimID)
	}
	// The intent owns the reserved object until publication or expiry. A DB
	// error may mean COMMIT succeeded: never delete that object here.

	if err != nil {
		return MediaAccess{}, false, err
	}
	if updatedIntent.ID == "" {
		return MediaAccess{}, false, safeMessageError{message: "上传请求不存在"}
	}
	if !created && media.ID == "" {
		return MediaAccess{}, false, safeMessageError{message: "上传请求已过期，请重新选择图片"}
	}
	access, err := mediaAccess(ctx, store, media)
	return access, created, err
}

func validateMediaUploadIntentInput(input MediaUploadIntentInput) (model.MediaSource, string, string, error) {
	source, err := uploadMediaSource([]string{input.Intent})
	if err != nil {
		return "", "", "", err
	}
	filename := strings.TrimSpace(filepath.Base(input.Filename))
	if filename == "" || filename == "." {
		return "", "", "", safeMessageError{message: "图片文件名无效"}
	}
	contentType := normalizedImageContentType(input.ContentType)
	if input.Bytes <= 0 || input.Bytes > mediaSizeLimit(contentType) {
		if contentType == "video/mp4" {
			return "", "", "", safeMessageError{message: "视频大小无效，最大 100 MB"}
		}
		return "", "", "", safeMessageError{message: "图片大小无效"}
	}
	if source == model.MediaSourceMask && contentType != "image/png" {
		return "", "", "", safeMessageError{message: "遮罩必须为 PNG 图片"}
	}
	extension, ok := mediaUploadExtensions[contentType]
	if !ok {
		return "", "", "", safeMessageError{message: "图片格式无效"}
	}
	return source, filename, extension, nil
}

func mediaSizeLimit(contentType string) int64 {
	if contentType == "video/mp4" {
		return maxVideoBytes
	}
	return maxMediaBytes
}

var mediaUploadExtensions = map[string]string{
	"video/mp4":  "mp4",
	"image/gif":  "gif",
	"image/jpeg": "jpg",
	"image/png":  "png",
	"image/webp": "webp",
}

func normalizedImageContentType(value string) string {
	contentType, _, err := mime.ParseMediaType(value)
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(contentType))
}

func uploadMediaSource(intent []string) (model.MediaSource, error) {
	value := "library"
	if len(intent) > 0 {
		value = strings.ToLower(strings.TrimSpace(intent[0]))
	}
	switch value {
	case "", "library":
		return model.MediaSourceUpload, nil
	case "canvas":
		return model.MediaSourceUpload, nil
	case "mask":
		return model.MediaSourceMask, nil
	default:
		return "", safeMessageError{message: "图片上传意图无效"}
	}
}

func saveImage(ctx context.Context, user PortalUser, source model.MediaSource, filename, contentType string, data []byte, isPublic bool) (MediaAccess, error) {
	return saveImageWithRegistration(ctx, user, source, filename, contentType, data, isPublic, nil)
}

func saveImageWithRegistration(ctx context.Context, user PortalUser, source model.MediaSource, filename, contentType string, data []byte, isPublic bool, scope *repository.CanvasScope) (MediaAccess, error) {
	if user.UID == "" {
		return MediaAccess{}, errors.New("未经过 Portal Gateway 身份验证")
	}
	if len(data) == 0 || len(data) > maxMediaBytes {
		return MediaAccess{}, errors.New("图片大小无效")
	}
	contentType, extension := imageFormat(data, contentType)
	if source == model.MediaSourceMask && contentType != "image/png" {
		return MediaAccess{}, safeMessageError{message: "遮罩必须为 PNG 图片"}
	}
	store, err := newImageStore()
	if err != nil {
		return MediaAccess{}, err
	}
	createdAt := time.Now()
	key := privateImageObjectKey(user.UID, source, extension, createdAt)
	if isPublic {
		key = publicImageObjectKey(extension, createdAt)
	}
	if err := reserveMediaObject(ctx, user.UID, key); err != nil {
		return MediaAccess{}, err
	}
	metadata, err := putImageObject(ctx, store, key, data, contentType)
	if err != nil {
		cleanupReservedMediaObject(ctx, store, key)
		return MediaAccess{}, fmt.Errorf("读取已保存图片版本失败: %w", err)
	}
	width, height := imageDimensions(data)
	item := model.Media{ID: newID("media"), OwnerUID: user.UID, Source: source, ObjectKey: key, ObjectVersionID: metadata.VersionID, ObjectETag: metadata.ETag, ContentType: contentType, Bytes: int64(len(data)), Width: width, Height: height, Filename: filepath.Base(filename), Title: strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)), CreatedAt: now()}
	if source == model.MediaSourceMask {
		expiry := createdAt.Add(24 * time.Hour)
		item.ExpiresAt = &expiry
	}
	var saved model.Media
	if scope != nil {
		saved, err = repository.SaveCanvasMaterialImage(ctx, *scope, item)
	} else {
		saved, err = repository.SaveMedia(item, ctx)
	}
	if err != nil {
		cleanupReservedMediaObject(ctx, store, key)
		return MediaAccess{}, err
	}
	return mediaAccess(ctx, store, saved)
}

func MediaAccessURL(ctx context.Context, user PortalUser, id string, downloadFilename ...string) (result MediaAccess, resultErr error) {
	defer func() { auditMediaAccessFailure(model.Media{ID: id}, user.UID, resultErr) }()
	item, found, err := repository.GetMedia(id)
	if err != nil {
		return MediaAccess{}, err
	}
	if !found {
		return MediaAccess{}, safeMessageError{message: "图片不存在"}
	}
	allowed, err := canAccessMedia(ctx, user, item)
	if err != nil {
		return MediaAccess{}, err
	}
	if !allowed {
		return MediaAccess{}, safeMessageError{message: "无权访问该图片"}
	}
	store, err := newImageStore()
	if err != nil {
		return MediaAccess{}, err
	}
	if len(downloadFilename) > 0 {
		if !strings.HasPrefix(item.ContentType, "video/") {
			return MediaAccess{}, safeMessageError{message: "仅支持视频下载"}
		}
		return videoDownloadAccess(ctx, store, item, downloadFilename[0])
	}
	return mediaAccess(ctx, store, item)
}

func VideoDownloadDisposition(filename string) string {
	var safe []rune
	for _, r := range filename {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.' {
			safe = append(safe, r)
		}
		if len(safe) >= 120 {
			break
		}
	}
	name := strings.Trim(string(safe), ".")
	if name == "" {
		name = "canvas-video"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".mp4") {
		name += ".mp4"
	}
	return mime.FormatMediaType("attachment", map[string]string{"filename": name})
}

func videoDownloadAccess(ctx context.Context, store imageStore, item model.Media, filename string) (MediaAccess, error) {
	disposition := VideoDownloadDisposition(filename)
	if _, local := store.(localImageStore); local {
		return MediaAccess{MediaID: item.ID, URL: "/api/v1/media/" + url.PathEscape(item.ID) + "/content?download=1&filename=" + url.QueryEscape(filename), ContentType: item.ContentType}, nil
	}
	if versioned, ok := store.(mediaVersionStore); ok {
		bound, err := bindMediaVersion(ctx, versioned, item)
		if err != nil {
			return MediaAccess{}, err
		}
		address, expires, err := versioned.SignedMediaURL(ctx, bound.ObjectKey, bound.ObjectVersionID, "", disposition)
		if err != nil {
			return MediaAccess{}, err
		}
		return MediaAccess{MediaID: item.ID, URL: address, ExpiresAt: expires, ContentType: item.ContentType}, nil
	}
	signer, ok := store.(interface {
		SignedDownloadURL(context.Context, string, string) (string, time.Time, error)
	})
	if !ok {
		return MediaAccess{}, errors.New("当前存储不支持视频附件下载")
	}
	address, expires, err := signer.SignedDownloadURL(ctx, item.ObjectKey, disposition)
	if err != nil {
		return MediaAccess{}, fmt.Errorf("生成视频下载地址失败: %w", err)
	}
	return MediaAccess{MediaID: item.ID, URL: address, ExpiresAt: expires, ContentType: item.ContentType}, nil
}

func DeletePrivateMedia(ctx context.Context, user PortalUser, id string) error {
	item, found, err := repository.GetMedia(id)
	if err != nil {
		return privateMediaDeleteFailure(id, err)
	}
	if !found {
		return nil
	}
	allowed, err := canAccessMedia(ctx, user, item)
	if err != nil {
		return privateMediaDeleteFailure(id, err)
	}
	if !allowed {
		return safeMessageError{message: "无权删除该素材"}
	}
	_, isPublic, err := repository.GetPublicImageByMediaID(item.ID)
	if err != nil {
		return privateMediaDeleteFailure(id, err)
	}
	if isPublic {
		return safeMessageError{message: "公共图片请通过公共素材管理删除"}
	}
	store, err := newImageStore()
	if err != nil {
		return privateMediaDeleteFailure(id, err)
	}
	item, err = repository.PreparePrivateMediaDeletion(item.ID, item.OwnerUID, time.Now().UTC())
	if errors.Is(err, repository.ErrCanvasMaterialFavorited) {
		return safeMessageError{message: err.Error()}
	}
	if err != nil {
		return safeMessageError{message: "素材正在使用或无法删除"}
	}
	deleted, err := deleteClaimedMediaObject(ctx, store, item, time.Now().UTC())
	if err != nil {
		auditMediaFailure(item, user.UID, "delete_failed", "object_delete_failed")
		return privateMediaDeleteFailure(id, err)
	}
	if !deleted {
		return nil
	}
	if _, err := repository.DeleteClaimedCanvasMedia(item.ID, item.CleanupClaimID); err != nil {
		auditMediaFailure(item, user.UID, "delete_failed", "record_delete_failed")
		return privateMediaDeleteFailure(id, err)
	}
	return nil
}

func privateMediaDeleteFailure(id string, err error) error {
	log.Printf("private media delete failed media_id=%s: %v", id, err)
	return safeMessageError{message: "删除图片失败，请稍后重试"}
}

func deleteImageObject(ctx context.Context, store imageStore, key string) error {
	var err error
	if versions, ok := store.(interface {
		DeleteObjectVersions(context.Context, string) error
	}); ok {
		err = versions.DeleteObjectVersions(ctx, key)
	} else {
		err = store.Delete(ctx, key)
	}
	if err == nil || isMissingImageObjectError(err) {
		return nil
	}
	return err
}

func isMissingImageObjectError(err error) bool {
	if errors.Is(err, os.ErrNotExist) {
		return true
	}
	var serviceError *oss.ServiceError
	return errors.As(err, &serviceError) && serviceError.StatusCode == http.StatusNotFound
}

func mediaAccess(ctx context.Context, store imageStore, item model.Media) (MediaAccess, error) {
	access, err := signMediaAccess(ctx, store, item)
	if err != nil {
		return MediaAccess{}, err
	}
	access.VideoGeneration, err = mediaVideoGenerationSource(item)
	if err != nil {
		return MediaAccess{}, err
	}
	return access, nil
}

func signMediaAccess(ctx context.Context, store imageStore, item model.Media) (MediaAccess, error) {
	sign := func(process string) (string, time.Time, error) { return store.SignedURL(ctx, item.ObjectKey, process) }
	if versioned, ok := store.(mediaVersionStore); ok {
		// Signing can use the stored version identity directly. Operations that
		// read or copy the object still verify its identity with bindMediaVersion.
		if !hasBoundMediaVersion(item) {
			bound, err := bindMediaVersion(ctx, versioned, item)
			if err != nil {
				return MediaAccess{}, err
			}
			item = bound
		}
		sign = func(process string) (string, time.Time, error) {
			return versioned.SignedMediaURL(ctx, item.ObjectKey, item.ObjectVersionID, process, "")
		}
	}
	url, expiresAt, err := sign("")
	if err != nil {
		return MediaAccess{}, fmt.Errorf("生成图片访问地址失败: %w", err)
	}
	process := mediaPreviewProcess
	video := strings.HasPrefix(item.ContentType, "video/")
	if video {
		process = mediaVideoPreviewProcess
	}
	previewURL, _, err := sign(process)
	if err != nil {
		if !video {
			return MediaAccess{}, fmt.Errorf("生成图片预览地址失败: %w", err)
		}
		previewURL = ""
		log.Printf("video preview signing failed media_id=%s", item.ID)
	}
	if _, local := store.(localImageStore); local {
		url = "/api/v1/media/" + item.ID + "/content"
		previewURL = url
		if video {
			previewURL = ""
		}
	}
	return MediaAccess{Duration: item.Duration, MediaID: item.ID, URL: url, PreviewURL: previewURL, ExpiresAt: expiresAt, MediaExpiresAt: item.ExpiresAt, ContentType: item.ContentType, Bytes: item.Bytes, Width: item.Width, Height: item.Height}, nil
}

func OpenLocalMedia(ctx context.Context, user PortalUser, id string) (result io.ReadCloser, contentType string, resultErr error) {
	defer func() { auditMediaAccessFailure(model.Media{ID: id}, user.UID, resultErr) }()
	item, found, err := repository.GetMedia(id)
	if err != nil {
		return nil, "", err
	}
	if !found {
		return nil, "", safeMessageError{message: "图片不存在"}
	}
	allowed, err := canAccessMedia(ctx, user, item)
	if err != nil {
		return nil, "", err
	}
	if !allowed {
		return nil, "", safeMessageError{message: "无权访问该图片"}
	}
	store, err := newImageStore()
	if err != nil {
		return nil, "", err
	}
	local, ok := store.(localImageStore)
	if !ok {
		return nil, "", safeMessageError{message: "当前存储不支持本地文件访问"}
	}
	file, err := local.Open(item.ObjectKey)
	return file, item.ContentType, err
}

// Infer missing image metadata from bytes already in memory, without rejecting
// the payload or fetching the object again to inspect its contents.
func imageFormat(data []byte, claimed string) (string, string) {
	contentType, _, _ := mime.ParseMediaType(claimed)
	if !strings.HasPrefix(contentType, "image/") {
		contentType = http.DetectContentType(data)
		if !strings.HasPrefix(contentType, "image/") {
			contentType = "image/png"
		}
	}
	extensions, _ := mime.ExtensionsByType(contentType)
	extension := "png"
	if len(extensions) > 0 {
		extension = strings.TrimPrefix(extensions[0], ".")
	}
	return contentType, extension
}

func imageDimensions(data []byte) (int, int) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return 0, 0
	}
	return config.Width, config.Height
}
