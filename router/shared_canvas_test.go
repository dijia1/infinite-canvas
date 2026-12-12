package router

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

const sharedCanvasSamplePNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xY9sAAAAASUVORK5CYII="

func TestSharedCanvasRoutesAndMaterials(t *testing.T) {
	owner, watcher, other := fixtureUID("shared-owner"), fixtureUID("shared-watcher"), fixtureUID("shared-other")
	for _, member := range []model.PortalMember{
		{UserUID: owner, DisplayName: "创建者", Enabled: true},
		{UserUID: watcher, DisplayName: "观看者", Enabled: true},
		{UserUID: other, DisplayName: "另一成员", Enabled: true},
	} {
		if err := repository.UpsertPortalMembers([]model.PortalMember{member}); err != nil {
			t.Fatal(err)
		}
	}
	const id = "shared-canvas-route-test"
	const personal = "/api/v1/canvas/projects/" + id
	const list = "/api/v1/canvas/shared"
	path := list + "/" + owner + "/" + id
	empty := sharedCanvasTestDocument("")
	ok := func(method, route, actor, body string) json.RawMessage {
		t.Helper()
		response := canvasRequest(t, method, route, actor, body)
		payload := decodeCanvasResponse(t, response)
		if response.Code != http.StatusOK || payload.Code != 0 {
			t.Fatalf("%s %s status=%d %s", method, route, response.Code, response.Body)
		}
		return payload.Data
	}
	reject := func(method, route, actor, body string, status int) {
		t.Helper()
		response := canvasRequest(t, method, route, actor, body)
		if response.Code != status || decodeCanvasResponse(t, response).Code == 0 {
			t.Fatalf("%s %s status=%d, want %d and error: %s", method, route, response.Code, status, response.Body)
		}
	}
	ok("POST", "/api/v1/canvas/projects", owner, fmt.Sprintf(`{"id":%q,"title":"共享测试画布","document":%s}`, id, empty))
	ok("POST", "/api/v1/canvas/projects", other, fmt.Sprintf(`{"id":%q,"title":"另一个同 ID 的画布","document":%s}`, id, empty))
	reject("POST", path+"/sharing", watcher, "", 404)
	var state repository.SharedCanvasState
	if err := json.Unmarshal(ok("GET", path+"/revision", owner, ""), &state); err != nil || state.Shared || state.Revision != 1 {
		t.Fatalf("unshared owner state = %+v, err=%v", state, err)
	}
	// Unshared projects still have a material sidebar.
	ownerMedia := uploadSharedCanvasTestImage(t, path, owner)
	ok("POST", path+"/sharing", owner, "")
	ok("POST", path+"/sharing", owner, "")
	if data := ok("GET", list, watcher, ""); string(data) != "[]" {
		t.Fatalf("publication exposed uninvited canvas: %s", data)
	}
	reject("GET", path, watcher, "", 404)
	reject("POST", path+"/media-access", watcher, `{"ids":[]}`, 404)
	reject("GET", path+"/media-access", watcher, "", 404)
	reject("GET", path+"/materials/"+ownerMedia+"/access", watcher, "", 404)
	ok("POST", path+"/members", owner, fmt.Sprintf(`{"recipientUserUids":[%q]}`, watcher))
	reject("POST", path+"/members", watcher, fmt.Sprintf(`{"recipientUserUids":[%q]}`, other), 404)
	reject("DELETE", path+"/members/"+watcher, watcher, "", 404)
	reject("DELETE", path+"/sharing", watcher, "", 404)
	var summaries []model.SharedCanvasSummary
	if err := json.Unmarshal(ok("GET", list, watcher, ""), &summaries); err != nil || len(summaries) != 1 || summaries[0].Mine || summaries[0].OwnerName != "创建者" || summaries[0].ID != id {
		t.Fatalf("viewer list = %+v, err=%v", summaries, err)
	}
	if err := json.Unmarshal(ok("GET", list, owner, ""), &summaries); err != nil || len(summaries) != 1 || !summaries[0].Mine {
		t.Fatalf("owned shared list = %+v, err=%v", summaries, err)
	}
	reject("GET", list+"/"+other+"/"+id, watcher, "", 404)
	reject("PUT", personal, watcher, fmt.Sprintf(`{"revision":1,"title":"不能保存","document":%s}`, empty), 200)
	reject("GET", path+"/materials/unrelated/access", watcher, "", 404)
	reject("DELETE", path+"/materials/"+ownerMedia, watcher, "", 403)
	reject("POST", path+"/material-uploads", other, `{"filename":"x.png","bytes":20,"contentType":"image/png"}`, 404)
	materialsBefore := sharedCanvasMaterialsFingerprint(t, ok("GET", path+"/revision", owner, ""))
	watcherMedia := uploadSharedCanvasTestImage(t, path, watcher)
	// A sidebar upload leaves the revision alone but must change the fingerprint.
	if after := sharedCanvasMaterialsFingerprint(t, ok("GET", path+"/revision", owner, "")); after == "" || after == materialsBefore {
		t.Fatalf("materials fingerprint did not change after an upload: before=%q after=%q", materialsBefore, after)
	}
	item, found, err := repository.GetMedia(watcherMedia)
	if err != nil || !found || item.OwnerUID != owner || item.ExpiresAt != nil {
		t.Fatalf("wrong uploaded media ownership or expiry: %+v, %v", item, err)
	}
	var materials []service.CanvasMaterialView
	if err := json.Unmarshal(ok("GET", path+"/materials", watcher, ""), &materials); err != nil || len(materials) != 2 {
		t.Fatalf("sidebar uploads = %+v, err=%v", materials, err)
	}
	if data := ok("GET", path+"/media-access", watcher, ""); string(data) != "{}" {
		t.Fatalf("graph batch exposed sidebar uploads: %s", data)
	}
	for _, entry := range materials {
		if entry.Referenced || entry.CanRemove || entry.RegistrationMediaID != "" || entry.Uploader == "" || entry.UploadedByMe != (entry.ID == watcherMedia) {
			t.Fatalf("incorrect unreferenced upload metadata: %+v", entry)
		}
	}
	var ownerMaterials []service.CanvasMaterialView
	if err := json.Unmarshal(ok("GET", path+"/materials", owner, ""), &ownerMaterials); err != nil || len(ownerMaterials) != 2 {
		t.Fatalf("owner uploads = %+v, err=%v", ownerMaterials, err)
	}
	for _, entry := range ownerMaterials {
		if !entry.CanRemove || entry.RegistrationMediaID != entry.ID || entry.UploadedByMe != (entry.ID == ownerMedia) {
			t.Fatalf("incorrect owner upload metadata: %+v", entry)
		}
	}
	var access service.MediaAccess
	if err := json.Unmarshal(ok("GET", path+"/materials/"+watcherMedia+"/access?download=1", watcher, ""), &access); err != nil || access.URL == "" {
		t.Fatalf("sidebar-only media access = %+v, err=%v", access, err)
	}
	file := canvasRequest(t, "GET", access.URL, watcher, "")
	if file.Code != http.StatusOK || !strings.Contains(file.Header().Get("Content-Disposition"), "attachment") || base64.StdEncoding.EncodeToString(file.Body.Bytes()) != sharedCanvasSamplePNG {
		t.Fatalf("download status=%d headers=%v", file.Code, file.Header())
	}
	reject("GET", access.URL, other, "", 404)
	if _, err := repository.PreparePrivateMediaDeletion(watcherMedia, owner, time.Now()); err == nil {
		t.Fatal("registered material was available for deletion from private library")
	}
	now := time.Now().UTC()
	old := now.Add(-time.Minute)
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.Media{}).Where("id = ?", watcherMedia).Update("expires_at", old).Error; err != nil {
		t.Fatal(err)
	}
	if claimed, err := repository.ClaimCanvasMediaCleanupBatch([]string{watcherMedia}, now, time.Minute); err != nil || len(claimed) != 0 {
		t.Fatalf("registered upload was taken for cleanup: %+v, %v", claimed, err)
	}
	ok("PUT", personal, owner, fmt.Sprintf(`{"revision":1,"title":"现有画布改名","document":%s}`, sharedCanvasTestDocument(watcherMedia)))
	reject("DELETE", path+"/materials/"+watcherMedia, watcher, "", 403)
	var graphMedia map[string]service.MediaAccess
	batch := ok("GET", path+"/media-access", watcher, "")
	if err := json.Unmarshal(batch, &graphMedia); err != nil || len(graphMedia) != 1 || graphMedia[watcherMedia].ContentType != "image/png" || graphMedia[watcherMedia].URL == "" || graphMedia[watcherMedia].PreviewURL == "" {
		t.Fatalf("graph media batch = %s, err=%v", batch, err)
	}
	subset := fmt.Sprintf(`{"ids":[%q,%q,%q,"public:missing"]}`, watcherMedia, ownerMedia, watcherMedia)
	var filtered map[string]service.MediaAccess
	if err := json.Unmarshal(ok("POST", path+"/media-access", watcher, subset), &filtered); err != nil || len(filtered) != 1 || filtered[watcherMedia].URL == "" {
		t.Fatal("incremental access must return only current references")
	}
	if string(ok("POST", path+"/media-access", watcher, `{"ids":[]}`)) != "{}" {
		t.Fatal("empty selection returned assets")
	}
	reject("POST", path+"/media-access", watcher, "{}", 400)
	reject("POST", path+"/media-access", other, subset, 404)
	reject("GET", path+"/media-access", other, "", 404)
	if err := json.Unmarshal(ok("GET", path+"/revision", watcher, ""), &state); err != nil || state.Revision != 2 || !state.Shared {
		t.Fatalf("viewer revision after owner's save = %+v, err=%v", state, err)
	}
	doc := ok("GET", path, watcher, "")
	if !strings.Contains(string(doc), "第一个节点") || !strings.Contains(string(doc), "现有画布改名") || !strings.Contains(string(doc), `"maskResources"`) || !strings.Contains(string(doc), `"radius":0.02`) {
		t.Fatalf("viewer does not see latest graph: %s", doc)
	}
	ok("DELETE", path+"/materials/"+watcherMedia, owner, "")
	ok("GET", path+"/materials/"+watcherMedia+"/access", watcher, "")
	ok("PUT", personal, owner, fmt.Sprintf(`{"revision":2,"title":"现有画布改名","document":%s}`, empty))
	reject("GET", path+"/materials/"+watcherMedia+"/access", watcher, "", 404)
	second := uploadSharedCanvasTestImage(t, path, watcher)
	reject("DELETE", path+"/materials/"+second, watcher, "", 403)
	ok("GET", path+"/materials/"+second+"/access", watcher, "")
	ok("DELETE", path+"/materials/"+second, owner, "")
	reject("GET", path+"/materials/"+second+"/access", watcher, "", 404)
	ok("DELETE", path+"/members/"+watcher, owner, "")
	reject("DELETE", path+"/materials/"+ownerMedia, watcher, "", 404)
	reject("GET", path+"/revision", watcher, "", 404)
	reject("POST", path+"/media-access", watcher, subset, 404)
	reject("GET", path+"/media-access", watcher, "", 404)
	reject("GET", path+"/materials/"+ownerMedia+"/access", watcher, "", 404)
	ok("POST", path+"/members", owner, fmt.Sprintf(`{"recipientUserUids":[%q]}`, watcher))
	ok("DELETE", path+"/sharing", owner, "")
	ok("GET", path+"/materials/"+ownerMedia+"/access", owner, "")
	ok("POST", path+"/sharing", owner, "")
	reject("GET", path, watcher, "", 404)
	ok("DELETE", personal, owner, `{"revision":3}`)
	reject("GET", path+"/materials/"+ownerMedia+"/access", owner, "", 404)
	if registered, err := repository.HasCanvasMaterialRegistration(repository.CanvasScope{OwnerUID: owner, ProjectID: id}, ownerMedia); err != nil || registered {
		t.Fatalf("deleted canvas retained uploaded material registration: %v, %v", registered, err)
	}
}

