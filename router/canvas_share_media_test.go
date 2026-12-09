package router

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func TestCanvasCopyDeliverySharesFilesAndKeepsOriginWithReuseDisabled(t *testing.T) {
	const count = 40
	const version, etag = "original-version", `"original-etag"`
	const copyVersion, copyETag = "copy-version", `"copy-etag"`
	var sourceHeads, copies, targetHeads atomic.Int32
	var missingVersion atomic.Bool
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodHead && r.URL.Query().Get("versionId") == version && r.Header.Get("If-Match") == etag:
			sourceHeads.Add(1)
			if missingVersion.Load() {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("x-oss-version-id", version)
			w.Header().Set("ETag", etag)
		case r.Method == http.MethodHead && r.URL.Query().Get("versionId") == copyVersion:
			targetHeads.Add(1)
			w.Header().Set("x-oss-version-id", copyVersion)
			w.Header().Set("ETag", copyETag)
		case r.Method == http.MethodPut && strings.Contains(r.Header.Get("x-oss-copy-source"), "versionId="+version) &&
			r.Header.Get("x-oss-copy-source-if-match") == etag:
			copies.Add(1)
			w.Header().Set("Content-Type", "application/xml")
			w.Header().Set("x-oss-version-id", copyVersion)
			_, _ = fmt.Fprintf(w, "<CopyObjectResult><ETag>%s</ETag></CopyObjectResult>", copyETag)
		default:
			t.Errorf("unexpected OSS call: %s %s", r.Method, r.URL.RequestURI())
			http.Error(w, "unexpected request", http.StatusBadRequest)
		}
	}))
	t.Cleanup(mock.Close)
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.MediaStorage = "oss"
	config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "test"
	config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = mock.URL, mock.URL
	config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret = "fixture", "fixture"
	config.Cfg.OSSSignedURLTTL = "15m"
	config.Cfg.CanvasShareReuseFilesEnabled = true

	owner, publicOwner := fixtureUID("shared-asset-sender"), fixtureUID("shared-asset-public-owner")
	members := make([]model.PortalMember, 6)
	recipients := make([]string, 0, len(members))
	for i := range members {
		uid := fixtureUID(fmt.Sprintf("shared-asset-recipient-%d", i))
		members[i] = model.PortalMember{UserUID: uid, Enabled: true}
		recipients = append(recipients, uid)
	}
	if err := repository.UpsertPortalMembers(members); err != nil {
		t.Fatal(err)
	}
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}

	sources := make([]model.Media, 0, count)
	nodes := make([]string, 0, count+1)
	for i := range count {
		id := fmt.Sprintf("copy-delivery-resource-%02d", i)
		kind, contentType, filename := "image", "image/png", "image.png"
		if i%2 == 1 {
			kind, contentType, filename = "video", "video/mp4", "video.mp4"
		}
		item := model.Media{
			ID: id, OwnerUID: owner, ObjectKey: "copy-delivery/" + id + "/" + filename, ObjectVersionID: version, ObjectETag: etag,
			Source: model.MediaSourceGenerated, ContentType: contentType, Bytes: 1024, Filename: filename, Title: id,
		}
		metadata := fmt.Sprintf(`{"mediaId":%q}`, id)
		if i == 0 {
			item.OwnerUID = publicOwner
			metadata = `{"publicImageId":"copy-delivery-public"}`
		}
		sources = append(sources, item)
		nodes = append(nodes, fmt.Sprintf(`{"id":"n%d","type":%q,"title":%q,"position":{"x":0,"y":0},"width":100,"height":80,"metadata":%s}`, i, kind, id, metadata))
	}
	nodes = append(nodes, strings.Replace(nodes[1], `"n1"`, `"repeated-video"`, 1))
	if err := db.Create(&sources).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.PublicImage{ID: "copy-delivery-public", MediaID: sources[0].ID}).Error; err != nil {
		t.Fatal(err)
	}
	reservation := model.MediaUploadIntent{ID: "share-source-reservation", ObjectKey: sources[1].ObjectKey, CompletedMediaID: sources[1].ID, Intent: repository.InternalMediaUploadIntent}
	if err := db.Create(&reservation).Error; err != nil {
		t.Fatal(err)
	}
	const sourceProject = "shared-media-delivery-canvas"
	const projectPath = "/api/v1/canvas/projects/" + sourceProject
	ok := func(method, route, actor, body string) json.RawMessage {
		t.Helper()
		return requireCanvasMaterialResponse(t, method, route, actor, body, http.StatusOK)
	}
	document := `{"nodes":[` + strings.Join(nodes, ",") + `],"connections":[],"backgroundMode":"lines","showImageInfo":false,"viewport":{"x":0,"y":0,"k":1}}`
	ok("POST", "/api/v1/canvas/projects", owner, fmt.Sprintf(`{"id":%q,"title":"共用素材测试","document":%s}`, sourceProject, document))

	send := func(uids []string, wantStatus string) []service.CanvasShareDelivery {
		t.Helper()
		targets, _ := json.Marshal(uids)
		raw := ok("POST", projectPath+"/share", owner, fmt.Sprintf(`{"revision":1,"recipientUserUids":%s}`, targets))
		var response service.CanvasShareResult
		if err := json.Unmarshal(raw, &response); err != nil || len(response.Deliveries) != len(uids) {
			t.Fatalf("unexpected response %s: %v", raw, err)
		}
		for i, delivery := range response.Deliveries {
			if delivery.RecipientUserUID != uids[i] || delivery.Status != wantStatus || (wantStatus == "shared" && delivery.ProjectID == "") {
				t.Fatalf("unexpected delivery: %+v", delivery)
			}
		}
		return response.Deliveries
	}
	checkCalls := func(wantSource, wantCopy, wantTarget int32) {
		t.Helper()
		if heads, copyCalls, checks := sourceHeads.Swap(0), copies.Swap(0), targetHeads.Swap(0); heads != wantSource || copyCalls != wantCopy || checks != wantTarget {
			t.Fatalf("OSS calls head/source=%d copy=%d head/target=%d, want %d/%d/%d", heads, copyCalls, checks, wantSource, wantCopy, wantTarget)
		}
	}
	missingVersion.Store(true)
	send(recipients[:5], "failed")
	checkCalls(1, 0, 0)
	for _, uid := range recipients[:5] {
		projects, err := repository.ListCanvasProjects(uid)
		if err != nil || len(projects) != 0 {
			t.Fatalf("failed verification published a project: %+v %v", projects, err)
		}
	}
	missingVersion.Store(false)
	shared := send(recipients[:5], "shared")
	checkCalls(count, 0, 0)
	config.Cfg.CanvasShareReuseFilesEnabled = false
	if retry := send(recipients[:5], "shared"); !slices.Equal(retry, shared) {
		t.Fatal("retry changed the existing deliveries")
	}
	checkCalls(0, 0, 0)
	copied := send(recipients[5:], "shared")
	checkCalls(count, count, count)

	seen := make(map[string]bool)
	for _, delivery := range append(shared, copied...) {
		reused := delivery.RecipientUserUID != recipients[5]
		for _, kind := range []string{"image", "video"} {
			var catalog struct {
				Items []model.Media
			}
			raw := ok("GET", "/api/v1/private-images?kind="+kind, delivery.RecipientUserUID, "")
			if err := json.Unmarshal(raw, &catalog); err != nil || len(catalog.Items) != count/2 {
				t.Fatalf("unexpected %s catalog %s: %v", kind, raw, err)
			}
			for _, entry := range catalog.Items {
				if entry.ReceivedFromShare == nil || !*entry.ReceivedFromShare || entry.Source != model.MediaSourceUpload || seen[entry.ID] {
					t.Fatalf("invalid received asset: %+v", entry)
				}
				seen[entry.ID] = true
				item, found, err := repository.GetMedia(entry.ID)
				if err != nil || !found || item.OwnerUID != delivery.RecipientUserUID || item.ID == item.Title {
					t.Fatalf("invalid recipient asset: %+v %v", item, err)
				}
				if reused {
					if item.ObjectVersionID != version || item.ObjectETag != etag || !strings.HasPrefix(item.ObjectKey, "copy-delivery/"+item.Title+"/") {
						t.Fatalf("source identity changed: %+v", item)
					}
				} else if item.ObjectVersionID != copyVersion || item.ObjectETag != copyETag || strings.HasPrefix(item.ObjectKey, "copy-delivery/") {
					t.Fatalf("expected independent copied file: %+v", item)
				}
			}
		}
	}
	var after model.MediaUploadIntent
	if err := db.First(&after, "id = ?", reservation.ID).Error; err != nil || after.CompletedMediaID != reservation.CompletedMediaID || after.CompletedAt != reservation.CompletedAt {
		t.Fatalf("source upload reservation changed: %+v %v", after, err)
	}
}
