package handler

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func sharedCanvasMaterialRequest(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, action, id string) {
	ctx := r.Context()
	var result any = struct{}{}
	var err error
	switch action {
	case "graph-media-access":
		result, err = service.CanvasGraphMediaAccess(ctx, scope)
	case "materials":
		result, err = service.ListCanvasMaterials(ctx, scope, r.URL.Query().Get("view") == "favorites")
	case "material-favorite-add":
		if !config.Cfg.CanvasMaterialFavoritesEnabled {
			FailStatus(w, http.StatusForbidden, "画布收藏暂未开放")
			return
		}
		err = repository.AddCanvasMaterialFavorite(ctx, scope, id)
	case "material-favorite-remove":
		err = repository.RemoveCanvasMaterialFavorite(ctx, scope, id)
	case "material-access":
		result, err = service.CanvasMaterialAccess(ctx, scope, id, r.URL.Query().Get("download") == "1", r.URL.Query().Get("filename"))
	case "material-content":
		file, item, err := service.OpenLocalCanvasMaterial(scope, id)
		if err != nil {
			writeSharedCanvasResult(w, nil, err)
			return
		}
		defer file.Close()
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("Content-Type", item.ContentType)
		if r.URL.Query().Get("download") == "1" {
			disposition := mime.FormatMediaType("attachment", map[string]string{"filename": item.Filename})
			if strings.HasPrefix(item.ContentType, "video/") {
				name := r.URL.Query().Get("filename")
				if name == "" {
					name = item.Filename
				}
				disposition = service.VideoDownloadDisposition(name)
			}
			w.Header().Set("Content-Disposition", disposition)
		}
		if seekable, ok := file.(io.ReadSeeker); ok {
			http.ServeContent(w, r, item.Filename, time.Time{}, seekable)
		} else {
			_, _ = io.Copy(w, file)
		}
		return
	case "material-remove":
		err = repository.RemoveCanvasMaterial(scope, id)
	case "material-intent":
		var input service.MediaUploadIntentInput
		if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil {
			writeJSONRequestError(w, err, "请求参数无效")
			return
		}
		result, err = service.CreateCanvasMaterialUpload(ctx, scope, input)
	case "material-complete":
		var input service.MediaUploadCompletionInput
		if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil && !errors.Is(err, io.EOF) {
			writeJSONRequestError(w, err, "请求参数无效")
			return
		}
		var created bool
		var access service.MediaAccess
		access, created, err = service.CompleteCanvasMaterialUpload(ctx, scope, id, input)
		if err == nil && created {
			recordCanvasMaterialUpload(r, access.MediaID)
		}
		result = access
	case "material-image":
		if _, err := service.SharedCanvasRevision(scope); err != nil {
			writeSharedCanvasResult(w, nil, err)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxUploadRequestBytes)
		file, header, err := r.FormFile("image")
		if r.MultipartForm != nil {
			defer r.MultipartForm.RemoveAll()
		}
		if err != nil {
			Fail(w, "请选择有效的图片")
			return
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, 50<<20+1))
		if err != nil {
			Fail(w, "读取图片失败")
			return
		}
		access, err := service.SaveCanvasMaterialImage(ctx, scope, header.Filename, header.Header.Get("Content-Type"), data)
		if err == nil {
			recordCanvasMaterialUpload(r, access.MediaID)
		}
		writeSharedCanvasResult(w, access, err)
		return
	}
	writeSharedCanvasResult(w, result, err)
}

func recordCanvasMaterialUpload(r *http.Request, id string) {
	service.RecordOperation(r.Context(), service.OperationLogInput{Action: "private_image_upload", TargetType: "media", TargetID: id, MediaIDs: []string{id}})
}
