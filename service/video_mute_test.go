package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/google/uuid"
)

func muteTestDocument(t *testing.T, metadata map[string]any) []byte {
	t.Helper()
	var doc map[string]any
	if err := json.Unmarshal(testValidCanvasDocument("unused"), &doc); err != nil {
		t.Fatal(err)
	}
	node := doc["nodes"].([]any)[0].(map[string]any)
	node["id"], node["type"], node["metadata"] = "video-node", "video", metadata
	out, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCanvasVideoMuteRecoversLostCloudResponseAndRetainsBothVersions(t *testing.T) {
	ctx := context.Background()
	owner := PortalUser{UID: "video-mute-owner"}
	source := model.Media{
		ID: "video-mute-source", OwnerUID: owner.UID, Source: model.MediaSourceUpload, ObjectKey: "source.mp4",
		ObjectVersionID: "v1", ObjectETag: `"fixture-etag"`, ContentType: "video/mp4", Bytes: 1000,
		Width: 320, Height: 180, Duration: 3, Title: "原视频",
	}
	const projectID = "video-mute-project"
	requestID := uuid.NewString()
	pending := muteTestDocument(t, map[string]any{"mediaId": source.ID, "videoMuteRequestId": requestID})
	if _, err := repository.SaveMedia(source); err != nil {
		t.Fatal(err)
	}
	saveTestCanvasProject(t, projectID, owner.UID, pending)

	var submissions atomic.Int32
	var hasOutput atomic.Bool
	var sourceInput, targetOutput string
	ossServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", source.ObjectETag)
		w.Header().Set("x-oss-version-id", "v1")
		switch {
		case r.Method == http.MethodHead && (r.URL.Path == "/test/source.mp4" || r.URL.Path == sourceInput || (hasOutput.Load() && r.URL.Path == targetOutput)):
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", "900")
		case r.Method == http.MethodGet && r.URL.Query().Get("x-oss-process") == "video/info":
			if r.URL.Query().Get("versionId") != "v1" || r.Header.Get("If-Match") != source.ObjectETag {
				t.Error("media probe must use the recorded version")
			}
			audio := "[]"
			if r.URL.Path == "/test/source.mp4" {
				audio = `[{"CodecName":"aac"},{"CodecName":"aac"}]`
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"Duration":3,"VideoWidth":320,"VideoHeight":180,"VideoStreams":[{"CodecName":"h264"}],"AudioStreams":%s}`, audio)
		case r.Method == http.MethodPut && r.URL.Path == sourceInput:
			if r.Header.Get("x-oss-copy-source") != "/test/source.mp4?versionId=v1" ||
				r.Header.Get("x-oss-copy-source-if-match") != source.ObjectETag || r.Header.Get("x-oss-object-acl") != "private" {
				t.Errorf("copy must read the recorded version and write a private object")
			}
			fmt.Fprint(w, `<CopyObjectResult><ETag>"fixture-etag"</ETag><LastModified>2026-11-01T00:00:00.000Z</LastModified></CopyObjectResult>`)
		case r.Method == http.MethodPost && r.URL.Path == sourceInput:
			submissions.Add(1)
			body, _ := io.ReadAll(io.LimitReader(r.Body, 65536))
			want := "video/convert,f_mp4,vcodec_copy,an_1|sys/saveas,b_dGVzdA,o_" + base64.RawURLEncoding.EncodeToString([]byte(strings.TrimPrefix(targetOutput, "/test/")))
			if !strings.Contains(string(body), want) {
				t.Errorf("unexpected transform form %q", body)
			}
			hasOutput.Store(true)
			// Simulate OSS completing the job while the caller loses its receipt.
			w.WriteHeader(http.StatusBadGateway)
		case r.Method == http.MethodGet && r.URL.Query().Has("versions"):
			fmt.Fprint(w, `<ListVersionsResult><IsTruncated>false</IsTruncated></ListVersionsResult>`)
		case r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(ossServer.Close)
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage, config.Cfg.OSSRegion, config.Cfg.OSSBucket = "oss", "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = ossServer.URL, ossServer.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret, config.Cfg.OSSSignedURLTTL, config.Cfg.OSSIMMProject = "fixture", "fixture", "15m", "test-imm"

	input := VideoMuteInput{NodeID: "video-node", MediaID: source.ID}
	if _, err := StartCanvasVideoMute(ctx, owner, projectID, uuid.NewString(), input); err == nil {
		t.Fatal("a request not present on the node must not start")
	}
	for range 2 {
		view, err := StartCanvasVideoMute(ctx, owner, projectID, requestID, input)
		if err != nil || view.Status != "queued" {
			t.Fatalf("start: %+v %v", view, err)
		}
	}
	if _, err := GetCanvasVideoMute(ctx, PortalUser{UID: "other-owner"}, projectID, requestID); !errors.Is(err, ErrVideoMuteNotFound) {
		t.Fatalf("other user's query: %v", err)
	}
	runStep := func() {
		t.Helper()
		task, found, err := repository.ClaimVideoMuteTask(ctx, time.Now().UTC().Add(2*time.Minute))
		if err != nil || !found || task.ID != requestID {
			t.Fatalf("claim: %+v %t %v", task, found, err)
		}
		sourceInput, targetOutput = "/test/"+task.SourceKey, "/test/"+task.TargetKey
		if err := processVideoMuteStep(ctx, task, func(model.VideoMuteTask) (string, error) {
			t.Fatal("OSS did not return a cloud task ID")
			return "", nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	runStep()
	view, err := GetCanvasVideoMute(ctx, owner, projectID, requestID)
	if err != nil || view.Status != "uncertain" {
		t.Fatalf("lost reply: %+v %v", view, err)
	}
	runStep()
	view, err = GetCanvasVideoMute(ctx, owner, projectID, requestID)
	if err != nil || view.Status != "succeeded" || view.Result == nil || view.Result.MediaID == source.ID || view.Result.Duration != 3 || submissions.Load() != 1 {
		t.Fatalf("result: %+v %v, submissions=%d", view, err, submissions.Load())
	}
	muted := view.Result.MediaID
	for index, current := range []string{muted, source.ID, muted} {
		document := muteTestDocument(t, map[string]any{"mediaId": current, "videoOriginalMediaId": source.ID, "videoMutedMediaId": muted})
		if _, _, err := UpdateCanvasProject(ctx, owner, projectID, CanvasProjectUpdateInput{Revision: index + 1, Title: projectID, Document: document}, ""); err != nil {
			t.Fatalf("save version %s: %v", current, err)
		}
		for _, id := range []string{source.ID, muted} {
			item, found, err := repository.GetMedia(id)
			if err != nil || !found || item.ExpiresAt != nil {
				t.Fatalf("both versions must remain referenced: %s found=%v expires=%v err=%v", id, found, item.ExpiresAt, err)
			}
		}
	}
	foreign := source
	foreign.ID, foreign.OwnerUID, foreign.ObjectKey = "video-mute-foreign", "other-owner", "foreign.mp4"
	if _, err := repository.SaveMedia(foreign); err != nil {
		t.Fatal(err)
	}
	document := muteTestDocument(t, map[string]any{"mediaId": muted, "videoOriginalMediaId": foreign.ID, "videoMutedMediaId": muted})
	if _, _, err := UpdateCanvasProject(ctx, owner, projectID, CanvasProjectUpdateInput{Revision: 4, Title: projectID, Document: document}, ""); err == nil {
		t.Fatal("inactive version must be owned by the canvas owner")
	}
}

func TestCanvasVideoMuteShareUsesOnlyActiveVersion(t *testing.T) {
	doc := muteTestDocument(t, map[string]any{
		"mediaId": "quiet", "videoOriginalMediaId": "audible", "videoMutedMediaId": "quiet", "videoHasAudio": false,
	})
	document, ids, err := canvasShareDocument(doc)
	if err != nil || len(ids) != 1 || ids[0] != "quiet" {
		t.Fatalf("share sources: %v %v", ids, err)
	}
	if err := rewriteCanvasShareMedia(document, map[string]string{"quiet": "recipient-quiet"}); err != nil {
		t.Fatal(err)
	}
	node := document["nodes"].([]any)[0].(map[string]any)
	metadata := node["metadata"].(map[string]any)
	if metadata["mediaId"] != "recipient-quiet" || metadata["videoHasAudio"] != false ||
		metadata["videoOriginalMediaId"] != nil || metadata["videoMutedMediaId"] != nil {
		t.Fatalf("share metadata: %#v", metadata)
	}
	doc = muteTestDocument(t, map[string]any{"mediaId": "audible", "videoMuteRequestId": uuid.NewString()})
	if _, _, err := canvasShareDocument(doc); err == nil {
		t.Fatal("cannot share while the video mute is pending")
	}
}
