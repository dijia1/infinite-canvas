package handler

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func SharedCanvasGraphMediaAccess(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, _ string) {
	var ids []string
	if r.Method == http.MethodPost {
		var input struct {
			IDs []string `json:"ids"`
		}
		if err := decodeJSONBody(w, r, &input, 1<<20, false); err != nil {
			writeJSONRequestError(w, err, "素材编号列表无效")
			return
		}
		if input.IDs == nil {
			FailStatus(w, http.StatusBadRequest, "请提供素材编号列表")
			return
		}
		ids = input.IDs
	}
	result, err := service.CanvasGraphMediaAccess(r.Context(), scope, ids)
	writeSharedCanvasResult(w, result, err)
}

func CanvasMaterialFavoriteIDs(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	result, err := service.CanvasMaterialFavoriteIDs(scope)
	writeSharedCanvasResult(w, result, err)
}

func CanvasMaterials(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, _ string) {
	result, err := service.ListCanvasMaterials(r.Context(), scope, r.URL.Query().Get("view") == "favorites")
	writeSharedCanvasResult(w, result, err)
}

func AddCanvasMaterialFavorite(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string) {
	writeSharedCanvasDone(w, service.AddCanvasMaterialFavorite(r.Context(), scope, id))
}

func RemoveCanvasMaterialFavorite(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string) {
	writeSharedCanvasDone(w, service.RemoveCanvasMaterialFavorite(r.Context(), scope, id))
}

func CanvasMaterialAccess(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string) {
	result, err := service.CanvasMaterialAccess(r.Context(), scope, id, r.URL.Query().Get("download") == "1", r.URL.Query().Get("filename"))
	writeSharedCanvasResult(w, result, err)
}

func CanvasMaterialContent(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string) {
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
}

func RemoveCanvasMaterial(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, id string) {
	writeSharedCanvasDone(w, service.RemoveCanvasMaterial(scope, id))
}

func CreateCanvasMaterialUpload(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, _ string) {
	var input service.MediaUploadIntentInput
	if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil {
		writeJSONRequestError(w, err, "请求参数无效")
		return
	}
	result, err := service.CreateCanvasMaterialUpload(r.Context(), scope, input)
	writeSharedCanvasResult(w, result, err)
}

func CompleteCanvasMaterialUpload(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string) {
	var input service.MediaUploadCompletionInput
	if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil && !errors.Is(err, io.EOF) {
		writeJSONRequestError(w, err, "请求参数无效")
		return
	}
	access, created, err := service.CompleteCanvasMaterialUpload(r.Context(), scope, id, input)
	if err == nil && created {
		recordCanvasMaterialUpload(r, access.MediaID)
	}
	writeSharedCanvasResult(w, access, err)
}

func UploadCanvasMaterialImage(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, _ string) {
	if _, err := service.SharedCanvasRevision(scope); err != nil {
		writeSharedCanvasResult(w, nil, err)
		return
	}
	data, header, ok := readImageUpload(w, r, "请选择有效的图片", "请选择有效的图片")
	if !ok {
		return
	}
	access, err := service.SaveCanvasMaterialImage(r.Context(), scope, header.Filename, header.Header.Get("Content-Type"), data)
	if err == nil {
		recordCanvasMaterialUpload(r, access.MediaID)
	}
	writeSharedCanvasResult(w, access, err)
}

func recordCanvasMaterialUpload(r *http.Request, id string) {
	service.RecordOperation(r.Context(), service.OperationLogInput{Action: "private_image_upload", TargetType: "media", TargetID: id, MediaIDs: []string{id}})
}
