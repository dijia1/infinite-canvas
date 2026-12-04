package handler

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestImageUploadMultipartErrors(t *testing.T) {
	const contentType = "multipart/form-data; boundary=upload"
	for _, endpoint := range []struct {
		name   string
		handle http.HandlerFunc
	}{
		{"private library", UploadImage},
		{"public library", AdminUploadPublicImage},
	} {
		t.Run(endpoint.name, func(t *testing.T) {
			for _, tt := range []struct {
				name string
				body io.Reader
				msg  string
			}{
				{"malformed form", strings.NewReader("invalid"), "上传图片无效"},
				{"missing file", strings.NewReader("--upload--\r\n"), "请选择图片"},
				{"too large", io.MultiReader(
					strings.NewReader("--upload\r\nContent-Disposition: form-data; name=\"image\"; filename=\"test.png\"\r\n\r\n"),
					io.LimitReader(zeroImageBytes{}, maxUploadRequestBytes+1),
				), "上传图片无效"},
			} {
				t.Run(tt.name, func(t *testing.T) {
					request := httptest.NewRequest(http.MethodPost, "/", tt.body)
					request.Header.Set("Content-Type", contentType)
					recorder := httptest.NewRecorder()
					endpoint.handle(recorder, request)
					var body response
					if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
						t.Fatal(err)
					}
					if recorder.Code != http.StatusOK || body.Code != 1 || body.Msg != tt.msg {
						t.Fatalf("status=%d response=%+v, want %q", recorder.Code, body, tt.msg)
					}
				})
			}
		})
	}
}

type zeroImageBytes struct{}

func (zeroImageBytes) Read(buffer []byte) (int, error) {
	clear(buffer)
	return len(buffer), nil
}
