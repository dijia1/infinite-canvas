package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

type VideoTrimInput struct {
	StartMS int64 `json:"startMs"`
	EndMS   int64 `json:"endMs"`
}

// Limit concurrent video processing so it cannot starve the API or generation workers.
var videoProcessingSlots = make(chan struct{}, 2)

func TrimVideo(ctx context.Context, user PortalUser, id string, input VideoTrimInput) (MediaAccess, error) {
	if input.StartMS < 0 || input.EndMS <= input.StartMS {
		return MediaAccess{}, safeMessageError{message: "截取结束时间必须大于开始时间"}
	}
	source, found, err := repository.GetMedia(id)
	if err != nil {
		return MediaAccess{}, err
	}
	if !found {
		return MediaAccess{}, safeMessageError{message: "原视频不存在"}
	}
	allowed, err := canAccessMedia(ctx, user, source)
	if err != nil {
		return MediaAccess{}, err
	}
	if !allowed {
		return MediaAccess{}, safeMessageError{message: "无权访问原视频"}
	}
	if !strings.HasPrefix(source.ContentType, "video/") {
		return MediaAccess{}, safeMessageError{message: "仅支持截取视频素材"}
	}
	if source.Bytes > maxVideoBytes {
		return MediaAccess{}, safeMessageError{message: "原视频大小不能超过 100 MB"}
	}
	storage, err := newImageStore()
	if err != nil {
		return MediaAccess{}, err
	}
	store, ok := storage.(*ossImageStore)
	if !ok {
		return MediaAccess{}, safeMessageError{message: "视频截取需要 OSS 存储"}
	}
	select {
	case videoProcessingSlots <- struct{}{}:
		defer func() { <-videoProcessingSlots }()
	default:
		return MediaAccess{}, safeMessageError{message: "视频截取繁忙，请稍后重试"}
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	source, err = bindMediaVersion(ctx, store, source)
	if err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "source_version", err, "无法读取原视频")
	}
	dir, err := os.MkdirTemp("", "canvas-video-trim-")
	if err != nil {
		return MediaAccess{}, err
	}
	defer os.RemoveAll(dir)

	original := filepath.Join(dir, "source")
	if err := downloadVideoSource(ctx, store, source, original); err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "download", err, "无法读取原视频")
	}
	probe, err := probeTrimVideo(ctx, original)
	if err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "source_probe", err, "无法读取原视频的画面或时长")
	}
	if float64(input.EndMS) > probe.Duration*1000+0.001 {
		return MediaAccess{}, safeMessageError{message: "截取结束时间不能超过原视频时长"}
	}

	clipped := filepath.Join(dir, "clip.mp4")
	if err := encodeVideoClip(ctx, original, clipped, input); err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "encode", err, "截取视频失败，请调整起止时间后重试")
	}
	file, err := os.Open(clipped)
	if err != nil {
		return MediaAccess{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return MediaAccess{}, err
	}
	if info.Size() == 0 || info.Size() >= maxVideoBytes {
		return MediaAccess{}, safeMessageError{message: "截取结果为空或超过 100 MB，请缩短片段"}
	}
	result, err := probeTrimVideo(ctx, clipped)
	if err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "result_probe", err, "截取结果无法播放，请调整起止时间")
	}

	createdAt := time.Now().UTC()
	expiresAt := createdAt.Add(24 * time.Hour)
	key := privateImageObjectKey(user.UID, model.MediaSourceUpload, "mp4", createdAt)
	if err := reserveMediaObject(ctx, user.UID, key); err != nil {
		return MediaAccess{}, err
	}
	metadata, err := store.putVideoFile(ctx, key, file, info.Size())
	if err != nil {
		// Keep the reservation so the existing cleanup can handle an uncertain PUT.
		return MediaAccess{}, videoTrimFailure(ctx, id, "upload", err, "保存截取片段失败，请重试")
	}
	title := strings.TrimSpace(source.Title)
	if title == "" {
		title = "视频"
	}
	title += "（片段）"
	item := model.Media{
		ID: newID("media"), OwnerUID: user.UID, Source: model.MediaSourceUpload,
		ObjectKey: key, ObjectVersionID: metadata.VersionID, ObjectETag: metadata.ETag,
		ContentType: "video/mp4", Bytes: info.Size(), Duration: result.Duration,
		Width: result.Width, Height: result.Height, Filename: title + ".mp4", Title: title,
		CreatedAt: createdAt.Format(time.RFC3339Nano), ExpiresAt: &expiresAt,
	}
	// Sign before publishing the media row. If signing or commit fails, the
	// reservation retains any unpublished object for the normal cleanup.
	access, err := mediaAccess(ctx, store, item)
	if err != nil {
		return MediaAccess{}, videoTrimFailure(ctx, id, "access", err, "保存截取片段失败，请重试")
	}
	if _, err := repository.SaveMedia(item, ctx); err != nil {
		return MediaAccess{}, err
	}
	return access, nil
}

