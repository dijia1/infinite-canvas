package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/basketikun/infinite-canvas/repository"
)

// Retain completion state for retries and clean up unfinished objects in batches.
func cleanupExpiredMediaUploadIntents(ctx context.Context, current time.Time, store imageStore) error {
	var failures []error
	after := ""
	for {
		if ctx.Err() != nil || workersStopping() {
			return errors.Join(append(failures, ctx.Err())...)
		}
		items, err := repository.ListMediaUploadCleanupCandidates(current, after)
		if err != nil {
			return err
		}
		if len(items) == 0 {
			break
		}
		for _, item := range items {
			if ctx.Err() != nil || workersStopping() {
				return errors.Join(append(failures, ctx.Err())...)
			}
			after = item.ID
			deleteCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			err := cleanupMediaUploadIntent(deleteCtx, store, item.ID, current)
			cancel()
			if err != nil {
				failures = append(failures, fmt.Errorf("upload cleanup intent %s: %w", item.ID, err))
			}
		}
	}
	return errors.Join(failures...)
}

func StartMediaUploadIntentRetention(ctx context.Context) func() {
	return startPeriodicWorker(ctx, time.Minute, "media upload intent", func(ctx context.Context, current time.Time) error {
		store, err := newImageStore()
		if err != nil {
			return err
		}
		return cleanupExpiredMediaUploadIntents(ctx, current, store)
	})
}
