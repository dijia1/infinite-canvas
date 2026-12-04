package handler

import (
	"errors"
	"net/http"

	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func SharedCanvasList(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, ok := requirePortalUser(w, r, http.StatusUnauthorized)
	if !ok {
		return
	}
	items, err := service.ListSharedCanvases(user)
	writeSharedCanvasResult(w, items, err)
}

// SharedCanvasAction serves one route below /canvas/shared/:owner/:project.
// id is the trailing route parameter of routes that have one.
type SharedCanvasAction func(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, id string)

func SharedCanvasRequest(w http.ResponseWriter, r *http.Request, owner, project, id string, action SharedCanvasAction) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, ok := requirePortalUser(w, r, http.StatusUnauthorized)
	if !ok {
		return
	}
	action(w, r, repository.CanvasScope{OwnerUID: owner, ProjectID: project, ActorUID: user.UID}, id)
}

func SharedCanvasDocument(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	result, err := service.SharedCanvasDocument(scope)
	writeSharedCanvasResult(w, result, err)
}

func SharedCanvasRevision(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	result, err := service.SharedCanvasRevision(scope)
	writeSharedCanvasResult(w, result, err)
}

func ShareCanvas(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	writeSharedCanvasDone(w, service.SetCanvasShared(scope, true))
}

func UnshareCanvas(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	writeSharedCanvasDone(w, service.SetCanvasShared(scope, false))
}

func SharedCanvasViewers(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, _ string) {
	result, err := service.ListSharedCanvasViewers(scope)
	writeSharedCanvasResult(w, result, err)
}

func InviteSharedCanvasViewers(w http.ResponseWriter, r *http.Request, scope repository.CanvasScope, _ string) {
	var input struct {
		UIDs []string `json:"recipientUserUids"`
	}
	if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil {
		writeJSONRequestError(w, err, "请求参数无效")
		return
	}
	writeSharedCanvasDone(w, service.InviteSharedCanvasViewers(scope, input.UIDs))
}

func RemoveSharedCanvasViewer(w http.ResponseWriter, _ *http.Request, scope repository.CanvasScope, uid string) {
	writeSharedCanvasDone(w, service.RemoveSharedCanvasViewer(scope, uid))
}

// Actions without a result answer with an empty object.
func writeSharedCanvasDone(w http.ResponseWriter, err error) {
	writeSharedCanvasResult(w, struct{}{}, err)
}

func writeSharedCanvasResult(w http.ResponseWriter, value any, err error) {
	if err == nil {
		OK(w, value)
		return
	}
	if repository.CanvasScopeNotFound(err) {
		FailStatus(w, http.StatusNotFound, "内容不存在或你已失去访问权限")
		return
	}
	if errors.Is(err, service.ErrCanvasMaterialFavoritesDisabled) {
		FailStatus(w, http.StatusForbidden, "画布收藏暂未开放")
		return
	}
	if errors.Is(err, repository.ErrCanvasMaterialRemovalForbidden) {
		FailStatus(w, http.StatusForbidden, "无法移除这条上传登记")
		return
	}
	writeCanvasProjectError(w, err)
}
