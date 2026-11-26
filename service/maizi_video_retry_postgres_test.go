package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

func TestMaiziVideoSubmissionRetry(t *testing.T) {
	previousConfig := config.Cfg
	t.Cleanup(func() { config.Cfg = previousConfig })
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "fixture"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = "https://oss.example.invalid", "https://oss.example.invalid"
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret = "fixture", "fixture"
	config.Cfg.OSSSignedURLTTL = "15m"

	for _, tc := range []struct {
		name             string
		connectionErrors []error
		reply            string
		wantStatus       string
		wantPOSTs        int32
	}{
		{name: "first submission succeeds", reply: "accepted", wantStatus: "running", wantPOSTs: 1},
		{name: "temporary DNS and TCP failures recover", connectionErrors: []error{&net.DNSError{IsTemporary: true}, syscall.ECONNREFUSED}, reply: "accepted", wantStatus: "running", wantPOSTs: 1},
		{name: "all four attempts fail before sending", connectionErrors: []error{syscall.ECONNREFUSED, syscall.ECONNREFUSED, syscall.ECONNREFUSED, syscall.ECONNREFUSED}, wantStatus: "failed"},
		{name: "response lost after a retry reaches Maizi", connectionErrors: []error{syscall.ECONNREFUSED}, reply: "disconnect", wantStatus: "uncertain", wantPOSTs: 1},
		{name: "gateway error after sending", reply: "gateway", wantStatus: "uncertain", wantPOSTs: 1},
		{name: "missing ID after sending", reply: "missing ID", wantStatus: "uncertain", wantPOSTs: 1},
		{name: "explicit rejection after sending", reply: "rejected", wantStatus: "failed", wantPOSTs: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var dials, posts, queries atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet && r.URL.Path == "/v1/tasks/maizi-fixture-task" {
					queries.Add(1)
					fmt.Fprint(w, `{"id":"maizi-fixture-task","status":"processing","progress":20}`)
					return
				}
				if r.Method != http.MethodPost || r.URL.Path != "/v1/videos/generations" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					http.Error(w, "unexpected request", http.StatusNotFound)
					return
				}
				posts.Add(1)
				var payload struct{ Prompt string }
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Prompt != "fixture prompt" {
					t.Errorf("unexpected submission prompt %q or error %v", payload.Prompt, err)
				}
				w.Header().Set("X-Request-ID", "maizi-fixture-request")
				switch tc.reply {
				case "accepted":
					fmt.Fprint(w, `{"id":"maizi-fixture-task"}`)
				case "disconnect":
					conn, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Errorf("disconnect fixture: %v", err)
						return
					}
					conn.Close()
				case "gateway":
					http.Error(w, "bad gateway", http.StatusBadGateway)
				case "missing ID":
					fmt.Fprint(w, `{"status":"processing"}`)
				case "rejected":
					w.WriteHeader(http.StatusUnprocessableEntity)
					fmt.Fprint(w, `{"error":"fixture rejection"}`)
				}
			}))
			defer server.Close()
			transport := server.Client().Transport.(*http.Transport).Clone()
			defer transport.CloseIdleConnections()
			transport.DisableKeepAlives = true
			transport.TLSClientConfig.ServerName = server.Certificate().DNSNames[0]
			transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
				index := int(dials.Add(1)) - 1
				if index < len(tc.connectionErrors) {
					return nil, tc.connectionErrors[index]
				}
				return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
			}
			original := http.DefaultTransport
			http.DefaultTransport = transport
			t.Cleanup(func() { http.DefaultTransport = original })

			now := time.Now().UTC().Truncate(time.Microsecond)
			id := newID("video-retry-test")
			item := model.VideoGenerationTask{
				ID: id, OwnerUID: id, ClientRequestID: id, OperationLogID: id + "-operation",
				Status: "queued", ProviderType: "maizi-video-seedance",
				ProviderConfig:    `{"apiKey":"fixture-key","model":"doubao-seedance-2.0-mini"}`,
				RequestJSON:       `{"prompt":"fixture prompt","seconds":5,"size":"16:9","resolution":"720p"}`,
				InputMediaIDsJSON: "[]", ResultMediaIDsJSON: "[]", ResultURLsJSON: "[]",
				NextPollAt: now, Deadline: now.Add(time.Hour),
			}
			operation := model.OperationLog{ID: item.OperationLogID, Status: model.OperationStatusSubmitted}
			if _, err := repository.CreateVideoGenerationTask(item, operation, nil, nil); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				db, _ := repository.DB()
				db.Delete(&model.VideoGenerationTask{}, "id = ?", id)
				db.Delete(&model.OperationLog{}, "id = ?", operation.ID)
			})

			wantDelays := [...]time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second}
			for attempt := 1; ; attempt++ {
				// Claim from the database each time, just as a restarted worker does.
				claimed, found, err := repository.ClaimNextVideoGenerationTask(now)
				if err != nil || !found || claimed.ID != item.ID || claimed.Attempts != attempt-1 {
					t.Fatalf("claim %d: id=%s attempts=%d found=%t err=%v", attempt, claimed.ID, claimed.Attempts, found, err)
				}
				started := time.Now().UTC()
				if err := processVideoTaskStep(context.Background(), claimed, now); err != nil {
					t.Fatal(err)
				}
				item = readWorkerVideo(t, claimed)
				if item.Status != "queued" {
					break
				}
				if attempt > len(wantDelays) || item.Attempts != attempt || item.ClaimID != "" || item.LeaseUntil != nil {
					t.Fatalf("retry state: status=%s attempts=%d claim=%s lease=%v", item.Status, item.Attempts, item.ClaimID, item.LeaseUntil)
				}
				delay := wantDelays[attempt-1]
				if item.NextPollAt.Before(started.Add(delay).Truncate(time.Microsecond)) || item.NextPollAt.After(time.Now().UTC().Add(delay)) {
					t.Fatalf("retry %d scheduled at %s, expected delay %s", attempt, item.NextPollAt, delay)
				}
				if _, found, err := repository.ClaimNextVideoGenerationTask(item.NextPollAt.Add(-time.Millisecond)); err != nil || found {
					t.Fatalf("claimed before the retry was due: found=%t err=%v", found, err)
				}
				now = item.NextPollAt
			}

			if item.Status != tc.wantStatus || dials.Load() != int32(len(tc.connectionErrors))+tc.wantPOSTs || posts.Load() != tc.wantPOSTs {
				t.Fatalf("status=%s error=%q dials=%d posts=%d", item.Status, item.Error, dials.Load(), posts.Load())
			}
			switch tc.wantStatus {
			case "running":
				if item.ProviderTaskID != "maizi-fixture-task" || item.Attempts != 0 {
					t.Fatalf("receipt not saved: id=%s attempts=%d", item.ProviderTaskID, item.Attempts)
				}
				claimed, found, err := repository.ClaimNextVideoGenerationTask(item.NextPollAt)
				if err != nil || !found || claimed.ID != item.ID {
					t.Fatalf("claim for polling: id=%s found=%t err=%v", claimed.ID, found, err)
				}
				if err := processVideoTaskStep(context.Background(), claimed, item.NextPollAt); err != nil {
					t.Fatal(err)
				}
				if queries.Load() != 1 || posts.Load() != tc.wantPOSTs {
					t.Fatalf("after receipt: queries=%d posts=%d", queries.Load(), posts.Load())
				}
			case "failed":
				if tc.reply == "rejected" && !strings.Contains(item.Error, "fixture rejection") ||
					tc.reply == "" && (item.Error != videoSubmitConnectionFailure || item.Attempts != 4) {
					t.Fatalf("unexpected final failure: %q attempts=%d", item.Error, item.Attempts)
				}
			case "uncertain":
				if item.ErrorStage != "submit" || item.ProviderTaskID != "" {
					t.Fatalf("unexpected uncertain submission: stage=%s id=%s", item.ErrorStage, item.ProviderTaskID)
				}
				if _, found, err := repository.ClaimNextVideoGenerationTask(item.NextPollAt); err != nil || found {
					t.Fatalf("uncertain task became runnable: found=%t err=%v", found, err)
				}
			}
		})
	}
}