func downloadVideoSource(ctx context.Context, store *ossImageStore, source model.Media, path string) error {
	object, err := store.internal.GetObject(ctx, &oss.GetObjectRequest{
		Bucket: oss.Ptr(store.bucket), Key: oss.Ptr(source.ObjectKey),
		VersionId: oss.Ptr(source.ObjectVersionID), IfMatch: oss.Ptr(source.ObjectETag),
	})
	if err != nil {
		return err
	}
	defer object.Body.Close()
	if object.ContentLength > maxVideoBytes {
		return errors.New("source object exceeds video size limit")
	}
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	length, copyErr := io.Copy(file, io.LimitReader(object.Body, maxVideoBytes+1))
	if err := errors.Join(copyErr, file.Close()); err != nil {
		return err
	}
	if length == 0 || length > maxVideoBytes || (object.ContentLength > 0 && object.ContentLength != length) {
		return errors.New("invalid source object size")
	}
	return nil
}

type videoTrimProbe struct {
	Width, Height int
	Duration      float64
}

func probeTrimVideo(ctx context.Context, path string) (videoTrimProbe, error) {
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
		"-select_streams", "V:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", path)
	cmd.Env = []string{}
	output, err := cmd.Output()
	if err != nil {
		return videoTrimProbe{}, err
	}
	var data struct {
		Streams []struct{ Width, Height int }
		Format  struct{ Duration string }
	}
	if err := json.Unmarshal(output, &data); err != nil {
		return videoTrimProbe{}, err
	}
	duration, err := time.ParseDuration(data.Format.Duration + "s")
	if err != nil || duration <= 0 || len(data.Streams) != 1 || data.Streams[0].Width <= 0 || data.Streams[0].Height <= 0 {
		return videoTrimProbe{}, errors.New("invalid video dimensions or duration")
	}
	return videoTrimProbe{Width: data.Streams[0].Width, Height: data.Streams[0].Height, Duration: duration.Seconds()}, nil
}

func encodeVideoClip(ctx context.Context, original, clipped string, input VideoTrimInput) error {
	seconds := func(ms int64) string { return fmt.Sprintf("%d.%03d", ms/1000, ms%1000) }
	// Precise start/end require decoding around keyframes. Keep the primary
	// audio track if present, and put the MP4 index before the playback data.
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-xerror",
		"-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
		"-threads", "2", "-ss", seconds(input.StartMS), "-i", original, "-t", seconds(input.EndMS-input.StartMS),
		"-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
		"-filter_threads", "2", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-threads:v", "2",
		"-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac",
		"-movflags", "+faststart", "-fs", strconv.Itoa(maxVideoBytes), clipped)
	cmd.Env = []string{}
	return cmd.Run()
}

func videoTrimFailure(ctx context.Context, id, stage string, err error, message string) error {
	log.Printf("video trim failed media_id=%s stage=%s category=%s", id, stage, TaskErrorCategory(err))
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return safeMessageError{message: "视频截取超时，请缩短片段后重试"}
	}
	return safeMessageError{message: message}
}
