package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"

	openapi "github.com/alibabacloud-go/darabonba-openapi/v2/client"
	imm "github.com/alibabacloud-go/imm-20200930/v2/client"
	util "github.com/alibabacloud-go/tea-utils/v2/service"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/retry"
	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
)

type videoMuteProbe struct {
	Duration     float64
	VideoWidth   int
	VideoHeight  int
	VideoStreams []json.RawMessage
	AudioStreams []json.RawMessage
}

var errMuteVideoInvalid = errors.New("OSS did not return valid video metadata")

func (store *ossImageStore) probeMuteVideo(ctx context.Context, key, version, etag string) (videoMuteProbe, error) {
	result, err := store.internal.GetObject(ctx, &oss.GetObjectRequest{
		Bucket: oss.Ptr(store.bucket), Key: oss.Ptr(key), VersionId: oss.Ptr(version), IfMatch: oss.Ptr(etag), Process: oss.Ptr("video/info"),
	})
	if err != nil {
		return videoMuteProbe{}, err
	}
	defer result.Body.Close()
	data, err := io.ReadAll(io.LimitReader(result.Body, 256<<10))
	if err != nil {
		return videoMuteProbe{}, err
	}
	var probe videoMuteProbe
	if err := json.Unmarshal(data, &probe); err != nil ||
		len(probe.VideoStreams) == 0 || probe.VideoWidth <= 0 || probe.VideoHeight <= 0 ||
		probe.Duration <= 0 || math.IsNaN(probe.Duration) || math.IsInf(probe.Duration, 0) {
		return videoMuteProbe{}, errMuteVideoInvalid
	}
	return probe, nil
}

func (store *ossImageStore) submitVideoMute(ctx context.Context, task model.VideoMuteTask) (string, error) {
	encode := base64.RawURLEncoding.EncodeToString
	process := "video/convert,f_mp4,vcodec_copy,an_1|sys/saveas,b_" +
		encode([]byte(store.bucket)) + ",o_" + encode([]byte(task.TargetKey))
	result, err := store.internal.AsyncProcessObject(ctx, &oss.AsyncProcessObjectRequest{
		Bucket: oss.Ptr(store.bucket), Key: oss.Ptr(task.SourceKey), AsyncProcess: oss.Ptr(process),
	}, func(options *oss.Options) {
		// A timeout can occur after OSS has accepted the paid operation.
		options.Retryer = retry.NopRetryer{}
		options.RetryMaxAttempts = oss.Ptr(1)
	})
	if err != nil {
		return "", err
	}
	if result.TaskId == "" {
		return "", errors.New("OSS did not return an IMM task ID")
	}
	return result.TaskId, nil
}

func newVideoMuteIMMClient() (*imm.Client, error) {
	region := config.Cfg.OSSRegion
	return imm.NewClient(&openapi.Config{
		AccessKeyId: oss.Ptr(config.Cfg.OSSAccessKeyID), AccessKeySecret: oss.Ptr(config.Cfg.OSSAccessKeySecret),
		RegionId: oss.Ptr(region), Endpoint: oss.Ptr("imm." + region + ".aliyuncs.com"), Protocol: oss.Ptr("HTTPS"),
	})
}

func queryVideoMute(task model.VideoMuteTask) (string, error) {
	client, err := newVideoMuteIMMClient()
	if err != nil {
		return "", err
	}
	result, err := client.GetTaskWithOptions(&imm.GetTaskRequest{
		ProjectName: oss.Ptr(task.IMMProject), TaskId: oss.Ptr(task.CloudTaskID), TaskType: oss.Ptr("MediaConvert"),
	}, &util.RuntimeOptions{ConnectTimeout: oss.Ptr(4000), ReadTimeout: oss.Ptr(8000)})
	if err != nil {
		return "", err
	}
	if result.Body == nil || result.Body.Status == nil {
		return "", errors.New("IMM did not return a task status")
	}
	return *result.Body.Status, nil
}
