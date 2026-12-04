package handler

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/service"
)

func CanvasSharePreview(w http.ResponseWriter, r *http.Request, id string) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		Fail(w, "未经过 Portal Gateway 身份验证")
		return
	}
	revision, err := strconv.Atoi(r.URL.Query().Get("revision"))
	if err != nil || revision < 1 {
		FailStatus(w, http.StatusBadRequest, "画布版本无效")
		return
	}
	result, err := service.PreviewCanvasShare(r.Context(), user, id, revision)
	if err != nil {
		writeCanvasProjectError(w, err)
		return
	}
	OK(w, result)
}

func CanvasShareRecipients(w http.ResponseWriter, r *http.Request) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		Fail(w, "未经过 Portal Gateway 身份验证")
		return
	}
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
	result, err := service.ListCanvasShareRecipients(user.UID, model.PortalMemberQuery{Query: r.URL.Query().Get("query"), Page: page, PageSize: pageSize})
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, result)
}

func ShareCanvasProject(w http.ResponseWriter, r *http.Request, id string) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		Fail(w, "未经过 Portal Gateway 身份验证")
		return
	}
	var input service.CanvasShareInput
	if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, false); err != nil {
		writeJSONRequestError(w, err, "请求参数无效")
		return
	}
	result, err := service.ShareCanvasProject(r.Context(), user, id, input)
	if errors.Is(err, service.ErrCanvasSharePreviewChanged) {
		FailDataStatus(w, http.StatusConflict, err.Error(), map[string]string{"code": "share_preview_changed"})
		return
	}
	if err != nil {
		writeCanvasProjectError(w, err)
		return
	}
	service.RecordOperation(r.Context(), service.OperationLogInput{Action: "canvas_share", TargetType: "canvas_project", TargetID: id})
	OK(w, result)
}
