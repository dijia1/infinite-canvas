package service

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/google/uuid"
)

const videoMutePollInterval = 5 * time.Second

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
		immProject := strings.TrimSpace(config.Cfg.OSSIMMProject)
		if immProject == "" || config.Cfg.MediaStorage != "oss" {
			return VideoMuteView{}, safeMessageError{message: "视频静音尚未配置，请联系管理员"}
		}
		// The saved marker authorizes this particular node and survives a lost response.
		var document struct {
			Nodes []struct {
				ID       string
				Type     string
				Metadata struct {
					MediaID            string
					VideoMuteRequestID string
				}
			}
		}
		if err := json.Unmarshal(project.Document, &document); err != nil {
			return VideoMuteView{}, err
		}
		matched := false
		for _, node := range document.Nodes {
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
			SourceKey:  privateImageObjectKey(user.UID, model.MediaSourceUpload, "mp4", now),
			TargetKey:  privateImageObjectKey(user.UID, model.MediaSourceUpload, "mp4", now),
			IMMProject: immProject, Status: "queued", NextPollAt: now, CreatedAt: now,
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
	if task.Status != "succeeded" {
		return view, nil
	}
	item, found, err := repository.GetMedia(task.ResultMediaID)
	if err != nil {
		return VideoMuteView{}, err
	}
	if !found || item.CleanupStatus != model.MediaCleanupActive {
		return VideoMuteView{Status: "failed", Error: "静音结果已过期，请重新静音"}, nil
	}
	view.Result = &VideoMuteMedia{MediaID: item.ID, Bytes: item.Bytes, Duration: item.Duration, Width: item.Width, Height: item.Height}
	return view, nil
}

