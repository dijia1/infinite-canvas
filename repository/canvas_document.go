package repository

import (
	"errors"
	"strings"

	"github.com/basketikun/infinite-canvas/internal/canvasdocument"
)

var ErrCanvasMediaInvalidDocument = errors.New("canvas media document is invalid")

// CanvasDocumentMediaIDs fails closed so malformed persisted JSON cannot make
// referenced media appear safe to delete. Image nodes without media IDs may
// contain external images and do not own a stored-media reference.
func CanvasDocumentMediaIDs(document []byte) (map[string]struct{}, error) {
	nodes, exists, err := canvasdocument.DecodeNodes[canvasReferenceNode](document)
	if err != nil || !exists {
		return nil, ErrCanvasMediaInvalidDocument
	}
	ids := make(map[string]struct{})
	for _, node := range nodes {
		if err := collectCanvasMediaIDs(ids, node); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

type canvasReferenceNode struct {
	Type     string         `json:"type"`
	Metadata map[string]any `json:"metadata"`
}

func collectCanvasMediaIDs(ids map[string]struct{}, node canvasReferenceNode) error {
	if node.Type != "image" && node.Type != "video" {
		return nil
	}
	keys := []string{"mediaId"}
	if node.Type == "video" {
		keys = append(keys, "videoOriginalMediaId", "videoMutedMediaId")
	}
	for _, key := range keys {
		raw := node.Metadata[key]
		if raw == nil {
			continue
		}
		id, ok := raw.(string)
		if !ok {
			return ErrCanvasMediaInvalidDocument
		}
		if id = strings.TrimSpace(id); id != "" {
			ids[id] = struct{}{}
		}
	}
	return nil
}

type canvasDocumentNode struct {
	ID string `json:"id"`
	canvasReferenceNode
}

func readCanvasMediaChangeDocument(document []byte) ([]canvasDocumentNode, map[string]struct{}, error) {
	nodes, exists, err := canvasdocument.DecodeNodes[canvasDocumentNode](document)
	if err != nil || !exists {
		return nil, nil, ErrCanvasMediaInvalidDocument
	}
	ids := make(map[string]struct{})
	for _, node := range nodes {
		if err := collectCanvasMediaIDs(ids, node.canvasReferenceNode); err != nil {
			return nil, nil, err
		}
	}
	return nodes, ids, nil
}

func canvasReferenceString(node canvasDocumentNode, key string) string {
	value, _ := node.Metadata[key].(string)
	return value
}

func sameCanvasImageReference(a, b canvasDocumentNode) bool {
	if a.ID != b.ID || a.Type != b.Type {
		return false
	}
	for _, key := range []string{"mediaId", "publicImageId", "assetId"} {
		if canvasReferenceString(a, key) != canvasReferenceString(b, key) {
			return false
		}
	}
	return true
}

func CanvasVisibleMaterialIDs(document []byte) (map[string]bool, map[string]bool, error) {
	media, public, _, err := CanvasMaterialReferences(document)
	return media, public, err
}

// mutedOrigins includes only active muted versions. The other side of a pair
// is retained by the document but does not represent another visible node.
func CanvasMaterialReferences(document []byte) (media, public map[string]bool, mutedOrigins map[string]string, err error) {
	nodes, _, err := canvasdocument.DecodeNodes[struct {
		Type     string `json:"type"`
		Metadata struct {
			MediaID    string `json:"mediaId"`
			PublicID   string `json:"publicImageId"`
			StorageKey string `json:"storageKey"`
			OriginalID string `json:"videoOriginalMediaId"`
			MutedID    string `json:"videoMutedMediaId"`
		} `json:"metadata"`
	}](document)
	if err != nil {
		return nil, nil, nil, err
	}
	media, public, mutedOrigins = map[string]bool{}, map[string]bool{}, map[string]string{}
	for _, node := range nodes {
		if node.Type != "image" && node.Type != "video" {
			continue
		}
		meta := node.Metadata
		switch {
		case meta.PublicID != "":
			public[meta.PublicID] = true
		case meta.MediaID != "":
			media[meta.MediaID] = true
			if node.Type == "video" && meta.MediaID == meta.MutedID && meta.OriginalID != "" && meta.OriginalID != meta.MutedID {
				mutedOrigins[meta.MutedID] = meta.OriginalID
			}
		case strings.HasPrefix(meta.StorageKey, "media:"):
			if id := strings.SplitN(strings.TrimPrefix(meta.StorageKey, "media:"), ":", 2)[0]; id != "" {
				media[id] = true
			}
		}
	}
	return media, public, mutedOrigins, nil
}
