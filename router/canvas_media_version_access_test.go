package router

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

const testCanvasMediaVersion = "bound-version"
const testCanvasMediaETag = `"bound-etag"`

func TestSharedCanvasMediaRoutesReuseBoundOSSVersions(t *testing.T) {
	const mediaCount = 369
	var heads atomic.Int32
	oss := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead {
			heads.Add(1)
			time.Sleep(10 * time.Millisecond)
		}
		version := r.URL.Query().Get("versionId")
		if version != "" && version != testCanvasMediaVersion {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("ETag", testCanvasMediaETag)
		w.Header().Set("x-oss-version-id", testCanvasMediaVersion)
		w.Header().Set("Content-Length", "0")
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(oss.Close)
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = oss.URL, oss.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret = "fixture", "fixture"
	config.Cfg.OSSSignedURLTTL = "15m"

	owner, watcher := fixtureUID("bulk-version-owner"), fixtureUID("bulk-version-watcher")
	const projectID = "bulk-version-canvas"
	path := "/api/v1/canvas/shared/" + owner + "/" + projectID
	get := func(route, actor string) json.RawMessage {
		t.Helper()
		return requireCanvasMaterialResponse(t, http.MethodGet, path+route, actor, "", http.StatusOK)
	}
	if err := repository.UpsertPortalMembers([]model.PortalMember{{UserUID: watcher, Enabled: true}}); err != nil {
		t.Fatal(err)
	}
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	media := make([]model.Media, 0, mediaCount)
	nodes := make([]string, 0, mediaCount)
	for i := range mediaCount {
		id := fmt.Sprintf("bulk-version-media-%03d", i)
		kind, contentType := "image", "image/png"
		if i%2 == 1 {
			kind, contentType = "video", "video/mp4"
		}
		media = append(media, model.Media{
			ID: id, ObjectKey: "media/" + id, OwnerUID: owner, Source: model.MediaSourceUpload,
			ObjectVersionID: testCanvasMediaVersion, ObjectETag: testCanvasMediaETag, ContentType: contentType,
		})
		nodes = append(nodes, fmt.Sprintf(`{"id":"node-%d","type":%q,"title":%q,"position":{"x":0,"y":0},"width":100,"height":80,"metadata":{"mediaId":%q}}`, i, kind, id, id))
	}
	if err := db.Create(&media).Error; err != nil {
		t.Fatal(err)
	}
	document := `{"nodes":[` + strings.Join(nodes, ",") + `],"connections":[],"backgroundMode":"lines","showImageInfo":false,"viewport":{"x":0,"y":0,"k":1}}`
	requireCanvasMaterialResponse(t, http.MethodPost, "/api/v1/canvas/projects", owner, fmt.Sprintf(`{"id":%q,"title":"批量素材","document":%s}`, projectID, document), http.StatusOK)
	requireCanvasMaterialResponse(t, http.MethodPost, path+"/sharing", owner, "", http.StatusOK)
	requireCanvasMaterialResponse(t, http.MethodPost, path+"/members", owner, fmt.Sprintf(`{"recipientUserUids":[%q]}`, watcher), http.StatusOK)

	graph := func() map[string]service.MediaAccess {
		t.Helper()
		var items map[string]service.MediaAccess
		if err := json.Unmarshal(get("/media-access", watcher), &items); err != nil || len(items) != mediaCount {
			t.Fatalf("batch returned %d items, want %d: %v", len(items), mediaCount, err)
		}
		return items
	}
	wantHeads := func(want int32) {
		t.Helper()
		if got := heads.Swap(0); got != want {
			t.Fatalf("OSS HEAD requests = %d, want %d", got, want)
		}
	}
	started := time.Now()
	first := graph()
	t.Logf("bulk media access: %d items in %s, %d HEAD requests", len(first), time.Since(started), heads.Load())
	wantHeads(0)
	for _, item := range media {
		checkCanvasMediaSignature(t, first[item.ID].URL, testCanvasMediaVersion, "")
		checkCanvasMediaSignature(t, first[item.ID].PreviewURL, testCanvasMediaVersion, strings.Split(item.ContentType, "/")[0]+"/")
	}

	setIdentity := func(items []model.Media, fields map[string]any) {
		t.Helper()
		ids := make([]string, 0, len(items))
		for _, item := range items {
			ids = append(ids, item.ID)
		}
		if err := db.Model(&model.Media{}).Where("id IN ?", ids).Updates(fields).Error; err != nil {
			t.Fatal(err)
		}
	}
	setIdentity(media[:2], map[string]any{"object_version_id": ""})
	setIdentity(media[2:4], map[string]any{"object_etag": ""})
	setIdentity(media[4:5], map[string]any{"object_version_id": "", "object_etag": ""})
	legacy := graph()
	wantHeads(10)
	for _, item := range media[:5] {
		checkCanvasMediaSignature(t, legacy[item.ID].URL, testCanvasMediaVersion, "")
	}
	graph()
	wantHeads(0)

	const missingVersion = "removed-version"
	setIdentity(media[:2], map[string]any{"object_version_id": missingVersion})
	missing := graph()
	for _, item := range media[:2] {
		address := missing[item.ID].URL
		checkCanvasMediaSignature(t, address, missingVersion, "")
		checkCanvasMediaSignature(t, missing[item.ID].PreviewURL, missingVersion, strings.Split(item.ContentType, "/")[0]+"/")
		response, err := oss.Client().Get(address)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusNotFound {
			t.Fatalf("missing %s version read returned %d", item.ContentType, response.StatusCode)
		}
	}
	var materials []service.CanvasMaterialView
	if err := json.Unmarshal(get("/materials", owner), &materials); err != nil || len(materials) != mediaCount {
		t.Fatalf("sidebar returned %d items, want %d: %v", len(materials), mediaCount, err)
	}
	for _, item := range materials {
		version := testCanvasMediaVersion
		if item.ID == media[0].ID || item.ID == media[1].ID {
			version = missingVersion
		}
		checkCanvasMediaSignature(t, item.PreviewURL, version, strings.Split(item.ContentType, "/")[0]+"/")
	}
	wantHeads(0)
	requireCanvasMaterialResponse(t, http.MethodDelete, path+"/members/"+watcher, owner, "", http.StatusOK)
	for _, route := range []string{"/media-access", "/materials"} {
		requireCanvasMaterialResponse(t, http.MethodGet, path+route, watcher, "", http.StatusNotFound)
	}
	wantHeads(0)
}

func checkCanvasMediaSignature(t *testing.T, address, version, processPrefix string) {
	t.Helper()
	parsed, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	params := parsed.Query()
	if params.Get("versionId") != version || params.Get("x-oss-signature") == "" {
		t.Fatalf("expected a signed URL for version %q, got version %q", version, params.Get("versionId"))
	}
	process := params.Get("x-oss-process")
	if (processPrefix == "" && process != "") || !strings.HasPrefix(process, processPrefix) {
		t.Fatalf("processing = %q, expected prefix %q", process, processPrefix)
	}
}
