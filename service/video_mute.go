package service

import (
	"context"
	"errors"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/retry"
	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/internal/canvasdocument"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/google/uuid"
)

const videoMuteStorageRetries = 2

type VideoMuteInput struct {
	NodeID  string `json:"nodeId"`
	MediaID string `json:"mediaId"`
}

type VideoMuteView struct {
	Status string          `json:"status"`
	Error  string          `json:"error,omitempty"`
	Result *VideoMuteMedia `json:"result,omitempty"`
}

type VideoMuteMedia struct {
	MediaID  string  `json:"mediaId"`
	Bytes    int64   `json:"bytes"`
	Width    int     `json:"width"`
	Height   int     `json:"height"`
	Duration float64 `json:"duration"`
}

var ErrVideoMuteNotFound = errors.New("video mute request not found")

func StartCanvasVideoMute(ctx context.Context, user PortalUser, projectID, requestID string, input VideoMuteInput) (VideoMuteView, error) {
	if _, err := uuid.Parse(requestID); err != nil || len(requestID) != 36 || input.NodeID == "" || input.MediaID == "" {
		return VideoMuteView{}, safeMessageError{message: "静音请求无效"}
	}
	project, err := GetCanvasProject(ctx, user, projectID)
	if err != nil {
		return VideoMuteView{}, err
	}
	task, found, err := repository.GetVideoMuteTask(ctx, user.UID, project.ID, requestID)
	if err != nil {
		return VideoMuteView{}, err
	}
	if !found {
		if !strings.EqualFold(config.Cfg.MediaStorage, "oss") {
			return VideoMuteView{}, safeMessageError{message: "视频静音需要 OSS 存储"}
		}
		// The saved marker authorizes this particular node and survives a lost response.
		nodes, _, err := canvasdocument.DecodeNodes[struct {
			ID       string
			Type     string
			Metadata struct {
				MediaID            string
				VideoMuteRequestID string
			}
		}](project.Document)
		if err != nil {
			return VideoMuteView{}, err
		}
		matched := false
		for _, node := range nodes {
			if node.ID == input.NodeID && node.Type == "video" &&
				node.Metadata.MediaID == input.MediaID && node.Metadata.VideoMuteRequestID == requestID {
				matched = true
				break
			}
		}
		if !matched {
			return VideoMuteView{}, safeMessageError{message: "视频已更换或静音请求尚未保存"}
		}
		item, exists, err := repository.GetMedia(input.MediaID)
		if err != nil {
			return VideoMuteView{}, err
		}
		if !exists || item.OwnerUID != user.UID || item.CleanupStatus != model.MediaCleanupActive {
			return VideoMuteView{}, safeMessageError{message: "无法访问原视频"}
		}
		if item.ContentType != "video/mp4" || item.Bytes <= 0 || item.Bytes > maxVideoBytes {
			return VideoMuteView{}, safeMessageError{message: "静音支持 100 MB 以内的 MP4 视频"}
		}
		now := time.Now().UTC()
		task, err = repository.CreateVideoMuteTask(ctx, model.VideoMuteTask{
			ID: requestID, OwnerUID: user.UID, ProjectID: project.ID, NodeID: input.NodeID, SourceMediaID: input.MediaID,
			TargetKey: privateImageObjectKey(user.UID, model.MediaSourceUpload, "mp4", now),
			Status:    model.VideoMuteQueued, NextPollAt: now, CreatedAt: now,
		})
		if err != nil {
			return VideoMuteView{}, err
		}
	}
	if task.SourceMediaID != input.MediaID || task.NodeID != input.NodeID {
		return VideoMuteView{}, safeMessageError{message: "静音请求与原视频不匹配"}
	}
	return canvasVideoMuteView(task)
}

func GetCanvasVideoMute(ctx context.Context, user PortalUser, projectID, requestID string) (VideoMuteView, error) {
	task, found, err := repository.GetVideoMuteTask(ctx, user.UID, projectID, requestID)
	if err != nil {
		return VideoMuteView{}, err
	}
	if !found {
		return VideoMuteView{}, ErrVideoMuteNotFound
	}
	return canvasVideoMuteView(task)
}

