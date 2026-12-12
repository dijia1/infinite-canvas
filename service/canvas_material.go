package service

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"gorm.io/gorm"
)

type CanvasMaterialView struct {
	ID                  string  `json:"id"`
	MediaID             string  `json:"mediaId"`
	PublicID            string  `json:"publicImageId,omitempty"`
	Source              string  `json:"source"`
	Filename            string  `json:"filename"`
	Title               string  `json:"title"`
	CreatedAt           string  `json:"createdAt"`
	ContentType         string  `json:"contentType"`
	Duration            float64 `json:"duration"`
	Width               int     `json:"width"`
	Height              int     `json:"height"`
	Bytes               int64   `json:"bytes"`
	PreviewURL          string  `json:"previewUrl,omitempty"`
	Uploader            string  `json:"uploader,omitempty"`
	Referenced          bool    `json:"referenced"`
	CanRemove           bool    `json:"canRemove"`
	RegistrationMediaID string  `json:"registrationMediaId,omitempty"`
	Favorited           bool    `json:"favorited"`
}

var ErrCanvasMaterialFavoritesDisabled = errors.New("画布收藏暂未开放")

// Card stars do not need the drawer's filenames, metadata or signed URLs.
func CanvasMaterialFavoriteIDs(scope repository.CanvasScope) ([]string, error) {
	if _, err := SharedCanvasRevision(scope); err != nil {
		return nil, err
	}
	favorites, err := repository.ListCanvasMaterialFavorites(scope)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(favorites))
	for _, item := range favorites {
		if item.PublicID != "" {
			ids = append(ids, "public:"+item.PublicID)
		} else {
			ids = append(ids, item.MediaID)
		}
	}
	return ids, nil
}

func AddCanvasMaterialFavorite(ctx context.Context, scope repository.CanvasScope, id string) error {
	if !config.Cfg.CanvasMaterialFavoritesEnabled {
		return ErrCanvasMaterialFavoritesDisabled
	}
	return repository.AddCanvasMaterialFavorite(ctx, scope, id)
}

func RemoveCanvasMaterialFavorite(ctx context.Context, scope repository.CanvasScope, id string) error {
	return repository.RemoveCanvasMaterialFavorite(ctx, scope, id)
}

func RemoveCanvasMaterial(scope repository.CanvasScope, id string) error {
	return repository.RemoveCanvasMaterial(scope, id)
}

func canvasMediaIDLists(media, public map[string]bool) ([]string, []string) {
	ids, publicIDs := make([]string, 0, len(media)), make([]string, 0, len(public))
	for id := range media {
		ids = append(ids, id)
	}
	for id := range public {
		publicIDs = append(publicIDs, id)
	}
	return ids, publicIDs
}

type canvasMediaAccessStats struct {
	media, unbound, signingFailures int
}

func (stats *canvasMediaAccessStats) observe(item model.Media, versioned bool, err error) {
	stats.media++
	if versioned && !hasBoundMediaVersion(item) {
		stats.unbound++
	}
	if err != nil {
		stats.signingFailures++
	}
}

func (stats *canvasMediaAccessStats) log(operation, projectID string, started time.Time) {
	log.Printf("canvas_media_access operation=%s project_id=%q media_count=%d unbound_count=%d signing_failures=%d duration_ms=%d",
		operation, projectID, stats.media, stats.unbound, stats.signingFailures, time.Since(started).Milliseconds())
}

