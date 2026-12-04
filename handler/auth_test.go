package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandlerIdentityErrorsKeepTheirStatus(t *testing.T) {
	for _, tt := range []struct {
		name   string
		handle http.HandlerFunc
		status int
	}{
		{"workflows", Workflows, http.StatusOK},
		{"shared canvas", SharedCanvasList, http.StatusUnauthorized},
	} {
		t.Run(tt.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			tt.handle(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
			var body response
			if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if recorder.Code != tt.status || body.Code != 1 || body.Msg != "未经过 Portal Gateway 身份验证" {
				t.Fatalf("status=%d response=%+v", recorder.Code, body)
			}
		})
	}
}