func canvasVideoMuteView(task model.VideoMuteTask) (VideoMuteView, error) {
	view := VideoMuteView{Status: task.Status, Error: task.Error}
	switch task.Status {
	case model.VideoMuteQueued, model.VideoMuteFailed:
		return view, nil
	case model.VideoMuteSucceeded:
	default:
		return VideoMuteView{Status: model.VideoMuteProcessing}, nil
	}
	item, found, err := repository.GetMedia(task.ResultMediaID)
	if err != nil {
		return VideoMuteView{}, err
	}
	if !found || item.CleanupStatus != model.MediaCleanupActive {
		return VideoMuteView{Status: model.VideoMuteFailed, Error: "静音结果已过期，请重新静音"}, nil
	}
	view.Result = &VideoMuteMedia{MediaID: item.ID, Bytes: item.Bytes, Duration: item.Duration, Width: item.Width, Height: item.Height}
	return view, nil
}

func StartVideoMuteWorker(parent context.Context) (func(), error) {
	if !strings.EqualFold(config.Cfg.MediaStorage, "oss") {
		return func() {}, nil
	}
	ctx, cancel := context.WithCancel(parent)
	var wg sync.WaitGroup
	wg.Go(func() {
		for ctx.Err() == nil && !workersStopping() {
			if processNextVideoMuteTask(ctx) {
				continue
			}
			if !waitForImageTask(ctx, time.Second) {
				return
			}
		}
	})
	return func() { cancel(); wg.Wait() }, nil
}

