package providers

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/basketikun/infinite-canvas/ai"
)

const apimartSeedance20MiniModel = "seedance-2.0-mini"
const apimartSeedance25Model = "seedance-2.5"
const apimartMagi2Model = "magi-2"
const apimartHappyWanModel = "happywan"

var apimartSeedance20MiniSchema = ai.VideoRequestSchema{
	Resolutions:       []ai.ImageRequestFieldOption{{Value: "480p", Label: "480p"}, {Value: "720p", Label: "720p"}},
	AspectRatios:      []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"},
	DefaultResolution: "480p", DefaultAspectRatio: "9:16",
	MinDuration: 4, MaxDuration: 15, DefaultDuration: 5,
	MaxReferenceImages: 9, MaxReferenceVideos: 3,
	ReferenceVideoTotalDuration: &ai.VideoReferenceDurationRange{MinExclusive: 1.8, MaxExclusive: 15.2},
	SupportsAudio:               true, DefaultGenerateAudio: true,
}

var apimartSeedance25Schema = ai.VideoRequestSchema{
	Resolutions:       []ai.ImageRequestFieldOption{{Value: "480p", Label: "480p"}, {Value: "720p", Label: "720p"}, {Value: "1080p", Label: "1080p"}},
	AspectRatios:      []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"},
	DefaultResolution: "720p", DefaultAspectRatio: "16:9",
	MinDuration: 4, MaxDuration: 30, DefaultDuration: 5,
	MaxReferenceImages: 30, MaxReferenceVideos: 10, MinReferenceVideoDuration: 2, MaxReferenceVideoDuration: 30,
	SupportsAudio: true, DefaultGenerateAudio: true, SupportsDraft: true, FinalOnlyResolution: "1080p",
}

var apimartMagi2Schema = ai.VideoRequestSchema{
	Resolutions:       []ai.ImageRequestFieldOption{{Value: "1080p", Label: "1080p"}},
	AspectRatios:      []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"},
	DefaultResolution: "1080p", DefaultAspectRatio: "9:16",
	MinDuration: 4, MaxDuration: 30, DefaultDuration: 5,
	MaxReferenceImages: 10, MaxReferenceVideos: 5, MinReferenceVideoDuration: 2, MaxReferenceVideoDuration: 30,
	SupportsAudio: true, DefaultGenerateAudio: true,
}

var apimartHappyWanSchema = ai.VideoRequestSchema{
	Resolutions:       []ai.ImageRequestFieldOption{{Value: "480p", Label: "480p"}, {Value: "720p", Label: "720p"}, {Value: "1080p", Label: "1080p"}},
	AspectRatios:      []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"},
	DefaultResolution: "720p", DefaultAspectRatio: "16:9",
	// Longer outputs need a live check against the app's video storage limit.
	MinDuration: 2, MaxDuration: 30, DefaultDuration: 5,
	MaxReferenceImages: 40, MaxReferenceVideos: 10, MaxReferenceMedia: 40,
	MinReferenceVideoDuration: 2, MaxReferenceVideoDuration: 45,
	BillReferenceVideoDuration: true, SupportsAudio: true, DefaultGenerateAudio: true,
}

type apimartVideoDefinition struct {
	id, name, model string
	schema          *ai.VideoRequestSchema
	maxPromptRunes  int
	mapFields       func(*apimartVideoPayload)
}

type apimartVideoPayload struct {
	Model          string   `json:"model"`
	Prompt         string   `json:"prompt"`
	Duration       int      `json:"duration"`
	Size           string   `json:"size,omitempty"`
	AspectRatio    string   `json:"aspect_ratio,omitempty"`
	Resolution     string   `json:"resolution"`
	GenerateAudio  *bool    `json:"generate_audio,omitempty"`
	Audio          *bool    `json:"audio,omitempty"`
	ImageURLs      []string `json:"image_urls,omitempty"`
	VideoURLs      []string `json:"video_urls,omitempty"`
	GenerationType string   `json:"generation_type,omitempty"`
	ReferenceType  string   `json:"omni_reference_task_type,omitempty"`
	OutputFormat   string   `json:"output_format,omitempty"`
	Draft          bool     `json:"draft,omitempty"`
}

func (p *apimartVideoPayload) useReferences() {
	if len(p.ImageURLs)+len(p.VideoURLs) > 0 {
		p.ReferenceType = "reference"
	}
}

var apimartMini = apimartVideoDefinition{
	id: "apimart-video-seedance-2-0-mini", name: "Seedance 2.0 Mini（APIMart）", model: apimartSeedance20MiniModel,
	schema: &apimartSeedance20MiniSchema,
}

var apimartSeedance25 = apimartVideoDefinition{
	id: "apimart-video-seedance-2-5", name: "Seedance 2.5（APIMart）", model: apimartSeedance25Model,
	schema: &apimartSeedance25Schema,
	mapFields: func(p *apimartVideoPayload) {
		p.OutputFormat = "mp4"
		p.useReferences()
	},
}