func ListCanvasMaterials(ctx context.Context, scope repository.CanvasScope, favoritesOnly bool) ([]CanvasMaterialView, error) {
	started := time.Now()
	project, err := GetSharedCanvas(scope)
	if err != nil {
		return nil, err
	}
	var stats canvasMediaAccessStats
	defer stats.log("materials", scope.ProjectID, started)
	refs, public, mutedOrigins, err := repository.CanvasMaterialReferences(project.Document)
	if err != nil {
		return nil, err
	}
	retained, err := repository.CanvasDocumentMediaIDs(project.Document)
	if err != nil {
		return nil, err
	}
	registrations, err := repository.ListCanvasMaterialRegistrations(scope)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]model.CanvasMaterial, len(registrations))
	for _, item := range registrations {
		byID[item.MediaID] = item
	}
	favorites, err := repository.ListCanvasMaterialFavorites(scope)
	if err != nil {
		return nil, err
	}
	favoriteIDs := make(map[string]bool, len(favorites))
	for _, item := range favorites {
		favoriteIDs[item.MediaID] = true
	}
	shown, shownPublic := map[string]bool{}, map[string]bool{}
	if favoritesOnly {
		for _, item := range favorites {
			if item.PublicID != "" {
				shownPublic[item.PublicID] = true
			} else {
				shown[item.MediaID] = true
			}
		}
	} else {
		for id := range refs {
			shown[id] = true
		}
		for id := range byID {
			shown[id] = true
		}
		shownPublic = public
	}
	fetchIDs := make(map[string]bool, len(shown)+len(mutedOrigins))
	for id := range shown {
		fetchIDs[id] = true
		if origin := mutedOrigins[id]; origin != "" {
			fetchIDs[origin] = true
		}
	}
	ids, publicIDs := canvasMediaIDLists(fetchIDs, shownPublic)
	media, publicImages, err := repository.ListCanvasMaterialMedia(scope, ids, publicIDs)
	if err != nil {
		return nil, err
	}
	items := make([]CanvasMaterialView, 0, len(media)+len(publicImages))
	if len(media)+len(publicImages) == 0 {
		return items, nil
	}
	mediaByID := make(map[string]model.Media, len(media))
	for _, item := range media {
		mediaByID[item.ID] = item
	}
	if !favoritesOnly {
		for active, original := range mutedOrigins {
			if mediaByID[active].ContentType == "video/mp4" && mediaByID[original].ContentType == "video/mp4" && !refs[original] {
				delete(shown, original)
			}
		}
	}
	store, err := newImageStore()
	if err != nil {
		return nil, err
	}
	_, versioned := store.(mediaVersionStore)
	names := make(map[string]string)
	add := func(item model.Media, image model.PublicImage) error {
		view := CanvasMaterialView{ID: item.ID, MediaID: item.ID, Source: string(item.Source), Title: item.Title, Filename: item.Filename, CreatedAt: item.CreatedAt,
			ContentType: item.ContentType, Duration: item.Duration, Width: item.Width, Height: item.Height, Bytes: item.Bytes, Referenced: refs[item.ID], Favorited: favoriteIDs[item.ID]}
		registration, registered := byID[item.ID]
		if original := mediaByID[mutedOrigins[item.ID]]; item.ContentType == "video/mp4" && original.ContentType == "video/mp4" {
			view.Source, view.CreatedAt = string(original.Source), original.CreatedAt
			if !registered && !refs[original.ID] && !favoritesOnly {
				registration, registered = byID[original.ID]
			}
		}
		if image.ID != "" {
			view.ID, view.PublicID, view.Source, view.Title, view.Referenced = "public:"+image.ID, image.ID, "upload", image.Title, public[image.ID]
		} else if registered {
			_, stillReferenced := retained[registration.MediaID]
			view.CanRemove = !favoritesOnly && (scope.IsOwner() || (registration.UploaderUID == scope.ActorUID && !stillReferenced && !view.Referenced))
			if view.CanRemove {
				view.RegistrationMediaID = registration.MediaID
			}
			name, known := names[registration.UploaderUID]
			if !known {
				member, found, err := repository.GetPortalMember(registration.UploaderUID)
				if err != nil {
					return err
				}
				name = registration.UploaderUID
				if found && member.DisplayName != "" {
					name = member.DisplayName
				}
				names[registration.UploaderUID] = name
			}
			view.Uploader = name
		}
		// A missing preview must not hide other valid assets in this canvas.
		access, err := scopedCanvasMediaAccess(ctx, scope, store, item, view.ID, false, "")
		stats.observe(item, versioned, err)
		if err == nil {
			view.PreviewURL = access.PreviewURL
		} else {
			log.Printf("canvas material preview unavailable project_id=%q media_id=%q error_type=%T", scope.ProjectID, item.ID, err)
		}
		items = append(items, view)
		return nil
	}
	for _, item := range media {
		if !shown[item.ID] {
			continue
		}
		if err := add(item, model.PublicImage{}); err != nil {
			return nil, err
		}
	}
	for _, image := range publicImages {
		if image.Media.ID != "" {
			if err := add(image.Media, image); err != nil {
				return nil, err
			}
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].CreatedAt == items[j].CreatedAt {
			return items[i].ID < items[j].ID
		}
		return items[i].CreatedAt > items[j].CreatedAt
	})
	return items, nil
}

