package handler

import (
	"net/http"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/service"
)

func requirePortalUser(w http.ResponseWriter, r *http.Request, status int) (service.PortalUser, bool) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		FailStatus(w, status, "未经过 Portal Gateway 身份验证")
	}
	return user, ok
}

func AdminCurrent(w http.ResponseWriter, r *http.Request) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		Fail(w, "未登录或权限不足")
		return
	}
	OK(w, map[string]any{"id": user.UID, "username": user.Username, "role": model.AppRoleAdmin})
}
