package service

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/config"
	"github.com/basketikun/infinite-canvas/repository"
)

func TestGeneratedVideoSaveAndRecovery(t *testing.T) {
	payload := []byte("encoded media bytes")
	header := videoTestAtom("ftyp", []byte("isom\x00\x00\x02\x00isommp41"))
	mediaBox := videoTestAtom("mdat", payload)
	indexWithOffset := func(offset uint32) []byte {
		table := make([]byte, 12)
		binary.BigEndian.PutUint32(table[4:], 1)
		binary.BigEndian.PutUint32(table[8:], offset)
		for _, typ := range []string{"stco", "stbl", "minf", "mdia", "trak", "moov"} {
			table = videoTestAtom(typ, table)
		}
		return table
	}
	originalOffset := uint32(len(header) + 8)
	index := indexWithOffset(originalOffset)
	late := bytes.Join([][]byte{header, mediaBox, index}, nil)
	front := bytes.Join([][]byte{header, indexWithOffset(originalOffset + uint32(len(index))), mediaBox}, nil)
	// qt-faststart supports a final moov; a valid trailing free atom keeps
	// this source on the original-bytes fallback.
	trailing := append(bytes.Clone(late), videoTestAtom("free", nil)...)
	for _, test := range []struct {
		name                   string
		source, expected       []byte
		knownLength, needsTool bool
	}{
		{"index-at-end", late, front, true, true},
		{"already-optimized", front, front, false, false},
		{"unsupported-layout", trailing, trailing, true, true},
		{"opaque-provider-result", payload, payload, false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.needsTool {
				if _, err := exec.LookPath("qt-faststart"); err != nil {
					t.Skip("qt-faststart is provided by the production image")
				}
			}
			var providerReads, puts, gets atomic.Int32
			provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				providerReads.Add(1)
				if test.knownLength {
					w.Header().Set("Content-Length", fmt.Sprint(len(test.source)))
				}
				mid := len(test.source) / 2
				w.Write(test.source[:mid])
				w.(http.Flusher).Flush()
				w.Write(test.source[mid:])
			}))
			defer provider.Close()
			var mu sync.Mutex
			var stored []byte
			ossServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.Method {
				case http.MethodPut:
					puts.Add(1)
					content, err := io.ReadAll(r.Body)
					if err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if !bytes.Equal(content, test.expected) || r.Header.Get("Content-Type") != "video/mp4" || r.ContentLength != int64(len(test.expected)) {
						t.Error("unexpected MP4 bytes or headers in OSS")
					}
					mu.Lock()
					stored = content
					mu.Unlock()
					w.Header().Set("x-oss-version-id", "result-version")
					w.Header().Set("ETag", "result-etag")
				case http.MethodHead:
					mu.Lock()
					defer mu.Unlock()
					if stored == nil {
						w.WriteHeader(http.StatusNotFound)
						return
					}
					w.Header().Set("Content-Length", fmt.Sprint(len(stored)))
					w.Header().Set("Content-Type", "video/mp4")
					w.Header().Set("x-oss-version-id", "result-version")
					w.Header().Set("ETag", "result-etag")
				default:
					gets.Add(1)
					http.Error(w, "OSS result downloads are forbidden", http.StatusBadRequest)
				}
			}))
			defer ossServer.Close()
			previousConfig, previousClient := config.Cfg, videoDownloadClient
			t.Cleanup(func() { config.Cfg, videoDownloadClient = previousConfig, previousClient })
			config.Cfg.MediaStorage = "oss"
			config.Cfg.OSSRegion, config.Cfg.OSSBucket = "cn-test", "test"
			config.Cfg.OSSInternalEndpoint, config.Cfg.OSSPublicEndpoint = ossServer.URL, ossServer.URL
			config.Cfg.OSSAccessKeyID, config.Cfg.OSSAccessKeySecret = "fake", "fake"
			config.Cfg.OSSSignedURLTTL = "15m"
			videoDownloadClient = provider.Client()
			item, current := seedWorkerVideo(t, "saving", workerVideoProvider{})
			output := videoOutputReservation{ID: newID("video-result"), ObjectKey: newID("video-output") + ".mp4"}
			encoded, _ := json.Marshal([]videoOutputReservation{output})
			item.PendingOutputsJSON = string(encoded)
			item.RequestJSON = `{"seconds":5,"size":"9:16","resolution":"720p"}`
			item.ResultURLsJSON = fmt.Sprintf(`["%s/result.mp4"]`, provider.URL)
			if err := repository.UpdateClaimedVideoTask(item, map[string]any{"pending_outputs_json": item.PendingOutputsJSON, "request_json": item.RequestJSON, "result_urls_json": item.ResultURLsJSON}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := processVideoTaskStep(ctx, item, current); err != nil {
				t.Fatal(err)
			}
			if task := readWorkerVideo(t, item); task.Status != "succeeded" {
				t.Fatalf("saved video was not published: %+v", task)
			}
			media, found, err := repository.GetMedia(output.ID)
			if err != nil || !found || media.Duration != 5 || media.Width != 0 || media.Height != 0 || media.Bytes != int64(len(test.expected)) || media.ObjectVersionID != "result-version" {
				t.Fatalf("wrong result metadata: %+v %v", media, err)
			}
			if media.ExpiresAt != nil {
				t.Fatalf("generated video must enter the formal library: expires=%v", media.ExpiresAt)
			}
			library, err := ListPrivateImages(ctx, PortalUser{UID: item.OwnerUID}, "video")
			if err != nil {
				t.Fatal(err)
			}
			inLibrary := false
			for _, saved := range library.Items {
				if saved.ID == output.ID {
					inLibrary = true
				}
			}
			if !inLibrary {
				t.Fatalf("generated video missing from library: %+v", library)
			}
			item.ResultURLsJSON = `["https://expired.invalid/video.mp4"]`
			results, err := saveVideoTaskResults(ctx, item)
			if err != nil || len(results) != 1 || results[0].ID != output.ID {
				t.Fatalf("stored result recovery: %+v %v", results, err)
			}
			if providerReads.Load() != 1 || puts.Load() != 1 || gets.Load() != 0 {
				t.Fatalf("provider reads=%d puts=%d OSS downloads=%d", providerReads.Load(), puts.Load(), gets.Load())
			}
		})
	}
}

func TestGeneratedVideoRejectsOversizedResult(t *testing.T) {
	_, err := putGeneratedVideo(context.Background(), nil, "result.mp4", strings.NewReader("x"), maxVideoBytes+1)
	if err == nil || !strings.Contains(err.Error(), "100 MB") {
		t.Fatalf("large video accepted: %v", err)
	}
}

func videoTestAtom(kind string, content []byte) []byte {
	atom := make([]byte, 8, 8+len(content))
	binary.BigEndian.PutUint32(atom, uint32(8+len(content)))
	copy(atom[4:], kind)
	return append(atom, content...)
}