func sharedCanvasTestDocument(mediaID string) string {
	nodes := ""
	if mediaID != "" {
		nodes = fmt.Sprintf(`{"id":"node-1","type":"image","title":"第一个节点","position":{"x":0,"y":0},"width":100,"height":80,"metadata":{"mediaId":%q,"maskId":"mask-reference"}}`, mediaID)
	}
	return fmt.Sprintf(`{"nodes":[%s],"connections":[],"maskResources":{"mask-reference":{"version":1,"strokes":[{"id":"stroke","tool":"paint","radius":0.02,"points":[{"x":0.4,"y":0.5}]}]}},"backgroundMode":"lines","showImageInfo":false,"viewport":{"x":0,"y":0,"k":1}}`, nodes)
}

func uploadSharedCanvasTestImage(t *testing.T, canvasPath, uid string) string {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(sharedCanvasSamplePNG)
	if err != nil {
		t.Fatal(err)
	}
	body := &bytes.Buffer{}
	form := multipart.NewWriter(body)
	part, err := form.CreateFormFile("image", "shared.png")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write(data)
	_ = form.Close()
	request := httptest.NewRequest(http.MethodPost, canvasPath+"/material-uploads/image", body)
	request.Header.Set("Content-Type", form.FormDataContentType())
	request.Header.Set("X-Portal-User-Uid", uid)
	response := httptest.NewRecorder()
	servePortalRequest(response, request)
	payload := decodeCanvasResponse(t, response)
	var access service.MediaAccess
	if response.Code != 200 || payload.Code != 0 || json.Unmarshal(payload.Data, &access) != nil || access.MediaID == "" {
		t.Fatalf("upload from sidebar = %d %s", response.Code, response.Body)
	}
	return access.MediaID
}

