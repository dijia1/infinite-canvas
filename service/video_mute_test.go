package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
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

func TestCanvasVideoMuteRecoversLostUploadResponseAndRetainsBothVersions(t *testing.T) {
	original := makeMuteTestVideo(t)
	ctx := context.Background()
	owner := PortalUser{UID: "video-mute-owner"}
	source := model.Media{
		ID: "video-mute-source", OwnerUID: owner.UID, Source: model.MediaSourceUpload, ObjectKey: owner.UID + ".mp4",
		ObjectVersionID: "v1", ObjectETag: `"fixture-etag"`, ContentType: "video/mp4", Bytes: int64(len(original)),
		Width: 320, Height: 180, Duration: 3, Title: "原视频",
	}
	const projectID = "video-mute-project"
	requestID := uuid.NewString()
	pending := muteTestDocument(t, map[string]any{"mediaId": source.ID, "videoMuteRequestId": requestID})
	if _, err := repository.SaveMedia(source); err != nil {
		t.Fatal(err)
	}
	saveTestCanvasProject(t, projectID, owner.UID, pending)

	store := setupMuteTestStore(t, source.ObjectKey, original, true)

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
		if err := processVideoMuteTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	runStep()
	view, err := GetCanvasVideoMute(ctx, owner, projectID, requestID)
	if err != nil || view.Status != "processing" {
		t.Fatalf("lost reply: %+v %v", view, err)
	}
	runStep()
	view, err = GetCanvasVideoMute(ctx, owner, projectID, requestID)
	writes, output := store.result()
	if err != nil || view.Status != "succeeded" || view.Result == nil || view.Result.MediaID == source.ID || view.Result.Duration != 3 || writes != 1 {
		t.Fatalf("result: %+v %v, uploads=%d", view, err, writes)
	}
	if view.Result.Width != source.Width || view.Result.Height != source.Height {
		t.Fatalf("unexpected video size: %+v", view.Result)
	}
	assertMutedTestVideo(t, original, output)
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
	owner := newID("mute-share-owner")
	mediaID := newID("quiet")
	if _, err := repository.SaveMedia(model.Media{ID: mediaID, OwnerUID: owner, ObjectKey: mediaID + ".mp4", ContentType: "video/mp4"}); err != nil {
		t.Fatal(err)
	}
	doc := muteTestDocument(t, map[string]any{
		"mediaId": mediaID, "videoOriginalMediaId": "audible", "videoMutedMediaId": mediaID, "videoHasAudio": false, "videoMuteRequestId": uuid.NewString(),
	})
	plan, err := planCanvasShare(model.CanvasProject{Document: doc}, owner)
	if err != nil {
		t.Fatal(err)
	}
	ids, _, err := plan.prepare(canvasShareAll)
	if err != nil || len(ids) != 1 || ids[0] != mediaID {
		t.Fatalf("share sources: %v %v", ids, err)
	}
	if err := rewriteCanvasShareMedia(plan.document, map[string]string{mediaID: "recipient-quiet"}); err != nil {
		t.Fatal(err)
	}
	node := plan.document["nodes"].([]any)[0].(map[string]any)
	metadata := node["metadata"].(map[string]any)
	if metadata["mediaId"] != "recipient-quiet" || metadata["videoHasAudio"] != false ||
		metadata["videoOriginalMediaId"] != nil || metadata["videoMutedMediaId"] != nil || metadata["videoMuteRequestId"] != nil {
		t.Fatalf("share metadata: %#v", metadata)
	}
}

type muteTestStore struct {
	mu     sync.Mutex
	writes int
	output []byte
}

func (store *muteTestStore) result() (int, []byte) {
	store.mu.Lock()
	defer store.mu.Unlock()
	return store.writes, store.output
}

