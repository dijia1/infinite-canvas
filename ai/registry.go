package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
)

type Capability string

const (
	CapabilityImageGenerate Capability = "image_generate"
	CapabilityImageEdit     Capability = "image_edit"
	CapabilityVideoGenerate Capability = "video_generate"
)

type Provider interface{}

type ConfigField struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Type        string `json:"type"`
	Placeholder string `json:"placeholder,omitempty"`
	Required    bool   `json:"required"`
}

type ProviderType struct {
	ID                           string                                           `json:"id"`
	Name                         string                                           `json:"name"`
	Capabilities                 []Capability                                     `json:"capabilities"`
	ConfigFields                 []ConfigField                                    `json:"configFields"`
	ImageRequestSchema           *ImageRequestSchema                              `json:"imageRequestSchema,omitempty"`
	VideoRequestSchema           *VideoRequestSchema                              `json:"videoRequestSchema,omitempty"`
	CanonicalizeImageTaskRequest func(ImageTaskRequest) (ImageTaskRequest, error) `json:"-"`
	New                          func(json.RawMessage) (Provider, error)          `json:"-"`
}

func (item ProviderType) Supports(capability Capability) bool {
	for _, value := range item.Capabilities {
		if value == capability {
			return true
		}
	}
	return false
}

type Registry struct {
	mu    sync.RWMutex
	types map[string]ProviderType
}

func NewRegistry() *Registry {
	return &Registry{types: map[string]ProviderType{}}
}

func (registry *Registry) Register(item ProviderType) error {
	item.ID = strings.TrimSpace(item.ID)
	item.Name = strings.TrimSpace(item.Name)
	if item.ID == "" || item.Name == "" || len(item.Capabilities) == 0 {
		return errors.New("供应商类型配置不完整")
	}
	registry.mu.Lock()
	defer registry.mu.Unlock()
	if _, exists := registry.types[item.ID]; exists {
		return errors.New("供应商类型已注册")
	}
	registry.types[item.ID] = item
	return nil
}

func (registry *Registry) Types() []ProviderType {
	registry.mu.RLock()
	defer registry.mu.RUnlock()
	result := make([]ProviderType, 0, len(registry.types))
	for _, item := range registry.types {
		item.New = nil
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Name < result[j].Name })
	return result
}

func (registry *Registry) Type(id string) (ProviderType, bool) {
	registry.mu.RLock()
	defer registry.mu.RUnlock()
	item, ok := registry.types[id]
	return item, ok
}

var providers = NewRegistry()

// MustRegister is the entry point for built-in providers. Test doubles can
// still register a partial implementation for a single worker stage.
func MustRegister(item ProviderType) {
	if err := validateProviderType(item); err != nil {
		panic(fmt.Errorf("register provider %q: %w", item.ID, err))
	}
	if err := Register(item); err != nil {
		panic(fmt.Errorf("register provider %q: %w", item.ID, err))
	}
}

func validateProviderType(item ProviderType) error {
	if item.New == nil {
		return errors.New("缺少供应商构造函数")
	}
	fields := make(map[string]bool)
	for _, field := range item.ConfigFields {
		if strings.TrimSpace(field.Key) == "" || fields[field.Key] || (field.Type != "text" && field.Type != "password") {
			return fmt.Errorf("无效或重复的供应商配置字段 %q", field.Key)
		}
		fields[field.Key] = true
	}
	seen := make(map[Capability]bool)
	for _, capability := range item.Capabilities {
		switch capability {
		case CapabilityImageGenerate, CapabilityImageEdit, CapabilityVideoGenerate:
		default:
			return fmt.Errorf("未知能力 %q", capability)
		}
		if seen[capability] {
			return fmt.Errorf("重复声明能力 %q", capability)
		}
		seen[capability] = true
	}
	if seen[CapabilityImageEdit] && !seen[CapabilityImageGenerate] {
		return errors.New("改图能力需要声明生图能力")
	}
	if seen[CapabilityImageGenerate] != (item.ImageRequestSchema != nil) || seen[CapabilityImageGenerate] != (item.CanonicalizeImageTaskRequest != nil) {
		return errors.New("图片能力、参数定义和请求规范化函数必须同时声明")
	}
	if seen[CapabilityImageEdit] && item.ImageRequestSchema.MaxReferenceImages < 1 {
		return errors.New("改图能力缺少参考图数量定义")
	}
	if seen[CapabilityVideoGenerate] != (item.VideoRequestSchema != nil) {
		return errors.New("视频能力和参数定义必须同时声明")
	}
	return nil
}

func Register(item ProviderType) error    { return providers.Register(item) }
func Types() []ProviderType               { return providers.Types() }
func Type(id string) (ProviderType, bool) { return providers.Type(id) }

type ImageRequest struct {
	Prompt       string
	Count        int
	Quality      string
	Size         string
	Resolution   string
	OutputFormat string
	Background   string
	Options      ImageRequestOptions
}

type ImageReference struct {
	Name        string
	ContentType string
	Data        []byte
	URL         string
}

type ImageResult struct {
	Data        []byte
	ContentType string
	URL         string
}

type ImageTaskRequest struct {
	// RequestSchema is supplied only by server-side provider settings during normalization.
	RequestSchema *ImageRequestSchema

	Request    ImageRequest
	References []ImageReference
	Mask       *ImageReference
}

// ImageTaskRequestAdapter validates and normalizes the provider-specific
// options before a task is persisted. The worker reuses that saved snapshot.
type ImageTaskRequestAdapter interface {
	NormalizeImageTaskRequest(ImageTaskRequest) (ImageTaskRequest, error)
}