func sharedCanvasMaterialsFingerprint(t *testing.T, data json.RawMessage) string {
	t.Helper()
	var state repository.SharedCanvasState
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatal(err)
	}
	return state.Materials
}

func TestCanvasMaterialDirectUploadPublishesOnlyForCurrentUploader(t *testing.T) {
	owner, watcher := fixtureUID("direct-owner"), fixtureUID("direct-watcher")
	const id = "direct-material-upload-test"
	if _, _, err := repository.CreateCanvasProject(model.CanvasProject{
		ID: id, OwnerUID: owner, Title: "上传测试", Document: model.CanvasProjectDocument(sharedCanvasTestDocument("")), Revision: 1,
	}); err != nil {
		t.Fatal(err)
	}
	creator := repository.CanvasScope{OwnerUID: owner, ProjectID: id, ActorUID: owner}
	invited := repository.CanvasScope{OwnerUID: owner, ProjectID: id, ActorUID: watcher}
	if err := repository.UpdateSharedCanvas(creator, true); err != nil {
		t.Fatal(err)
	}
	if err := repository.UpdateSharedCanvasViewers(creator, []string{watcher}, ""); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	intent := model.MediaUploadIntent{
		ID: "canvas-test-intent", OwnerUID: owner, Intent: repository.CanvasMaterialUploadIntent,
		ObjectKey: "canvas-test-upload.mp4", Filename: "video.mp4", ContentType: "video/mp4",
		ExpiresAt: now.Add(time.Hour).Format(time.RFC3339Nano),
	}
	if err := repository.SaveCanvasMaterialUploadIntent(invited, intent); err != nil {
		t.Fatal(err)
	}
	item := model.Media{ID: "canvas-test-uploaded-video", OwnerUID: owner, ObjectKey: "canvas-test-video.mp4", ContentType: "video/mp4", Source: model.MediaSourceUpload, Duration: 4}
	if _, _, created, err := repository.FinalizeMediaUploadIntent(intent.ID, owner, now.Format(time.RFC3339Nano), item); err != nil || created {
		t.Fatalf("personal completion created registered media: %v %v", created, err)
	}
	if _, _, _, err := repository.FinalizeCanvasMaterialUploadIntent(creator, intent.ID, now, item, ""); !repository.CanvasScopeNotFound(err) {
		t.Fatalf("creator completed a different user's intent: %v", err)
	}
	if err := repository.UpdateSharedCanvasViewers(creator, nil, watcher); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := repository.FinalizeCanvasMaterialUploadIntent(invited, intent.ID, now, item, ""); !repository.CanvasScopeNotFound(err) {
		t.Fatalf("revoked watcher completed upload: %v", err)
	}
	if _, exists, err := repository.GetMedia(item.ID); err != nil || exists {
		t.Fatalf("revoked upload published media: %v %v", exists, err)
	}
	if err := repository.UpdateSharedCanvasViewers(creator, []string{watcher}, ""); err != nil {
		t.Fatal(err)
	}
	claimed, err := repository.ClaimVideoUploadCompletion(intent.ID, owner, item.ObjectKey, now)
	if err != nil {
		t.Fatal(err)
	}
	for attempt := range 2 {
		_, published, created, err := repository.FinalizeCanvasMaterialUploadIntent(invited, intent.ID, now, item, claimed.FinalizeClaimID)
		if err != nil || published.ID != item.ID || created != (attempt == 0) {
			t.Fatalf("attempt %d published %+v created %v error %v", attempt, published, created, err)
		}
	}
	materials, err := repository.ListCanvasMaterialRegistrations(invited)
	if err != nil || len(materials) != 1 || materials[0].MediaID != item.ID || materials[0].UploaderUID != watcher {
		t.Fatalf("direct upload registrations: %+v %v", materials, err)
	}
}
