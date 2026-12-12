package router

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func requireCanvasMaterialResponse(t *testing.T, method, path, actor, body string, status int) json.RawMessage {
	t.Helper()
	response := canvasRequest(t, method, path, actor, body)
	payload := decodeCanvasResponse(t, response)
	if response.Code != status || (payload.Code == 0) != (status == http.StatusOK) {
		t.Fatalf("%s %s = %d %s", method, path, response.Code, response.Body)
	}
	return payload.Data
}

func TestCanvasMaterialFavoritesKeepSharedMediaAfterRemovingNodes(t *testing.T) {
	previous := config.Cfg.CanvasMaterialFavoritesEnabled
	t.Cleanup(func() { config.Cfg.CanvasMaterialFavoritesEnabled = previous })
	config.Cfg.CanvasMaterialFavoritesEnabled = false
	owner, watcher := fixtureUID("favorite-owner"), fixtureUID("favorite-watcher")
	if err := repository.UpsertPortalMembers([]model.PortalMember{{UserUID: watcher, Enabled: true}}); err != nil {
		t.Fatal(err)
	}
	const id = "shared-favorite-lifecycle"
	personal := "/api/v1/canvas/projects/" + id
	scope := repository.CanvasScope{OwnerUID: owner, ProjectID: id}
	path := "/api/v1/canvas/shared/" + owner + "/" + id
	ok := func(method, route, actor, body string) json.RawMessage {
		t.Helper()
		return requireCanvasMaterialResponse(t, method, route, actor, body, http.StatusOK)
	}
	empty := sharedCanvasTestDocument("")
	ok("POST", "/api/v1/canvas/projects", owner, fmt.Sprintf(`{"id":%q,"title":"画布收藏测试","document":%s}`, id, empty))
	mediaID := uploadSharedCanvasTestImage(t, path, owner)
	mediaPath := path + "/materials/" + mediaID
	favoritePath := mediaPath + "/favorite"
	requireCanvasMaterialResponse(t, "PUT", favoritePath, owner, "{}", http.StatusForbidden)
	config.Cfg.CanvasMaterialFavoritesEnabled = true
	ok("POST", path+"/sharing", owner, "")
	requireCanvasMaterialResponse(t, "PUT", favoritePath, watcher, "{}", http.StatusNotFound)
	ok("POST", path+"/members", owner, fmt.Sprintf(`{"recipientUserUids":[%q]}`, watcher))
	ok("PUT", favoritePath, watcher, "{}")
	ok("PUT", favoritePath, owner, "{}")
	if ids := ok("GET", path+"/favorite-ids", watcher, ""); string(ids) != fmt.Sprintf(`[%q]`, mediaID) {
		t.Fatal("unexpected favorite IDs")
	}
	ok("DELETE", path+"/materials/public:/favorite", watcher, "")
	var state repository.SharedCanvasState
	if err := json.Unmarshal(ok("GET", path+"/revision", watcher, ""), &state); err != nil || state.MaterialFavorites == "" || !state.MaterialFavoritesEnabled || state.Revision != 1 {
		t.Fatalf("favorite state = %+v, err=%v", state, err)
	}
	ok("PUT", personal, owner, fmt.Sprintf(`{"revision":1,"title":"画布收藏测试","document":%s}`, sharedCanvasTestDocument(mediaID)))
	ok("DELETE", mediaPath, owner, "")
	ok("PUT", personal, owner, fmt.Sprintf(`{"revision":2,"title":"画布收藏测试","document":%s}`, empty))
	if normal := ok("GET", path+"/materials", watcher, ""); string(normal) != "[]" {
		t.Fatalf("favorite-only upload still appears in normal list: %s", normal)
	}
	var favorites []service.CanvasMaterialView
	if err := json.Unmarshal(ok("GET", path+"/materials?view=favorites", owner, ""), &favorites); err != nil || len(favorites) != 1 || favorites[0].ID != mediaID || !favorites[0].Favorited || favorites[0].Referenced {
		t.Fatalf("wrong favorite list: %+v, %v", favorites, err)
	}
	file := canvasRequest(t, "GET", mediaPath+"/content?download=1", watcher, "")
	if file.Code != http.StatusOK || base64.StdEncoding.EncodeToString(file.Body.Bytes()) != sharedCanvasSamplePNG {
		t.Fatalf("favorite download after node removal = %d", file.Code)
	}
	if _, err := repository.PreparePrivateMediaDeletion(mediaID, owner, time.Now()); !errors.Is(err, repository.ErrCanvasMaterialFavorited) {
		t.Fatalf("manual delete did not respect favorite: %v", err)
	}
	current := time.Now().UTC().Add(24 * time.Hour)
	if claimed, err := repository.ClaimCanvasMediaCleanupBatch([]string{mediaID}, current, time.Minute); len(claimed) != 0 || err != nil {
		t.Fatalf("favorite exposed to cleanup: %v, %v", claimed, err)
	}
	ok("DELETE", path+"/members/"+watcher, owner, "")
	requireCanvasMaterialResponse(t, "GET", path+"/favorite-ids", watcher, "", http.StatusNotFound)
	requireCanvasMaterialResponse(t, "GET", path+"/materials?view=favorites", watcher, "", http.StatusNotFound)
	requireCanvasMaterialResponse(t, "GET", mediaPath+"/content?download=1", watcher, "", http.StatusNotFound)
	requireCanvasMaterialResponse(t, "DELETE", favoritePath, watcher, "", http.StatusNotFound)
	ok("DELETE", path+"/sharing", owner, "")
	config.Cfg.CanvasMaterialFavoritesEnabled = false
	ok("GET", mediaPath+"/access", owner, "")
	ok("DELETE", favoritePath, owner, "")
	ok("DELETE", favoritePath, owner, "")
	if claimed, err := repository.ClaimCanvasMediaCleanupBatch([]string{mediaID}, current, time.Minute); len(claimed) != 1 || err != nil {
		t.Fatalf("last favorite did not release cleanup: %v, %v", claimed, err)
	}

	// A full project deletion also removes any favorites. The existing upload
	// registration and the favorite are independent holds while the project lives.
	config.Cfg.CanvasMaterialFavoritesEnabled = true
	second := uploadSharedCanvasTestImage(t, path, owner)
	ok("PUT", path+"/materials/"+second+"/favorite", owner, "{}")
	ok("DELETE", personal, owner, `{"revision":3}`)
	if exists, err := repository.HasCanvasMaterialFavorite(scope, second); exists || err != nil {
		t.Fatalf("deleted canvas kept a favorite: %v, %v", exists, err)
	}
}

