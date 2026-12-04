package repository

import (
	"errors"
	"time"

	"github.com/basketikun/infinite-canvas/model"
	"gorm.io/gorm"
)

var (
	errMediaPreparingImage  = errors.New("素材正在被图片任务准备使用")
	errMediaInCanvasOrFlow  = errors.New("素材正在被画布素材栏或自动化流程使用")
	errMediaInWorkflow      = errors.New("素材正在被自动化流程或运行记录使用")
	errMediaInPublicImport  = errors.New("素材正在被个人画板导入，请稍后重试")
	errMediaInVideoTask     = errors.New("素材正在被视频任务使用")
	errMediaInCanvas        = errors.New("素材正在被画布使用")
	errMediaInPublicLibrary = errors.New("素材仍在公共素材库")
)

// Use under the media row lock. A cleanup batch can reuse one owner snapshot
// across all its locked media. Public deletion checks legacy links across users.
type mediaReferenceCheck struct {
	tx            *gorm.DB
	now           time.Time
	canvasByOwner map[string]map[string]struct{}
}

func (check *mediaReferenceCheck) deletionHold(item model.Media, publicImageID string, inPublicLibrary bool) error {
	if err := ensureCanvasMaterialNotFavorited(check.tx, item.ID); err != nil {
		return err
	}
	if publicImageID != "" {
		held, err := publicImageCanvasReferenced(check.tx, publicImageID, item.ID)
		if err != nil {
			return err
		}
		if held {
			return ErrPublicImageCanvasReferenced
		}
		importing, err := publicImageImportReferenced(check.tx, item.ID, check.now)
		if err != nil {
			return err
		}
		if importing {
			return errMediaInPublicImport
		}
	}
	preparing, err := imageTaskPreparingMediaReferenced(check.tx, item.ID)
	if err != nil {
		return err
	}
	if preparing {
		return errMediaPreparingImage
	}
	if publicImageID != "" {
		held, err := workflowMediaReferenced(check.tx, item.ID)
		if err != nil {
			return err
		}
		if held {
			return errMediaInWorkflow
		}
	} else {
		held, err := mediaReferencedOutsideCanvasDocuments(check.tx, item.ID)
		if err != nil {
			return err
		}
		if held {
			return errMediaInCanvasOrFlow
		}
		if inPublicLibrary {
			return errMediaInPublicLibrary
		}
	}
	held, err := videoTaskReferences(check.tx, item.ID, check.now)
	if err != nil {
		return err
	}
	if held {
		return errMediaInVideoTask
	}
	if publicImageID != "" {
		return nil
	}
	return check.ownerCanvasHold(item)
}

func (check *mediaReferenceCheck) ownerCanvasHold(item model.Media) error {
	refs, loaded := check.canvasByOwner[item.OwnerUID]
	if !loaded {
		var err error
		refs, err = canvasMediaReferences(check.tx, item.OwnerUID)
		if err != nil {
			return err
		}
		if check.canvasByOwner == nil {
			check.canvasByOwner = make(map[string]map[string]struct{})
		}
		check.canvasByOwner[item.OwnerUID] = refs
	}
	if _, held := refs[item.ID]; held {
		return errMediaInCanvas
	}
	return nil
}