func setupMuteTestStore(t *testing.T, sourceKey string, original []byte, loseWriteResponse bool) *muteTestStore {
	t.Helper()
	store := &muteTestStore{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		store.mu.Lock()
		defer store.mu.Unlock()
		const etag = `"fixture-etag"`
		w.Header().Set("ETag", etag)
		w.Header().Set("x-oss-version-id", "v1")
		isSource := r.URL.Path == "/test/"+sourceKey
		switch r.Method {
		case http.MethodHead, http.MethodGet:
			data := store.output
			if isSource {
				data = original
			}
			if len(data) == 0 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if r.Method == http.MethodGet && (r.URL.Query().Get("versionId") != "v1" || r.Header.Get("If-Match") != etag) {
				t.Error("reads must use the bound version")
				w.WriteHeader(http.StatusPreconditionFailed)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			http.ServeContent(w, r, "video.mp4", time.Time{}, bytes.NewReader(data))
		case http.MethodPut:
			if isSource || r.Header.Get("x-oss-object-acl") != "private" {
				t.Error("the result must be a separate private object")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			data, err := io.ReadAll(r.Body)
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			store.writes++
			store.output = data
			if loseWriteResponse {
				w.WriteHeader(http.StatusBadGateway)
			}
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(server.Close)
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage, config.Cfg.OSSRegion, config.Cfg.OSSBucket = "oss", "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = server.URL, server.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret, config.Cfg.OSSSignedURLTTL = "fixture", "fixture", "15m"
	return store
}

func makeMuteTestVideo(t *testing.T) []byte {
	t.Helper()
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is provided by the production image", tool)
		}
	}
	path := filepath.Join(t.TempDir(), "source.mp4")
	args := []string{
		"-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=25",
		"-f", "lavfi", "-i", "sine=frequency=440", "-f", "lavfi", "-i", "sine=frequency=660",
		"-t", "3", "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-c:v", "libx264", "-c:a", "aac", path,
	}
	if output, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make two-track MP4: %v %s", err, output)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return content
}

func assertMutedTestVideo(t *testing.T, original, muted []byte) {
	t.Helper()
	writeVideo := func(name string, content []byte) string {
		path := filepath.Join(t.TempDir(), name+".mp4")
		if err := os.WriteFile(path, content, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	originalPath := writeVideo("source", original)
	mutedPath := writeVideo("muted", muted)
	audioTracks := func(path string) int {
		output, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", path).Output()
		if err != nil {
			t.Fatal(err)
		}
		return len(bytes.Fields(output))
	}
	videoHash := func(path string) string {
		output, err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-i", path, "-map", "0:V:0", "-c:v", "copy", "-f", "streamhash", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(output))
	}
	if audioTracks(originalPath) != 2 || audioTracks(mutedPath) != 0 || videoHash(originalPath) != videoHash(mutedPath) {
		t.Fatal("muting must remove both audio tracks and preserve the encoded video")
	}
}

func TestCanvasVideoMuteLeavesSilentOrInvalidSourcesUntouched(t *testing.T) {
	original := makeMuteTestVideo(t)
	dir := t.TempDir()
	sourcePath, silentPath := filepath.Join(dir, "source.mp4"), filepath.Join(dir, "silent.mp4")
	if err := os.WriteFile(sourcePath, original, 0600); err != nil {
		t.Fatal(err)
	}
	if err := removeVideoAudio(context.Background(), sourcePath, silentPath); err != nil {
		t.Fatal(err)
	}
	silent, err := os.ReadFile(silentPath)
	if err != nil {
		t.Fatal(err)
	}

	for _, check := range []struct {
		name   string
		video  []byte
		status string
	}{
		{"silent", silent, "succeeded"},
		{"invalid", []byte("invalid MP4"), "failed"},
	} {
		t.Run(check.name, func(t *testing.T) {
			ctx := context.Background()
			owner := PortalUser{UID: "video-mute-" + check.name}
			source := model.Media{
				ID: owner.UID + "-source", OwnerUID: owner.UID, Source: model.MediaSourceUpload, ObjectKey: owner.UID + ".mp4",
				ObjectVersionID: "v1", ObjectETag: `"fixture-etag"`, ContentType: "video/mp4", Bytes: int64(len(check.video)),
				Width: 320, Height: 180, Duration: 3, Title: "原视频",
			}
			store := setupMuteTestStore(t, source.ObjectKey, check.video, false)
			if _, err := repository.SaveMedia(source); err != nil {
				t.Fatal(err)
			}
			projectID := owner.UID + "-project"
			requestID := uuid.NewString()
			saveTestCanvasProject(t, projectID, owner.UID, muteTestDocument(t, map[string]any{"mediaId": source.ID, "videoMuteRequestId": requestID}))
			if _, err := StartCanvasVideoMute(ctx, owner, projectID, requestID, VideoMuteInput{NodeID: "video-node", MediaID: source.ID}); err != nil {
				t.Fatal(err)
			}
			task, found, err := repository.ClaimVideoMuteTask(ctx, time.Now().UTC())
			if err != nil || !found || task.ID != requestID {
				t.Fatalf("claim: %+v %t %v", task, found, err)
			}
			if err := processVideoMuteTask(ctx, task); err != nil {
				t.Fatal(err)
			}
			view, err := GetCanvasVideoMute(ctx, owner, projectID, requestID)
			writes, _ := store.result()
			if err != nil || view.Status != check.status || writes != 0 {
				t.Fatalf("unexpected result: %+v %v uploads=%d", view, err, writes)
			}
			if check.status == "succeeded" && (view.Result == nil || view.Result.MediaID != source.ID) {
				t.Fatal("silent videos must reuse the original")
			}
			if check.status == "failed" && (view.Error == "" || view.Result != nil) {
				t.Fatal("invalid videos must fail without publishing a result")
			}
		})
	}
}
