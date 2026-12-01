package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/basketikun/infinite-canvas/ai"
)

func validateVideoReferenceTotalDuration(schema *ai.VideoRequestSchema, total float64, hasReferences bool) error {
	if !hasReferences || schema == nil || schema.ReferenceVideoTotalDuration == nil {
		return nil
	}
	limits := schema.ReferenceVideoTotalDuration
	// Treat sums that differ from a boundary only by floating-point rounding as equal.
	const roundingTolerance = 1e-9
	if total <= limits.MinExclusive+roundingTolerance || total >= limits.MaxExclusive-roundingTolerance {
		return safeMessageError{message: fmt.Sprintf("参考视频总时长须大于 %g 秒且小于 %g 秒", limits.MinExclusive, limits.MaxExclusive)}
	}
	return nil
}

func putGeneratedVideo(ctx context.Context, store imageStore, key string, reader io.Reader, size int64) (imageObjectMetadata, error) {
	if size == 0 || size > maxVideoBytes {
		return imageObjectMetadata{}, safeMessageError{message: "视频大小无效，最大 100 MB"}
	}
	target, ok := store.(*ossImageStore)
	if !ok {
		return imageObjectMetadata{}, errors.New("视频需要配置 OSS 存储")
	}
	dir, err := os.MkdirTemp("", "canvas-video-result-")
	if err != nil {
		return imageObjectMetadata{}, fmt.Errorf("create video workspace: %w", err)
	}
	defer os.RemoveAll(dir)
	original, err := os.Create(filepath.Join(dir, "original.mp4"))
	if err != nil {
		return imageObjectMetadata{}, fmt.Errorf("create video spool: %w", err)
	}
	defer original.Close()
	length, err := io.Copy(original, io.LimitReader(reader, maxVideoBytes+1))
	if err != nil {
		return imageObjectMetadata{}, fmt.Errorf("spool video result: %w", err)
	}
	if length == 0 || length > maxVideoBytes {
		return imageObjectMetadata{}, safeMessageError{message: "视频大小无效，最大 100 MB"}
	}
	if size > 0 && size != length {
		return imageObjectMetadata{}, errors.New("视频下载大小与声明不一致")
	}
	upload, err := frontloadVideoIndex(ctx, original, length, filepath.Join(dir, "faststart.mp4"))
	if err != nil {
		return imageObjectMetadata{}, err
	}
	if upload != original {
		defer upload.Close()
	}
	return target.putVideoFile(ctx, key, upload, length)
}

func (store *ossImageStore) putVideoFile(ctx context.Context, key string, file *os.File, length int64, options ...func(*oss.Options)) (imageObjectMetadata, error) {
	request := &oss.PutObjectRequest{Bucket: oss.Ptr(store.bucket), Key: oss.Ptr(key), Body: io.NewSectionReader(file, 0, length), ContentLength: oss.Ptr(length), ContentType: oss.Ptr("video/mp4"), Acl: oss.ObjectACLPrivate}
	result, err := store.internal.PutObject(ctx, request, options...)
	if err != nil {
		return imageObjectMetadata{}, err
	}
	if oss.ToString(result.VersionId) == "" {
		return imageObjectMetadata{}, errors.New("OSS 写入未返回 VersionID")
	}
	return store.HeadVersion(ctx, key, oss.ToString(result.VersionId), oss.ToString(result.ETag))
}
func videoReferenceURL(ctx context.Context, store imageStore, key string) (string, error) {
	target, ok := store.(*ossImageStore)
	if !ok {
		return "", safeMessageError{message: "视频生成需要 OSS 存储"}
	}
	copy := *target
	copy.ttl = 2 * time.Hour
	url, _, err := copy.SignedURL(ctx, key, "")
	return url, err
}