func TestCanvasMaterialPublicFavoritePreventsCatalogDeletion(t *testing.T) {
	const projectID, mediaID, publicID = "public-favorite-project", "public-favorite-media", "public-favorite-image"
	owner, uploader := fixtureUID("public-favorite-owner"), fixtureUID("public-favorite-uploader")
	if _, err := repository.SaveMedia(model.Media{ID: mediaID, OwnerUID: uploader, ObjectKey: mediaID + ".png", Source: model.MediaSourceUpload, ContentType: "image/png"}); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.SavePublicImage(model.PublicImage{ID: publicID, MediaID: mediaID, UploaderUID: uploader}); err != nil {
		t.Fatal(err)
	}
	document := sharedCanvasTestDocument(mediaID)
	document = strings.Replace(document, `"mediaId":"`+mediaID+`"`, `"publicImageId":"`+publicID+`"`, 1)
	requireCanvasMaterialResponse(t, "POST", "/api/v1/canvas/projects", owner, fmt.Sprintf(`{"id":%q,"title":"公共收藏测试","document":%s}`, projectID, document), http.StatusOK)
	scope := repository.CanvasScope{OwnerUID: owner, ActorUID: owner, ProjectID: projectID}
	if err := repository.AddCanvasMaterialFavorite(t.Context(), scope, "public:"+publicID); err != nil {
		t.Fatal(err)
	}
	requireCanvasMaterialResponse(t, "PUT", "/api/v1/canvas/projects/"+projectID, owner, fmt.Sprintf(`{"revision":1,"title":"公共收藏测试","document":%s}`, sharedCanvasTestDocument("")), http.StatusOK)
	if _, err := repository.PreparePublicImageDeletion(publicID, time.Now()); !errors.Is(err, repository.ErrCanvasMaterialFavorited) {
		t.Fatalf("public deletion did not respect favorite: %v", err)
	}
	if err := repository.RemoveCanvasMaterialFavorite(t.Context(), scope, "public:"+publicID); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.PreparePublicImageDeletion(publicID, time.Now()); err != nil {
		t.Fatalf("public deletion after release: %v", err)
	}
}