// CanvasGraphMediaAccess signs the current document's media with a single
// scope check and document read. Sidebar-only uploads use their own access flow.
func CanvasGraphMediaAccess(ctx context.Context, scope repository.CanvasScope, requested []string) (map[string]MediaAccess, error) {
	started := time.Now()
	project, err := GetSharedCanvas(scope)
	if err != nil {
		return nil, err
	}
	var stats canvasMediaAccessStats
	defer stats.log("graph", scope.ProjectID, started)
	refs, public, err := repository.CanvasVisibleMaterialIDs(project.Document)
	if err != nil {
		return nil, err
	}
	// Only the legacy GET asks for everything. Intersect before loading
	// metadata so a viewer cannot request other assets owned by the author.
	if requested != nil {
		wanted := make(map[string]bool, len(requested))
		for _, id := range requested {
			wanted[id] = true
		}
		for id := range refs {
			if !wanted[id] {
				delete(refs, id)
			}
		}
		for id := range public {
			if !wanted["public:"+id] {
				delete(public, id)
			}
		}
	}
	ids, publicIDs := canvasMediaIDLists(refs, public)
	media, publicImages, err := repository.ListCanvasMaterialMedia(scope, ids, publicIDs)
	if err != nil {
		return nil, err
	}
	items := make(map[string]MediaAccess, len(media)+len(publicImages))
	if len(media)+len(publicImages) == 0 {
		return items, nil
	}
	store, err := newImageStore()
	if err != nil {
		return nil, err
	}
	_, versioned := store.(mediaVersionStore)
	add := func(id string, item model.Media) {
		access, err := scopedCanvasMediaAccess(ctx, scope, store, item, id, false, "")
		stats.observe(item, versioned, err)
		if err != nil {
			log.Printf("canvas graph media unavailable project_id=%q media_id=%q error_type=%T", scope.ProjectID, item.ID, err)
			return
		}
		items[id] = access
	}
	for _, item := range media {
		add(item.ID, item)
	}
	for _, image := range publicImages {
		if image.Media.ID != "" {
			add("public:"+image.ID, image.Media)
		}
	}
	return items, ctx.Err()
}

func currentCanvasMaterial(scope repository.CanvasScope, id string) (model.Media, error) {
	project, err := GetSharedCanvas(scope)
	if err != nil {
		return model.Media{}, err
	}
	refs, public, err := repository.CanvasVisibleMaterialIDs(project.Document)
	if err != nil {
		return model.Media{}, err
	}
	var mediaIDs, publicIDs []string
	if key, ok := strings.CutPrefix(id, "public:"); ok {
		if !public[key] {
			favorited, err := repository.HasCanvasMaterialFavorite(scope, id)
			if err != nil {
				return model.Media{}, err
			}
			if !favorited {
				return model.Media{}, gorm.ErrRecordNotFound
			}
		}
		publicIDs = []string{key}
	} else {
		if !refs[id] {
			registered, err := repository.HasCanvasMaterialRegistration(scope, id)
			if err != nil {
				return model.Media{}, err
			}
			if !registered {
				favorited, err := repository.HasCanvasMaterialFavorite(scope, id)
				if err != nil {
					return model.Media{}, err
				}
				if !favorited {
					return model.Media{}, gorm.ErrRecordNotFound
				}
			}
		}
		mediaIDs = []string{id}
	}
	media, images, err := repository.ListCanvasMaterialMedia(scope, mediaIDs, publicIDs)
	switch {
	case err != nil:
		return model.Media{}, err
	case len(media) == 1:
		return media[0], nil
	case len(images) == 1 && images[0].Media.ID != "":
		return images[0].Media, nil
	default:
		return model.Media{}, gorm.ErrRecordNotFound
	}
}

