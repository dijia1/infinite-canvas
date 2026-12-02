package handler

import (
	"errors"
	"net/http"

	"github.com/basketikun/infinite-canvas/repository"
	"github.com/basketikun/infinite-canvas/service"
)

func SharedCanvasList(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		FailStatus(w, http.StatusUnauthorized, "未经过 Portal Gateway 身份验证")
		return
	}
	items, err := service.ListSharedCanvases(user)
	writeSharedCanvasResult(w, items, err)
}

func SharedCanvasRequest(w http.ResponseWriter, r *http.Request, owner, project, action, id string) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		FailStatus(w, http.StatusUnauthorized, "未经过 Portal Gateway 身份验证")
		return
	}
	scope := repository.CanvasScope{OwnerUID: owner, ProjectID: project, ActorUID: user.UID}
	var result any = struct{}{}
	var err error
	switch action {
	case "document":
		result, err = service.SharedCanvasDocument(scope)
	case "revision":
		result, err = service.SharedCanvasRevision(scope)
	case "sharing":
		err = service.SetCanvasShared(scope, r.Method == http.MethodPost)
	case "members":
		switch r.Method {
		case http.MethodGet:
			result, err = service.ListSharedCanvasViewers(scope)
		case http.MethodPost:
			var input struct {
				UIDs []string `json:"recipientUserUids"`
			}
			if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil {
				writeJSONRequestError(w, err, "请求参数无效")
				return
			}
			err = service.InviteSharedCanvasViewers(scope, input.UIDs)
		case http.MethodDelete:
			err = service.RemoveSharedCanvasViewer(scope, id)
		}
	default:
		sharedCanvasMaterialRequest(w, r, scope, action, id)
		return
	}
	writeSharedCanvasResult(w, result, err)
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
	if errors.Is(err, repository.ErrCanvasMaterialRemovalForbidden) {
		FailStatus(w, http.StatusForbidden, "无法移除这条上传登记")
		return
	}
	writeCanvasProjectError(w, err)
}