var apimartMagi2 = apimartVideoDefinition{
	id: "apimart-video-magi-2", name: "MAGI-2（APIMart）", model: apimartMagi2Model,
	schema: &apimartMagi2Schema, maxPromptRunes: 15000,
	mapFields: func(p *apimartVideoPayload) {
		p.AspectRatio, p.Size = p.Size, ""
		p.useReferences()
	},
}

var apimartHappyWan = apimartVideoDefinition{
	id: "apimart-video-happywan", name: "HappyWan（APIMart）", model: apimartHappyWanModel,
	schema: &apimartHappyWanSchema,
	mapFields: func(p *apimartVideoPayload) {
		p.AspectRatio, p.Size = p.Size, ""
		p.Resolution = strings.ToUpper(p.Resolution)
		p.Audio, p.GenerateAudio = p.GenerateAudio, nil
		p.useReferences()
		// Without this field image-only references are interpreted as frames.
		if len(p.ImageURLs) > 0 {
			p.GenerationType = "reference"
		}
	},
}

func (p apimartVideoDefinition) requestBody(request ai.VideoRequest) ([]byte, error) {
	schema := p.schema
	if request.Mode != "" && !schema.SupportsDraft {
		return nil, &ai.VideoSubmissionError{Message: "当前模型只支持普通视频生成"}
	}
	switch request.Mode {
	case "final":
		if request.Resolution != "1080p" || !videoRequestID.MatchString(request.DraftTaskID) {
			return nil, &ai.VideoSubmissionError{Message: "正式片需要有效的 APIMart 样片任务和 1080p 分辨率"}
		}
		// APIMart inherits generation parameters from the draft. Including any
		// of those fields in the final request causes a synchronous rejection.
		return json.Marshal(map[string]string{
			"model": p.model, "draft_task_id": request.DraftTaskID, "resolution": "1080p", "output_format": "mp4",
		})
	case "draft":
		if request.Resolution != "480p" {
			return nil, &ai.VideoSubmissionError{Message: "样片必须使用 480p"}
		}
	case "":
		if schema.IsFinalOnlyResolution(request.Resolution) {
			return nil, &ai.VideoSubmissionError{Message: "1080p 仅用于从样片生成正式片"}
		}
	default:
		return nil, &ai.VideoSubmissionError{Message: "视频生成模式无效"}
	}
	if request.DraftTaskID != "" {
		return nil, &ai.VideoSubmissionError{Message: "只有正式片可以引用样片任务"}
	}
	duration, err := strconv.Atoi(request.Seconds)
	if err != nil || duration < schema.MinDuration || duration > schema.MaxDuration {
		return nil, &ai.VideoSubmissionError{Message: fmt.Sprintf("视频时长必须为 %d 至 %d 秒整数", schema.MinDuration, schema.MaxDuration)}
	}
	if !schema.AllowsAspectRatio(request.Size) || !schema.AllowsResolution(request.Resolution) || strings.TrimSpace(request.Prompt) == "" {
		return nil, &ai.VideoSubmissionError{Message: "请填写视频提示词并选择当前模型支持的比例和分辨率"}
	}
	if p.maxPromptRunes > 0 && utf8.RuneCountInString(request.Prompt) > p.maxPromptRunes {
		return nil, &ai.VideoSubmissionError{Message: fmt.Sprintf("%s 提示词最多 %d 个字符", strings.ToUpper(p.model), p.maxPromptRunes)}
	}
	if len(request.ImageURLs) > schema.MaxReferenceImages || len(request.VideoURLs) > schema.MaxReferenceVideos || len(request.References) > 0 {
		return nil, &ai.VideoSubmissionError{Message: fmt.Sprintf("最多支持 %d 张参考图和 %d 段参考视频，素材须通过远端地址传入", schema.MaxReferenceImages, schema.MaxReferenceVideos)}
	}
	if schema.MaxReferenceMedia > 0 && len(request.ImageURLs)+len(request.VideoURLs) > schema.MaxReferenceMedia {
		return nil, &ai.VideoSubmissionError{Message: fmt.Sprintf("参考图片和视频合计最多 %d 个", schema.MaxReferenceMedia)}
	}
	for _, group := range [][]string{request.ImageURLs, request.VideoURLs} {
		for _, address := range group {
			u, err := url.Parse(address)
			if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
				return nil, &ai.VideoSubmissionError{Message: "参考素材地址无效"}
			}
		}
	}
	payload := apimartVideoPayload{
		Model: p.model, Prompt: request.Prompt, Duration: duration, Size: request.Size,
		Resolution: request.Resolution, GenerateAudio: &request.GenerateAudio, ImageURLs: request.ImageURLs,
		VideoURLs: request.VideoURLs, Draft: request.Mode == "draft",
	}
	if p.mapFields != nil {
		p.mapFields(&payload)
	}
	return json.Marshal(payload)
}
