package repository

import (
	"errors"
	"reflect"
	"testing"
)

func TestCanvasDocumentSeparatesVisibleAndRetainedMedia(t *testing.T) {
	document := []byte(`{"nodes":[
		{"id":"video","type":"video","metadata":{"mediaId":"mute","videoOriginalMediaId":"source","videoMutedMediaId":"mute"}},
		{"id":"legacy","type":"image","metadata":{"storageKey":"media:legacy:tag"}},
		{"id":"public","type":"image","metadata":{"mediaId":"mapped","publicImageId":"catalog"}},
		{"id":"external","type":"image","metadata":{"content":"https://example.invalid/image.png"}},
		{"id":"text","type":"text","metadata":{"mediaId":42}}
	]}`)
	visible, public, muted, err := CanvasMaterialReferences(document)
	if err == nil {
		t.Fatal("visible metadata projection accepted a malformed known field")
	}
	retained, err := CanvasDocumentMediaIDs(document)
	if err != nil || !reflect.DeepEqual(retained, map[string]struct{}{"mute": {}, "source": {}, "mapped": {}}) {
		t.Fatalf("retained media = %v, err = %v", retained, err)
	}
	valid := []byte(`{"nodes":[
		{"id":"video","type":"video","metadata":{"mediaId":"mute","videoOriginalMediaId":"source","videoMutedMediaId":"mute"}},
		{"id":"legacy","type":"image","metadata":{"storageKey":"media:legacy:tag"}},
		{"id":"public","type":"image","metadata":{"mediaId":"mapped","publicImageId":"catalog"}}
	]}`)
	visible, public, muted, err = CanvasMaterialReferences(valid)
	if err != nil || !reflect.DeepEqual(visible, map[string]bool{"mute": true, "legacy": true}) ||
		!reflect.DeepEqual(public, map[string]bool{"catalog": true}) || !reflect.DeepEqual(muted, map[string]string{"mute": "source"}) {
		t.Fatalf("visible = %v, public = %v, mute versions = %v, err = %v", visible, public, muted, err)
	}
	nodes, writeIDs, err := readCanvasMediaChangeDocument(valid)
	if err != nil || len(nodes) != 3 || nodes[0].ID != "video" || !reflect.DeepEqual(retained, writeIDs) {
		t.Fatalf("write nodes = %v, write references = %v, err = %v", nodes, writeIDs, err)
	}
	if _, err := CanvasDocumentMediaIDs([]byte("null")); !errors.Is(err, ErrCanvasMediaInvalidDocument) {
		t.Fatalf("null document error = %v", err)
	}
}
