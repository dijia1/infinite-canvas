package router

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
	"github.com/shopspring/decimal"
)

const trimFixtureSource = "video-trim-source"

func setupVideoTrimFixture(t *testing.T) (owner string, savedObjects func() int) {
	t.Helper()
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is provided by the production image", tool)
		}
	}
	source := filepath.Join(t.TempDir(), "source.mp4")
	if output, err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=25",
		"-f", "lavfi", "-i", "sine=frequency=600", "-t", "3", "-c:v", "libx264", "-c:a", "aac", source).CombinedOutput(); err != nil {
		t.Fatalf("create video fixture: %v %s", err, output)
	}
	original, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	objects := map[string][]byte{"/test/source.mp4": original}
	ossServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("ETag", `"fixture-etag"`)
		w.Header().Set("x-oss-version-id", "v1")
		switch r.Method {
		case http.MethodPut:
			if r.Header.Get("x-oss-object-acl") != "private" || r.URL.Path == "/test/source.mp4" {
				t.Error("must write a new private OSS object")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var err error
			objects[r.URL.Path], err = io.ReadAll(r.Body)
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
			}
		case http.MethodGet, http.MethodHead:
			if r.URL.Path == "/test/source.mp4" && r.Method == http.MethodGet && r.Header.Get("Authorization") != "" {
				if r.URL.Query().Get("versionId") != "v1" || r.Header.Get("If-Match") != `"fixture-etag"` {
					t.Error("server must read the bound source version")
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
			}
			content, exists := objects[r.URL.Path]
			if !exists {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			http.ServeContent(w, r, "video.mp4", time.Time{}, bytes.NewReader(content))
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(ossServer.Close)
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage, config.Cfg.OSSRegion, config.Cfg.OSSBucket = "oss", "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = ossServer.URL, ossServer.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret, config.Cfg.OSSSignedURLTTL = "fixture", "fixture", "15m"
	config.Cfg.AIVideoTaskTimeout = "30m"
	owner = fixtureUID("video-trim-owner")
	if _, err := repository.SaveMedia(model.Media{
		ID: trimFixtureSource, OwnerUID: owner, Source: model.MediaSourceUpload, ObjectKey: "source.mp4",
		ObjectVersionID: "v1", ObjectETag: `"fixture-etag"`, ContentType: "video/mp4", Bytes: int64(len(original)),
		Width: 320, Height: 180, Duration: 3, Filename: "测试视频.mp4", Title: "测试视频",
	}); err != nil {
		t.Fatal(err)
	}
	saveServiceSettingsForTest(t, model.Settings{AI: model.AISettings{
		VideoProviderID: "trim-fixture", Providers: []model.AIProvider{{
			ID: "trim-fixture", Name: "测试视频模型", Type: "maizi-video-seedance-2-5-flash", Enabled: true,
			Config:       json.RawMessage(`{"apiKey":"fixture","model":"doubao-seedance-2.5-flash"}`),
			AspectRatios: []string{"16:9"},
			VideoPrices:  []model.ImageResolutionPrice{{Resolution: "480p", Amount: decimal.NewFromInt(1)}},
		}},
	}})
	return owner, func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(objects)
	}
}

func TestVideoTrimPersistsPlayableClipAndAcceptsItForGeneration(t *testing.T) {
	owner, objectCount := setupVideoTrimFixture(t)
	path := "/api/v1/media/" + trimFixtureSource + "/trim"
	for _, check := range []struct{ owner, body, message string }{
		{fixtureUID("other-video-trim-owner"), `{"startMs":300,"endMs":2100}`, "无权访问"},
		{owner, `{"startMs":2100,"endMs":300}`, "结束时间必须大于"},
		{owner, `{"startMs":300,"endMs":3200}`, "超过原视频时长"},
		{owner, `{"startMs":300,"endMs":2100,"url":"https://example.invalid/video"}`, "参数无效"},
	} {
		result := decodeCanvasResponse(t, canvasRequest(t, http.MethodPost, path, check.owner, check.body))
		if result.Code == 0 || !strings.Contains(result.Msg, check.message) {
			t.Fatalf("unexpected validation response: %+v", result)
		}
	}
	if objectCount() != 1 {
		t.Fatal("invalid trims must not save output")
	}
	result := decodeCanvasResponse(t, canvasRequest(t, http.MethodPost, path, owner, `{"startMs":300,"endMs":2100}`))
	var clip service.MediaAccess
	if err := json.Unmarshal(result.Data, &clip); result.Code != 0 || err != nil || clip.MediaID == "" || clip.MediaID == trimFixtureSource {
		t.Fatalf("trim failed: %+v %v", result, err)
	}
	if clip.Duration < 1.76 || clip.Duration > 1.84 || clip.Width != 320 || clip.Height != 180 || clip.Bytes <= 0 || clip.VideoGeneration != nil {
		t.Fatalf("unexpected clip metadata: %+v", clip)
	}
	response, err := http.Get(clip.URL)
	if err != nil {
		t.Fatal(err)
	}
	content, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || response.StatusCode != http.StatusOK || int64(len(content)) != clip.Bytes || bytes.Index(content, []byte("moov")) >= bytes.Index(content, []byte("mdat")) {
		t.Fatalf("saved result not readable as faststart MP4: %s, %v", response.Status, err)
	}
	saved := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(saved, content, 0600); err != nil {
		t.Fatal(err)
	}
	if output, err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-i", saved, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-").CombinedOutput(); err != nil {
		t.Fatalf("cannot decode the saved video and audio: %v %s", err, output)
	}

	board := fmt.Sprintf(`{"id":"trim-save","title":"截取验收","document":{"nodes":[{"id":"original","type":"video","title":"原视频","position":{"x":0,"y":0},"width":320,"height":180,"metadata":{"mediaId":%s}},{"id":"clip","type":"video","title":"片段","position":{"x":416,"y":0},"width":320,"height":180,"metadata":{"mediaId":%s}}],"connections":[],"backgroundMode":"lines","showImageInfo":false,"viewport":{"x":0,"y":0,"k":1}}}`, strconv.Quote(trimFixtureSource), strconv.Quote(clip.MediaID))
	created := decodeCanvasResponse(t, canvasRequest(t, http.MethodPost, "/api/v1/canvas/projects", owner, board))
	reloaded := decodeCanvasResponse(t, canvasRequest(t, http.MethodGet, "/api/v1/canvas/projects/trim-save", owner, ""))
	if created.Code != 0 || reloaded.Code != 0 || !bytes.Contains(reloaded.Data, []byte(clip.MediaID)) {
		t.Fatalf("the clip was not retained by the board: %+v %+v", created, reloaded)
	}
	item, found, err := repository.GetMedia(clip.MediaID)
	if err != nil || !found || item.ExpiresAt != nil || item.ObjectVersionID != "v1" {
		t.Fatalf("the clip does not have a retained object version: %+v %v", item, err)
	}
	request := fmt.Sprintf(`{"providerId":"trim-fixture","clientRequestId":"trim-reference","prompt":"test","seconds":5,"size":"16:9","resolution":"480p","videoMediaIds":[%s]}`, strconv.Quote(clip.MediaID))
	task := decodeCanvasResponse(t, canvasRequest(t, http.MethodPost, "/api/v1/videos", owner, request))
	if task.Code != 0 {
		t.Fatalf("generation did not accept the saved video reference: %+v", task)
	}
}