type ImageTask struct {
	ID         string
	Status     string
	Progress   int
	ResultURLs []string
	Error      string
}

const (
	ImageTaskStatusPending   = "pending"
	ImageTaskStatusRunning   = "running"
	ImageTaskStatusCompleted = "completed"
	ImageTaskStatusFailed    = "failed"
	ImageTaskStatusUncertain = "uncertain"
)

// ImageSubmissionError distinguishes a definite non-acceptance from an unknown
// submission outcome. The zero value remains uncertain and must not be retried.
type ImageSubmissionError struct {
	Message     string
	NotAccepted bool
}

func (e *ImageSubmissionError) Error() string       { return e.Message }
func (e *ImageSubmissionError) SafeMessage() string { return e.Message }

type ImageTaskProvider interface {
	CreateImageTask(context.Context, ImageTaskRequest) (ImageTask, error)
	GetImageTask(context.Context, string) (ImageTask, error)
}

// ImageTaskRequestSummary is a redacted, provider-specific audit snapshot.
// It must never contain credentials, signed URLs, or image bytes.
type ImageTaskRequestSummary struct {
	Method          string                         `json:"method"`
	Endpoint        string                         `json:"endpoint"`
	ContentType     string                         `json:"contentType"`
	JSONBody        json.RawMessage                `json:"jsonBody,omitempty"`
	MultipartFields []ImageTaskRequestSummaryField `json:"multipartFields,omitempty"`
}

type ImageTaskRequestSummaryField struct {
	Name        string `json:"name"`
	Value       string `json:"value,omitempty"`
	Filename    string `json:"filename,omitempty"`
	ContentType string `json:"contentType,omitempty"`
	Bytes       int    `json:"bytes,omitempty"`
}

// ImageTaskRequestSummarizer is required for async image providers so every
// outbound image request has an auditable, redacted request snapshot.
type ImageTaskRequestSummarizer interface {
	SummarizeImageTaskRequest(ImageTaskRequest) (ImageTaskRequestSummary, error)
}

type VideoRequest struct {
	Mode          string
	DraftTaskID   string
	Prompt        string
	Seconds       string
	Size          string
	Resolution    string
	References    []ImageReference
	ImageURLs     []string
	VideoURLs     []string
	GenerateAudio bool
}

type VideoSubmissionError struct {
	Message             string
	Uncertain           bool
	RetryableBeforeSend bool
	Stage               string
	Response            VideoSubmissionResponse
}

func (e *VideoSubmissionError) Error() string       { return e.Message }
func (e *VideoSubmissionError) SafeMessage() string { return e.Message }

type VideoSubmissionResponse struct {
	HTTPStatus int
	RequestID  string
}

type VideoRequestSchema struct {
	SupportsDraft               bool                         `json:"supportsDraft,omitempty"`
	FinalOnlyResolution         string                       `json:"finalOnlyResolution,omitempty"`
	Resolutions                 []ImageRequestFieldOption    `json:"resolutions"`
	AspectRatios                []string                     `json:"aspectRatios"`
	DefaultResolution           string                       `json:"defaultResolution,omitempty"`
	DefaultAspectRatio          string                       `json:"defaultAspectRatio,omitempty"`
	MinDuration                 int                          `json:"minDuration"`
	MaxDuration                 int                          `json:"maxDuration"`
	DefaultDuration             int                          `json:"defaultDuration"`
	MaxReferenceImages          int                          `json:"maxReferenceImages"`
	MaxReferenceVideos          int                          `json:"maxReferenceVideos"`
	MaxReferenceMedia           int                          `json:"maxReferenceMedia,omitempty"`
	MinReferenceVideoDuration   int                          `json:"minReferenceVideoDuration,omitempty"`
	MaxReferenceVideoDuration   int                          `json:"maxReferenceVideoDuration"`
	ReferenceVideoTotalDuration *VideoReferenceDurationRange `json:"referenceVideoTotalDuration,omitempty"`
	BillReferenceVideoDuration  bool                         `json:"billReferenceVideoDuration,omitempty"`
	SupportsAudio               bool                         `json:"supportsAudio"`
	DefaultGenerateAudio        bool                         `json:"defaultGenerateAudio,omitempty"`
}

type VideoReferenceDurationRange struct {
	MinExclusive float64 `json:"minExclusive"`
	MaxExclusive float64 `json:"maxExclusive"`
}

// A nonempty definition limits the options administrators can enable. Older
// models without declared options retain their configurable upstream values.
func (s VideoRequestSchema) AllowsResolution(value string) bool {
	if len(s.Resolutions) == 0 {
		return true
	}
	for _, option := range s.Resolutions {
		if option.Value == value {
			return true
		}
	}
	return false
}

func (s VideoRequestSchema) IsFinalOnlyResolution(value string) bool {
	return s.FinalOnlyResolution != "" && s.FinalOnlyResolution == value
}

func (s VideoRequestSchema) AllowsAspectRatio(value string) bool {
	if len(s.AspectRatios) == 0 {
		return true
	}
	for _, option := range s.AspectRatios {
		if option == value {
			return true
		}
	}
	return false
}

type VideoTask struct {
	Progress   int      `json:"progress"`
	ResultURLs []string `json:"resultUrls,omitempty"`
	Cost       string   `json:"cost,omitempty"`
	Currency   string   `json:"currency,omitempty"`
	ID         string   `json:"id"`
	Status     string   `json:"status,omitempty"`
	Error      string   `json:"error,omitempty"`

	SubmissionResponse VideoSubmissionResponse `json:"-"`
}

type VideoGenerator interface {
	CreateVideo(context.Context, VideoRequest) (VideoTask, error)
	GetVideo(context.Context, string) (VideoTask, error)
}
