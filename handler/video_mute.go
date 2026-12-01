package handler

import (
	"errors"
	"net/http"

	"github.com/basketikun/infinite-canvas/service"
)

func CanvasVideoMute(w http.ResponseWriter, r *http.Request, projectID, requestID string) {
	user, ok := service.PortalUserFromContext(r.Context())
	if !ok {
		Fail(w, "未经过 Portal Gateway 身份验证")
		return
	}
	var result service.VideoMuteView
	var err error
	if r.Method == http.MethodPost {
		var input service.VideoMuteInput
		if err := decodeJSONBody(w, r, &input, maxMetadataRequestBytes, true); err != nil {
			writeJSONRequestError(w, err, "静音请求无效")
			return
		}
		result, err = service.StartCanvasVideoMute(r.Context(), user, projectID, requestID, input)
	} else {
		result, err = service.GetCanvasVideoMute(r.Context(), user, projectID, requestID)
	}
	if errors.Is(err, service.ErrVideoMuteNotFound) {
		FailStatus(w, http.StatusNotFound, "静音请求不存在")
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, result)
}
