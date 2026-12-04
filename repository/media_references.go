package repository

import (
	"errors"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
)

// mediaHold names what still needs a media object. Deletion paths refuse on
// any hold and report its message. Cleanup decides per hold whether to wait,
// to postpone, or to cancel the expiry.
type mediaHold int

const (
	mediaHoldNone mediaHold = iota
	mediaHoldFavorite
	mediaHoldPublicCanvas
	mediaHoldPublicImport
	mediaHoldPreparingImage
	mediaHoldMaterialOrWorkflow
	mediaHoldWorkflow
	mediaHoldPublicLibrary
	mediaHoldVideoTask
	mediaHoldOwnerCanvas
)

var mediaHoldErrors = map[mediaHold]error{
	mediaHoldFavorite:           ErrCanvasMaterialFavorited,
	mediaHoldPublicCanvas:       ErrPublicImageCanvasReferenced,
	mediaHoldPublicImport:       errors.New("素材正在被个人画板导入，请稍后重试"),
	mediaHoldPreparingImage:     errors.New("素材正在被图片任务准备使用"),
	mediaHoldMaterialOrWorkflow: errors.New("素材正在被画布素材栏或自动化流程使用"),
	mediaHoldWorkflow:           errors.New("素材正在被自动化流程或运行记录使用"),
	mediaHoldPublicLibrary:      errors.New("素材仍在公共素材库"),
	mediaHoldVideoTask:          errors.New("素材正在被视频任务使用"),
	mediaHoldOwnerCanvas:        errors.New("素材正在被画布使用"),
}

// refusal is nil when nothing holds the media.
func (hold mediaHold) refusal() error {
	return mediaHoldErrors[hold]
}

// Use under the media row lock. One check can serve every locked media of a
// transaction: the saved canvases of an owner are read once.
type mediaReferenceCheck struct {
	tx            *gorm.DB
	now           time.Time
	canvasByOwner map[string]map[string]struct{}
}

type mediaHoldProbe struct {
	hold mediaHold
	held func() (bool, error)
}

func firstMediaHold(probes ...mediaHoldProbe) (mediaHold, error) {
	for _, probe := range probes {
		held, err := probe.held()
		if err != nil {
			return mediaHoldNone, err
		}
		if held {
			return probe.hold, nil
		}
	}
	return mediaHoldNone, nil
}

// privateDeletionHold checks a private media object. inPublicLibrary is the
// caller's lookup of a public image that publishes this media.
func (check *mediaReferenceCheck) privateDeletionHold(item model.Media, inPublicLibrary bool) (mediaHold, error) {
	return firstMediaHold(
		mediaHoldProbe{mediaHoldFavorite, func() (bool, error) { return check.favorited(item.ID) }},
		mediaHoldProbe{mediaHoldPreparingImage, func() (bool, error) { return imageTaskPreparingMediaReferenced(check.tx, item.ID) }},
		mediaHoldProbe{mediaHoldMaterialOrWorkflow, func() (bool, error) { return mediaReferencedOutsideCanvasDocuments(check.tx, item.ID) }},
		mediaHoldProbe{mediaHoldPublicLibrary, func() (bool, error) { return inPublicLibrary, nil }},
		mediaHoldProbe{mediaHoldVideoTask, func() (bool, error) { return videoTaskReferences(check.tx, item.ID, check.now) }},
		mediaHoldProbe{mediaHoldOwnerCanvas, func() (bool, error) { return check.ownerCanvasHeld(item) }},
	)
}

// publicDeletionHold checks the media behind a public image. Canvases of any
// user may still link to it by the public image ID.
func (check *mediaReferenceCheck) publicDeletionHold(item model.Media, publicImageID string) (mediaHold, error) {
	return firstMediaHold(
		mediaHoldProbe{mediaHoldFavorite, func() (bool, error) { return check.favorited(item.ID) }},
		mediaHoldProbe{mediaHoldPublicCanvas, func() (bool, error) { return publicImageCanvasReferenced(check.tx, publicImageID, item.ID) }},
		mediaHoldProbe{mediaHoldPublicImport, func() (bool, error) { return publicImageImportReferenced(check.tx, item.ID, check.now) }},
		mediaHoldProbe{mediaHoldPreparingImage, func() (bool, error) { return imageTaskPreparingMediaReferenced(check.tx, item.ID) }},
		mediaHoldProbe{mediaHoldWorkflow, func() (bool, error) { return workflowMediaReferenced(check.tx, item.ID) }},
		mediaHoldProbe{mediaHoldVideoTask, func() (bool, error) { return videoTaskReferences(check.tx, item.ID, check.now) }},
	)
}

func (check *mediaReferenceCheck) favorited(mediaID string) (bool, error) {
	err := ensureCanvasMaterialNotFavorited(check.tx, mediaID)
	if errors.Is(err, ErrCanvasMaterialFavorited) {
		return true, nil
	}
	return false, err
}

func (check *mediaReferenceCheck) ownerCanvasHeld(item model.Media) (bool, error) {
	refs, loaded := check.canvasByOwner[item.OwnerUID]
	if !loaded {
		var err error
		refs, err = canvasMediaReferences(check.tx, item.OwnerUID)
		if err != nil {
			return false, err
		}
		if check.canvasByOwner == nil {
			check.canvasByOwner = make(map[string]map[string]struct{})
		}
		check.canvasByOwner[item.OwnerUID] = refs
	}
	_, held := refs[item.ID]
	return held, nil
}
