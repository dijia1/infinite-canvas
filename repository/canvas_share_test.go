package repository

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/google/uuid"
)

func TestSharedCanvasDeliveryValidatesSourceAndCommitsWithReferences(t *testing.T) {
	useRepositoryTestDB(t, newRepositoryTestConfig(t, "shared_canvas_delivery"))
	ctx := t.Context()
	source := model.Media{
		ID: uuid.NewString(), OwnerUID: "delivery-owner", ObjectKey: uuid.NewString(), ObjectVersionID: "version",
		ObjectETag: "etag", ContentType: "image/png", Source: model.MediaSourceUpload,
	}
	if _, err := SaveMedia(source); err != nil {
		t.Fatal(err)
	}
	newDelivery := func(reference, target string) (model.CanvasProject, CanvasShareMediaLink) {
		return model.CanvasProject{
			ID: uuid.NewString(), OwnerUID: uuid.NewString(), Revision: 1,
			Document: model.CanvasProjectDocument(fmt.Sprintf(`{"nodes":[{"id":"image","type":"image","metadata":{"mediaId":%q}}]}`, reference)),
		}, CanvasShareMediaLink{Source: source, RecipientID: target}
	}
	for _, reason := range []string{"version changed", "permission lost", "invalid document reference"} {
		t.Run(reason, func(t *testing.T) {
			id := uuid.NewString()
			project, link := newDelivery(id, id)
			sender := source.OwnerUID
			switch reason {
			case "version changed":
				link.Source.ObjectVersionID = "old-version"
			case "permission lost":
				sender = "unrelated-sender"
			case "invalid document reference":
				project, link = newDelivery("unknown-recipient-resource", id)
			}
			if _, inserted, err := CreateCanvasProjectWithSharedMedia(ctx, project, sender, []CanvasShareMediaLink{link}); inserted || !errors.Is(err, ErrCanvasMediaUnavailable) {
				t.Fatalf("delivery was not rejected: inserted=%t, err=%v", inserted, err)
			}
			if _, found, err := GetCanvasProject(project.OwnerUID, project.ID); err != nil || found {
				t.Fatalf("failed delivery left a project: found=%t, err=%v", found, err)
			}
			if _, found, err := GetMedia(id); err != nil || found {
				t.Fatalf("failed delivery left a media row: found=%t, err=%v", found, err)
			}
		})
	}

	id := uuid.NewString()
	project, link := newDelivery(id, id)
	duplicateID := uuid.NewString()
	duplicate, duplicateLink := newDelivery(duplicateID, duplicateID)
	duplicate.ID, duplicate.OwnerUID = project.ID, project.OwnerUID
	var wg sync.WaitGroup
	results := make(chan struct {
		project  model.CanvasProject
		inserted bool
		err      error
	}, 2)
	for _, candidate := range []struct {
		project model.CanvasProject
		link    CanvasShareMediaLink
	}{{project, link}, {duplicate, duplicateLink}} {
		wg.Go(func() {
			saved, inserted, err := CreateCanvasProjectWithSharedMedia(ctx, candidate.project, source.OwnerUID, []CanvasShareMediaLink{candidate.link})
			results <- struct {
				project  model.CanvasProject
				inserted bool
				err      error
			}{saved, inserted, err}
		})
	}
	wg.Wait()
	first, second := <-results, <-results
	if first.err != nil || second.err != nil || first.inserted == second.inserted ||
		string(first.project.Document) != string(second.project.Document) {
		t.Fatalf("concurrent delivery did not return one project: %+v %+v", first, second)
	}
	items, err := ListPrivateMedia(project.OwnerUID, PrivateMediaKindImage)
	if err != nil || len(items) != 1 || items[0].ObjectKey != source.ObjectKey {
		t.Fatalf("concurrent delivery left wrong media rows: %+v %v", items, err)
	}
}
