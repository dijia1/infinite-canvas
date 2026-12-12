package service

import (
	"context"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"
)

const defaultGenerationWait = 30 * time.Minute

func generationTimeout(name, value string, fallback time.Duration) (time.Duration, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback, nil
	}
	timeout, err := time.ParseDuration(value)
	if err != nil || timeout <= 0 {
		return 0, fmt.Errorf("%s 必须是大于 0 的有效时间，例如 %s", name, fallback)
	}
	return timeout, nil
}

// Only polling and saving may retry this way. A new submission requires
// positive evidence that the previous attempt never reached the provider.
func generationRetry(failures int) (delay time.Duration, pause bool) {
	return time.Duration(failures) * 12 * time.Second, failures >= 5
}

// Stop taking new work on drain, but keep the parent context for in-flight
// calls. Image leases renew during a full run; video claims cover one step.
func startGenerationPool[T any](parent context.Context, kind string, concurrency int, timeout, idle time.Duration,
	claim func(time.Time) (T, bool, error), execute func(context.Context, T) error, background ...func(context.Context),
) func() {
	admission, cancel := context.WithCancel(parent)
	var wg sync.WaitGroup
	for _, run := range background {
		wg.Go(func() { run(admission) })
	}
	for index := 0; index < concurrency; index++ {
		wg.Go(func() {
			for admission.Err() == nil && !workersStopping() {
				item, found, err := claim(time.Now().UTC())
				if err != nil {
					log.Printf("%s task worker %d claim failed: %v", kind, index+1, err)
					if !waitForWorker(admission, time.Second) {
						return
					}
					continue
				}
				if !found {
					if !waitForWorker(admission, idle) {
						return
					}
					continue
				}
				ctx, stop := context.WithTimeout(parent, timeout)
				err = execute(ctx, item)
				stop()
				if err != nil {
					log.Printf("%s task worker %d failed: %v", kind, index+1, err)
				}
			}
		})
	}
	return func() { cancel(); wg.Wait() }
}

func waitForWorker(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