func processNextVideoMuteTask(ctx context.Context) bool {
	select {
	case videoProcessingSlots <- struct{}{}:
		defer func() { <-videoProcessingSlots }()
	default:
		return false
	}
	task, found, err := repository.ClaimVideoMuteTask(ctx, time.Now().UTC())
	if err == nil && found {
		step, stop := context.WithTimeout(ctx, 45*time.Second)
		defer stop()
		err = processVideoMuteTask(step, task)
	}
	if err != nil && ctx.Err() == nil {
		log.Printf("video mute task failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
	}
	return found && err == nil
}

func processVideoMuteTask(ctx context.Context, task model.VideoMuteTask) error {
	update := func(changes map[string]any, media *model.Media) error {
		save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		changes["claim_id"], changes["lease_until"] = "", nil
		return repository.UpdateVideoMuteTask(save, task, changes, media)
	}
	fail := func(message string) error {
		if errors.Is(ctx.Err(), context.Canceled) {
			return ctx.Err()
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			message = "视频静音处理超时，请重试"
		}
		return update(map[string]any{"status": model.VideoMuteFailed, "error": message}, nil)
	}
	storageFailure := func(stage, message string, err error) error {
		log.Printf("video mute storage failed task_id=%s stage=%s category=%s", task.ID, stage, TaskErrorCategory(err))
		if task.StorageRetries >= videoMuteStorageRetries || errors.Is(ctx.Err(), context.Canceled) {
			return fail(message)
		}
		return update(map[string]any{
			"status": model.VideoMuteProcessing, "error": "", "storage_retries": task.StorageRetries + 1,
			"next_poll_at": time.Now().UTC().Add(3 * time.Second),
		}, nil)
	}

	source, found, err := repository.GetMedia(task.SourceMediaID)
	if err != nil {
		return err
	}
	if !found || source.OwnerUID != task.OwnerUID || source.CleanupStatus != model.MediaCleanupActive {
		return fail("原视频已不可用")
	}
	storage, err := newImageStore()
	if err != nil {
		return storageFailure("init", "无法访问视频存储，请联系管理员", err)
	}
	store := storage.(*ossImageStore) // The worker starts only with OSS storage.
	dir, err := os.MkdirTemp("", "canvas-video-mute-")
	if err != nil {
		log.Printf("video mute workspace failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
		return fail("无法创建静音文件，请重试")
	}
	defer os.RemoveAll(dir)

	mutedPath := filepath.Join(dir, "muted.mp4")
	// A previous worker may have uploaded the object before saving the result.
	output, err := store.Head(ctx, task.TargetKey)
	switch {
	case err == nil:
		if !validMutedVideoObject(output) {
			return fail("静音文件大小或版本无效")
		}
		target := model.Media{ObjectKey: task.TargetKey, ObjectVersionID: output.VersionID, ObjectETag: output.ETag}
		if err := downloadVideoSource(ctx, store, target, mutedPath); err != nil {
			return storageFailure("read_result", "无法读取静音文件，请重试", err)
		}
	case isMissingImageObjectError(err):
		source, err = bindMediaVersion(ctx, store, source)
		if err != nil {
			log.Printf("video mute source version failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("无法读取原视频")
		}
		sourcePath := filepath.Join(dir, "source.mp4")
		if err := downloadVideoSource(ctx, store, source, sourcePath); err != nil {
			log.Printf("video mute source download failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("无法读取原视频")
		}
		hasAudio, err := videoFileHasAudio(ctx, sourcePath)
		if err != nil {
			return fail("无法读取原视频音轨，请检查视频")
		}
		if !hasAudio {
			if _, err := probeTrimVideo(ctx, sourcePath); err != nil {
				return fail("无法读取原视频画面，请检查视频")
			}
			return update(map[string]any{"status": model.VideoMuteSucceeded, "error": "", "result_media_id": source.ID}, nil)
		}
		if err := removeVideoAudio(ctx, sourcePath, mutedPath); err != nil {
			log.Printf("video mute ffmpeg failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("视频静音失败，请检查视频后重试")
		}
	default:
		return storageFailure("check_result", "无法确认静音文件，请重试", err)
	}

	probe, err := probeTrimVideo(ctx, mutedPath)
	if err != nil {
		return fail("静音文件无法播放")
	}
	hasAudio, err := videoFileHasAudio(ctx, mutedPath)
	if err != nil || hasAudio {
		return fail("无法确认静音文件已移除音轨")
	}
	if output.VersionID == "" {
		file, err := os.Open(mutedPath)
		if err != nil {
			return fail("无法读取静音文件")
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || info.Size() <= 0 || info.Size() > maxVideoBytes {
			return fail("静音文件为空或超过 100 MB")
		}
		// Retrying after checking the reserved key avoids duplicate writes on a lost receipt.
		output, err = store.putVideoFile(ctx, task.TargetKey, file, info.Size(), func(opts *oss.Options) {
			opts.Retryer = retry.NopRetryer{}
			opts.RetryMaxAttempts = oss.Ptr(1)
		})
		if err != nil {
			return storageFailure("upload", "保存静音文件失败，请重试", err)
		}
		if !validMutedVideoObject(output) || output.Bytes != info.Size() {
			return fail("静音文件大小或版本无效")
		}
	}
	title := strings.TrimSpace(strings.TrimSuffix(source.Title, ".mp4"))
	if title == "" {
		title = "视频"
	}
	title += "（静音）"
	expiresAt := time.Now().UTC().Add(24 * time.Hour)
	item := model.Media{
		ID: newID("media"), OwnerUID: task.OwnerUID, Source: model.MediaSourceUpload,
		ObjectKey: task.TargetKey, ObjectVersionID: output.VersionID, ObjectETag: output.ETag,
		ContentType: "video/mp4", Bytes: output.Bytes, Width: probe.Width, Height: probe.Height, Duration: probe.Duration,
		Filename: title + ".mp4", Title: title, CreatedAt: now(), ExpiresAt: &expiresAt,
	}
	return update(map[string]any{"status": model.VideoMuteSucceeded, "error": "", "result_media_id": item.ID}, &item)
}

func validMutedVideoObject(metadata imageObjectMetadata) bool {
	return metadata.Bytes > 0 && metadata.Bytes <= maxVideoBytes && metadata.VersionID != "" && metadata.ETag != ""
}

func videoFileHasAudio(ctx context.Context, path string) (bool, error) {
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov",
		"-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", path)
	cmd.Env = []string{}
	output, err := cmd.Output()
	return strings.TrimSpace(string(output)) != "", err
}

func removeVideoAudio(ctx context.Context, original, muted string) error {
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
		"-format_whitelist", "mov", "-i", original, "-map", "0:V:0", "-c:v", "copy", "-an", "-movflags", "+faststart", muted)
	cmd.Env = []string{}
	return cmd.Run()
}