func StartVideoMuteWorker(parent context.Context) (func(), error) {
	if strings.TrimSpace(config.Cfg.OSSIMMProject) == "" || config.Cfg.MediaStorage != "oss" {
		return func() {}, nil
	}
	ctx, cancel := context.WithCancel(parent)
	var wg sync.WaitGroup
	wg.Go(func() {
		for ctx.Err() == nil && !workersStopping() {
			task, found, err := repository.ClaimVideoMuteTask(ctx, time.Now().UTC())
			if err == nil && found {
				step, stop := context.WithTimeout(parent, 20*time.Second)
				err = processVideoMuteStep(step, task, queryVideoMute)
				stop()
				if err == nil {
					continue
				}
			}
			if err != nil && ctx.Err() == nil {
				log.Printf("video mute task step failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			}
			if !waitForImageTask(ctx, time.Second) {
				return
			}
		}
	})
	return func() { cancel(); wg.Wait() }, nil
}

func processVideoMuteStep(ctx context.Context, task model.VideoMuteTask, lookup func(model.VideoMuteTask) (string, error)) error {
	update := func(status, message string, delay time.Duration, cloudID, resultID string, media *model.Media) error {
		return repository.UpdateVideoMuteTask(ctx, task, map[string]any{
			"status": status, "error": message, "next_poll_at": time.Now().UTC().Add(delay),
			"cloud_task_id": cloudID, "result_media_id": resultID, "claim_id": "", "lease_until": nil,
		}, media)
	}
	fail := func(message string) error { return update("failed", message, 0, task.CloudTaskID, "", nil) }
	retryLookup := func() error {
		if time.Since(task.CreatedAt) >= 23*time.Hour {
			return fail("静音结果等待超时，请重试")
		}
		if task.CloudTaskID == "" || time.Since(task.CreatedAt) >= 30*time.Minute {
			return update("uncertain", "静音结果待确认，系统会继续检查原任务", time.Minute, task.CloudTaskID, "", nil)
		}
		return update("processing", "", videoMutePollInterval, task.CloudTaskID, "", nil)
	}
	storage, err := newImageStore()
	if err != nil {
		return err
	}
	store := storage.(*ossImageStore) // The worker starts only with OSS storage.
	if task.Status == "queued" {
		source, found, err := repository.GetMedia(task.SourceMediaID)
		if err != nil {
			return err
		}
		if !found || source.OwnerUID != task.OwnerUID || source.CleanupStatus != model.MediaCleanupActive {
			return fail("原视频已不可用")
		}
		source, err = bindMediaVersion(ctx, store, source)
		if err != nil {
			log.Printf("video mute source failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("无法读取原视频")
		}
		probe, err := store.probeMuteVideo(ctx, source.ObjectKey, source.ObjectVersionID, source.ObjectETag)
		if err != nil {
			log.Printf("video mute probe failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("无法读取原视频音轨，请检查视频或联系管理员")
		}
		if len(probe.AudioStreams) == 0 {
			return update("succeeded", "", 0, "", source.ID, nil)
		}
		if _, err := store.CopyVersion(ctx, source.ObjectKey, source.ObjectVersionID, source.ObjectETag, task.SourceKey); err != nil {
			log.Printf("video mute source copy failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return fail("准备原视频失败，请重试")
		}
		if err := repository.UpdateVideoMuteTask(ctx, task, map[string]any{"status": "submitting"}, nil); err != nil {
			return err
		}
		cloudID, err := store.submitVideoMute(ctx, task)
		if err != nil {
			log.Printf("video mute submit failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			var rejected *oss.ServiceError
			if errors.As(err, &rejected) && rejected.StatusCode >= 400 && rejected.StatusCode < 500 && rejected.StatusCode != http.StatusRequestTimeout {
				return fail("阿里云拒绝静音请求，请检查素材或联系管理员")
			}
			return retryLookup()
		}
		return update("processing", "", videoMutePollInterval, cloudID, "", nil)
	}
	if task.CloudTaskID != "" {
		state, err := lookup(task)
		if err != nil {
			log.Printf("video mute lookup failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
			return retryLookup()
		}
		switch state {
		case "Failed":
			return fail("阿里云处理视频失败，请重试")
		case "Succeeded":
		default:
			return retryLookup()
		}
	}
	output, err := store.Head(ctx, task.TargetKey)
	if err != nil {
		if !isMissingImageObjectError(err) {
			log.Printf("video mute output lookup failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
		}
		return retryLookup()
	}
	if output.Bytes <= 0 || output.Bytes > maxVideoBytes || output.VersionID == "" || output.ETag == "" {
		return fail("静音文件大小或版本无效")
	}
	probe, err := store.probeMuteVideo(ctx, task.TargetKey, output.VersionID, output.ETag)
	if err != nil {
		if errors.Is(err, errMuteVideoInvalid) {
			return fail("静音文件无法播放")
		}
		log.Printf("video mute result probe failed task_id=%s category=%s", task.ID, TaskErrorCategory(err))
		return retryLookup()
	}
	if len(probe.AudioStreams) != 0 {
		return fail("结果仍有音轨，已保留原视频")
	}
	source, _, err := repository.GetMedia(task.SourceMediaID)
	if err != nil {
		return err
	}
	title := strings.TrimSuffix(source.Title, ".mp4")
	if title == "" {
		title = "视频"
	}
	title += "（静音）"
	expiresAt := time.Now().UTC().Add(24 * time.Hour)
	item := model.Media{
		ID: newID("media"), OwnerUID: task.OwnerUID, Source: model.MediaSourceUpload,
		ObjectKey: task.TargetKey, ObjectVersionID: output.VersionID, ObjectETag: output.ETag,
		ContentType: "video/mp4", Bytes: output.Bytes, Width: probe.VideoWidth, Height: probe.VideoHeight, Duration: probe.Duration,
		Filename: title + ".mp4", Title: title, CreatedAt: now(), ExpiresAt: &expiresAt,
	}
	if err := update("succeeded", "", 0, task.CloudTaskID, item.ID, &item); err != nil {
		return err
	}
	cleanupReservedMediaObject(ctx, store, task.SourceKey)
	return nil
}
