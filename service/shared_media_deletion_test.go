package service

import (
	"bytes"
	"errors"
	"io"
	"os"
	"testing"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

func sharedMediaDeletionFixtures(t *testing.T, expiries ...*time.Time) []model.Media {
	t.Helper()
	database, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	key := "shared-deletion-test/" + newID("file") + ".png"
	items := make([]model.Media, 0, len(expiries))
	for _, expiry := range expiries {
		items = append(items, model.Media{
			ID: newID("media"), OwnerUID: newID("owner"), Source: model.MediaSourceUpload,
			ObjectKey: key, ObjectVersionID: "original", ObjectETag: "original", ContentType: "image/png", ExpiresAt: expiry,
		})
	}
	if err := database.Create(&items).Error; err != nil {
		t.Fatal(err)
	}
	return items
}

func requireSharedMediaRow(t *testing.T, id string, want bool) model.Media {
	t.Helper()
	item, found, err := repository.GetMedia(id)
	if err != nil || found != want {
		t.Fatalf("media %s found=%t, want=%t: %v", id, found, want, err)
	}
	return item
}

func TestSharedLocalFileSurvivesUntilLastOwnerDeletes(t *testing.T) {
	ctx := t.Context()
	items := sharedMediaDeletionFixtures(t, nil, nil)
	original, received := items[0], items[1]
	store, err := newImageStore()
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, original.ObjectKey, tinyPNG, "image/png"); err != nil {
		t.Fatal(err)
	}
	writer := PortalUser{UID: original.OwnerUID}
	reader := PortalUser{UID: received.OwnerUID}
	project, err := CreateCanvasProject(ctx, reader, CanvasProjectInput{
		ID: newID("shared-local"), Title: "Recipient canvas", Document: testValidCanvasDocument(received.ID),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeletePrivateMedia(ctx, writer, original.ID); err != nil {
		t.Fatal(err)
	}
	requireSharedMediaRow(t, original.ID, false)
	if err := DeletePrivateMedia(ctx, reader, received.ID); err == nil {
		t.Fatal("recipient deleted a record still referenced by their canvas")
	}
	file, _, err := OpenLocalMedia(ctx, reader, received.ID)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(file)
	_ = file.Close()
	if err != nil || !bytes.Equal(data, tinyPNG) {
		t.Fatalf("recipient lost shared bytes: %v", err)
	}
	if err := DeleteCanvasProject(ctx, reader, project.ID, project.Revision); err != nil {
		t.Fatal(err)
	}
	if item := requireSharedMediaRow(t, received.ID, true); item.ExpiresAt != nil {
		t.Fatalf("deleting the canvas expired the private asset: %v", item.ExpiresAt)
	}
	if err := DeletePrivateMedia(ctx, reader, received.ID); err != nil {
		t.Fatal(err)
	}
	requireSharedMediaRow(t, received.ID, false)
	if file, err := store.Get(ctx, original.ObjectKey); !errors.Is(err, os.ErrNotExist) {
		if file != nil {
			_ = file.Close()
		}
		t.Fatalf("last deletion left the local file: %v", err)
	}
}

func TestSharedOSSObjectSurvivesUploadCleanupExpiryAndPublicDeletion(t *testing.T) {
	ctx := t.Context()
	current := time.Now().UTC()
	past := current.Add(-time.Hour)
	items := sharedMediaDeletionFixtures(t, nil, &past, nil)
	published, expiring, surviving := items[0], items[1], items[2]
	fixture := newOSSCleanupFixture(t)
	fixture.versions[published.ObjectKey] = map[string]bool{"original": false}
	intent := model.MediaUploadIntent{ID: newID("intent"), OwnerUID: expiring.OwnerUID, ObjectKey: expiring.ObjectKey,
		Intent: repository.InternalMediaUploadIntent, ExpiresAt: past.Format(time.RFC3339Nano), CompletedMediaID: expiring.ID}
	if err := repository.SaveMediaUploadIntent(intent); err != nil {
		t.Fatal(err)
	}
	public, err := repository.SavePublicImage(model.PublicImage{ID: newID("public"), MediaID: published.ID, UploaderUID: published.OwnerUID})
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := repository.ClaimCanvasMediaCleanupBatch([]string{expiring.ID}, current, canvasMediaCleanupLease)
	if err != nil || len(claimed) != 1 {
		t.Fatalf("expired record claims=%d: %v", len(claimed), err)
	}
	if err := deleteClaimedCanvasMedia(ctx, fixture.store, claimed, func() time.Time { return current }); err != nil {
		t.Fatal(err)
	}
	requireSharedMediaRow(t, expiring.ID, false)
	if err := cleanupMediaUploadIntent(ctx, fixture.store, intent.ID, current); err != nil {
		t.Fatal(err)
	}
	if fixture.lists != 0 {
		t.Fatalf("expiry or upload cleanup reached OSS for a shared object: %d calls", fixture.lists)
	}
	publicClaim, err := repository.PreparePublicImageDeletion(public.ID, current)
	if err != nil {
		t.Fatal(err)
	}
	if done, err := deleteClaimedMediaObject(ctx, fixture.store, publicClaim, current); err != nil || done {
		t.Fatalf("public deletion reached storage with a private record left: %t, %v", done, err)
	}
	requireSharedMediaRow(t, published.ID, false)
	if _, exists, err := repository.GetPublicImage(public.ID); err != nil || exists {
		t.Fatalf("public listing remains: found=%t, err=%v", exists, err)
	}
	requireSharedMediaRow(t, surviving.ID, true)
	if fixture.lists != 0 || len(fixture.versions[published.ObjectKey]) != 1 {
		t.Fatal("public deletion changed the surviving private copy's OSS object")
	}
}

func TestConcurrentSharedOSSDeletionKeepsOneClaimForRetry(t *testing.T) {
	for _, failStorage := range []bool{false, true} {
		name := "success"
		if failStorage {
			name = "retry after storage error"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			current := time.Now().UTC()
			items := sharedMediaDeletionFixtures(t, nil, nil)
			fixture := newOSSCleanupFixture(t)
			key := items[0].ObjectKey
			fixture.versions[key] = map[string]bool{"original": false, "older": false}
			if failStorage {
				fixture.failVersion = "original"
			}

			var claims []model.Media
			for _, item := range items {
				claim, err := repository.PreparePrivateMediaDeletion(item.ID, item.OwnerUID, current)
				if err != nil {
					t.Fatal(err)
				}
				claims = append(claims, claim)
			}
			type deletion struct {
				claim model.Media
				done  bool
				err   error
			}
			results := make(chan deletion, len(claims))
			for _, claim := range claims {
				go func() {
					done, err := deleteClaimedMediaObject(ctx, fixture.store, claim, current)
					if done && err == nil {
						_, err = repository.DeleteClaimedCanvasMedia(claim.ID, claim.CleanupClaimID)
					}
					results <- deletion{claim, done, err}
				}()
			}
			var physical int
			var retry model.Media
			for range claims {
				select {
				case <-time.After(5 * time.Second):
					t.Fatal("concurrent deletion did not finish")
				case result := <-results:
					if result.err != nil {
						if !failStorage || retry.ID != "" {
							t.Fatal(result.err)
						}
						retry = result.claim
					} else {
						requireSharedMediaRow(t, result.claim.ID, false)
					}
					if result.done {
						physical++
					}
				}
			}
			if failStorage {
				if retry.ID == "" || physical != 0 {
					t.Fatalf("failed removal lost its claim or reported success: %s %d", retry.ID, physical)
				}
				if row := requireSharedMediaRow(t, retry.ID, true); row.CleanupStatus != model.MediaCleanupDeleting || row.CleanupClaimID != retry.CleanupClaimID {
					t.Fatalf("last record lost its retry state: %+v", row)
				}
				fixture.failVersion = ""
				if err := deleteClaimedCanvasMedia(ctx, fixture.store, []model.Media{retry}, func() time.Time { return current }); err != nil {
					t.Fatal(err)
				}
			} else if physical != 1 || fixture.lists != 1 {
				t.Fatalf("physical deletions=%d, OSS list calls=%d", physical, fixture.lists)
			}
			for _, item := range items {
				requireSharedMediaRow(t, item.ID, false)
			}
			if len(fixture.versions[key]) != 0 {
				t.Fatal("versions remain after the last deletion")
			}
		})
	}
}