func TestCanvasMaterialSidebarUsesActiveMutedVersionInOriginalCategory(t *testing.T) {
	previous := config.Cfg.CanvasMaterialFavoritesEnabled
	config.Cfg.CanvasMaterialFavoritesEnabled = true
	t.Cleanup(func() { config.Cfg.CanvasMaterialFavoritesEnabled = previous })
	owner := fixtureUID("sidebar-video-owner")
	for _, source := range []model.MediaSource{model.MediaSourceUpload, model.MediaSourceGenerated} {
		t.Run(string(source), func(t *testing.T) {
			id := "sidebar-active-video-" + string(source)
			original, muted := id+"-original", id+"-muted"
			personal := "/api/v1/canvas/projects/" + id
			path := "/api/v1/canvas/shared/" + owner + "/" + id
			ok := func(method, route, body string) json.RawMessage {
				t.Helper()
				return requireCanvasMaterialResponse(t, method, route, owner, body, http.StatusOK)
			}
			ok("POST", "/api/v1/canvas/projects", fmt.Sprintf(`{"id":%q,"title":"视频侧栏","document":%s}`, id, sharedCanvasTestDocument("")))
			for _, item := range []model.Media{
				{ID: original, OwnerUID: owner, ObjectKey: original + ".mp4", Source: source, ContentType: "video/mp4", Filename: "original.mp4", CreatedAt: "2026-11-08T00:00:00Z"},
				{ID: muted, OwnerUID: owner, ObjectKey: muted + ".mp4", Source: model.MediaSourceUpload, ContentType: "video/mp4", Filename: "muted.mp4", CreatedAt: "2026-12-04T00:00:00Z"},
			} {
				if err := os.WriteFile(filepath.Join(mediaTestDirectory, item.ObjectKey), []byte(item.ID), 0o644); err != nil {
					t.Fatal(err)
				}
				if item.ID == original && source == model.MediaSourceUpload {
					if _, err := repository.SaveCanvasMaterialImage(t.Context(), repository.CanvasScope{OwnerUID: owner, ActorUID: owner, ProjectID: id}, item); err != nil {
						t.Fatal(err)
					}
				} else if _, err := repository.SaveMedia(item); err != nil {
					t.Fatal(err)
				}
			}
			save := func(revision int, mediaID string, both bool) {
				t.Helper()
				node := fmt.Sprintf(`{"id":"video","type":"video","title":"视频","position":{"x":0,"y":0},"width":100,"height":100,"metadata":{"mediaId":%q,"videoOriginalMediaId":%q,"videoMutedMediaId":%q}}`, mediaID, original, muted)
				if both {
					node += fmt.Sprintf(`,{"id":"other","type":"video","title":"原版","position":{"x":100,"y":0},"width":100,"height":100,"metadata":{"mediaId":%q}}`, original)
				}
				ok("PUT", personal, fmt.Sprintf(`{"revision":%d,"title":"视频侧栏","document":{"nodes":[%s],"connections":[],"backgroundMode":"lines","showImageInfo":false,"viewport":{"x":0,"y":0,"k":1}}}`, revision, node))
			}
			list := func(query string, ids ...string) {
				t.Helper()
				var items []service.CanvasMaterialView
				if err := json.Unmarshal(ok("GET", path+"/materials"+query, ""), &items); err != nil || len(items) != len(ids) {
					t.Fatalf("unexpected sidebar: %+v %v", items, err)
				}
				for i, want := range ids {
					if items[i].ID != want || (query == "" && (items[i].Source != string(source) || items[i].CreatedAt != "2026-11-08T00:00:00Z")) {
						t.Fatalf("wrong sidebar item: %+v", items[i])
					}
				}
			}
			save(1, muted, false)
			list("", muted)
			ok("PUT", path+"/materials/"+muted+"/favorite", "{}")
			file := canvasRequest(t, "GET", path+"/materials/"+muted+"/content?download=1", owner, "")
			if file.Code != http.StatusOK || file.Body.String() != muted {
				t.Fatalf("download returned wrong version: %d %q", file.Code, file.Body)
			}
			save(2, muted, true)
			list("", muted, original)
			save(3, original, false)
			list("", original)
			list("?view=favorites", muted)
		})
	}
}