func scopedCanvasMediaAccess(ctx context.Context, scope repository.CanvasScope, store imageStore, item model.Media, id string, download bool, filename string) (MediaAccess, error) {
	var access MediaAccess
	var err error
	if download && strings.HasPrefix(item.ContentType, "video/") {
		if filename == "" {
			filename = item.Filename
		}
		access, err = videoDownloadAccess(ctx, store, item, filename)
	} else {
		access, err = signMediaAccess(ctx, store, item)
	}
	if err != nil {
		return MediaAccess{}, err
	}
	if _, local := store.(localImageStore); local {
		path := "/api/v1/canvas/shared/" + url.PathEscape(scope.OwnerUID) + "/" + url.PathEscape(scope.ProjectID) + "/materials/" + url.PathEscape(id) + "/content"
		access.URL, access.PreviewURL = path, path
		if strings.HasPrefix(item.ContentType, "video/") {
			access.PreviewURL = ""
		}
		if download {
			access.URL += "?download=1&filename=" + url.QueryEscape(filename)
		}
	}
	return access, nil
}

func CanvasMaterialAccess(ctx context.Context, scope repository.CanvasScope, id string, download bool, filename string) (MediaAccess, error) {
	item, err := currentCanvasMaterial(scope, id)
	if err != nil {
		return MediaAccess{}, err
	}
	store, err := newImageStore()
	if err != nil {
		return MediaAccess{}, err
	}
	return scopedCanvasMediaAccess(ctx, scope, store, item, id, download, filename)
}

func OpenLocalCanvasMaterial(scope repository.CanvasScope, id string) (io.ReadCloser, model.Media, error) {
	item, err := currentCanvasMaterial(scope, id)
	if err != nil {
		return nil, item, err
	}
	store, err := newImageStore()
	if err != nil {
		return nil, item, err
	}
	local, ok := store.(localImageStore)
	if !ok {
		return nil, item, gorm.ErrRecordNotFound
	}
	file, err := local.Open(item.ObjectKey)
	return file, item, err
}

func CreateCanvasMaterialUpload(ctx context.Context, scope repository.CanvasScope, input MediaUploadIntentInput) (MediaUploadIntentView, error) {
	if _, err := SharedCanvasRevision(scope); err != nil {
		return MediaUploadIntentView{}, err
	}
	input.Intent = "library"
	return createMediaUploadIntent(ctx, PortalUser{UID: scope.OwnerUID}, input, &scope)
}

func CompleteCanvasMaterialUpload(ctx context.Context, scope repository.CanvasScope, id string, input MediaUploadCompletionInput) (MediaAccess, bool, error) {
	if _, err := SharedCanvasRevision(scope); err != nil {
		return MediaAccess{}, false, err
	}
	if _, err := repository.GetCanvasMaterialUpload(scope, id); err != nil {
		return MediaAccess{}, false, err
	}
	access, created, err := completeMediaUploadIntent(ctx, PortalUser{UID: scope.OwnerUID}, id, input, &scope)
	// A subsequent preview always goes through the same per-canvas check.
	return MediaAccess{MediaID: access.MediaID}, created, err
}

func SaveCanvasMaterialImage(ctx context.Context, scope repository.CanvasScope, filename, contentType string, data []byte) (MediaAccess, error) {
	if _, err := SharedCanvasRevision(scope); err != nil {
		return MediaAccess{}, err
	}
	detected := http.DetectContentType(data)
	if !strings.HasPrefix(detected, "image/") || mediaUploadExtensions[detected] == "" {
		return MediaAccess{}, safeMessageError{message: "图片格式无效"}
	}
	contentType = detected
	store, err := newImageStore()
	if err != nil {
		return MediaAccess{}, err
	}
	if _, ok := store.(localImageStore); !ok {
		return MediaAccess{}, safeMessageError{message: "请使用直传上传素材"}
	}
	access, err := saveImageWithRegistration(ctx, PortalUser{UID: scope.OwnerUID}, model.MediaSourceUpload, filename, contentType, data, false, &scope)
	return MediaAccess{MediaID: access.MediaID}, err
}
