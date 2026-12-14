package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/basketikun/infinite-canvas/ai"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
	"github.com/shopspring/decimal"
)

type AIStatus struct {
	ImageAvailable      bool                   `json:"imageAvailable"`
	ImageEditable       bool                   `json:"imageEditable"`
	VideoAvailable      bool                   `json:"videoAvailable"`
	ImageProviderType   string                 `json:"imageProviderType,omitempty"`
	ImageRequestSchema  *ai.ImageRequestSchema `json:"imageRequestSchema,omitempty"`
	ImageModels         []AIModelChoice        `json:"imageModels"`
	VideoModels         []AIModelChoice        `json:"videoModels"`
	DefaultImageModelID string                 `json:"defaultImageModelId,omitempty"`
	DefaultVideoModelID string                 `json:"defaultVideoModelId,omitempty"`
}

// AIModelChoice is safe to return to ordinary users. It deliberately omits
// the provider configuration, including API keys and other private values.
type AIModelChoice struct {
	VideoRequestSchema *ai.VideoRequestSchema `json:"videoRequestSchema,omitempty"`
	ID                 string                 `json:"id"`
	Name               string                 `json:"name"`
	Type               string                 `json:"type"`
	Capabilities       []ai.Capability        `json:"capabilities"`
	ImageRequestSchema *ai.ImageRequestSchema `json:"imageRequestSchema,omitempty"`
}

func PublicSettings() (AIStatus, error) {
	settings, err := AdminSettings()
	if err != nil {
		return AIStatus{}, err
	}
	imageProviderType, imageRequestSchema := activeImageProviderSchema(settings.AI)
	imageModels := publicAIModelChoices(settings.AI, ai.CapabilityImageGenerate)
	videoModels := publicAIModelChoices(settings.AI, ai.CapabilityVideoGenerate)
	return AIStatus{
		ImageAvailable:      len(imageModels) > 0,
		ImageEditable:       providerAvailable(settings.AI, settings.AI.ImageProviderID, ai.CapabilityImageEdit),
		VideoAvailable:      len(videoModels) > 0,
		ImageProviderType:   imageProviderType,
		ImageRequestSchema:  imageRequestSchema,
		ImageModels:         imageModels,
		VideoModels:         videoModels,
		DefaultImageModelID: settings.AI.ImageProviderID,
		DefaultVideoModelID: settings.AI.VideoProviderID,
	}, nil
}

func publicAIModelChoices(settings model.AISettings, capability ai.Capability) []AIModelChoice {
	choices := make([]AIModelChoice, 0)
	for _, provider := range settings.Providers {
		if !provider.Enabled {
			continue
		}
		typeInfo, ok := ai.Type(provider.Type)
		if !ok || !typeInfo.Supports(capability) {
			continue
		}
		if (capability == ai.CapabilityImageGenerate || capability == ai.CapabilityImageEdit) && (len(provider.ImagePrices) == 0 || (requiresImageAspectRatios(typeInfo) && len(provider.AspectRatios) == 0)) {
			continue
		}
		if capability == ai.CapabilityVideoGenerate && (len(provider.VideoPrices) == 0 || len(provider.AspectRatios) == 0) {
			continue
		}
		choice := AIModelChoice{ID: provider.ID, Name: provider.Name, Type: typeInfo.ID, Capabilities: typeInfo.Capabilities}
		if capability == ai.CapabilityImageGenerate && typeInfo.ImageRequestSchema != nil {
			schema := configuredImageRequestSchema(provider, *typeInfo.ImageRequestSchema)
			choice.ImageRequestSchema = &schema
		}
		if capability == ai.CapabilityVideoGenerate {
			choice.VideoRequestSchema = configuredVideoRequestSchema(provider, typeInfo)
		}
		choices = append(choices, choice)
	}
	return choices
}

func activeImageProviderSchema(settings model.AISettings) (string, *ai.ImageRequestSchema) {
	provider, ok := findProvider(settings, settings.ImageProviderID)
	if !ok || !providerAvailable(settings, provider.ID, ai.CapabilityImageGenerate) {
		return "", nil
	}
	typeInfo, ok := ai.Type(provider.Type)
	if !ok || !typeInfo.Supports(ai.CapabilityImageGenerate) || typeInfo.ImageRequestSchema == nil {
		return "", nil
	}
	schema := configuredImageRequestSchema(provider, *typeInfo.ImageRequestSchema)
	return typeInfo.ID, &schema
}

func AdminSettings() (model.Settings, error) {
	settings, err := repository.GetSettings()
	return normalizeSettings(settings), err
}

func SaveSettings(settings model.Settings) (model.Settings, error) {
	settings = normalizeSettings(settings)
	if err := validateSettings(settings.AI); err != nil {
		return model.Settings{}, err
	}
	result, err := repository.SaveSettings(settings, now())
	return normalizeSettings(result), err
}

func AIProviderTypes() []ai.ProviderType { return ai.Types() }

func normalizeSettings(settings model.Settings) model.Settings {
	if settings.AI.Providers == nil {
		settings.AI.Providers = []model.AIProvider{}
	}
	for i := range settings.AI.Providers {
		provider := &settings.AI.Providers[i]
		provider.ID = strings.TrimSpace(provider.ID)
		provider.Name = strings.TrimSpace(provider.Name)
		provider.Type = strings.TrimSpace(provider.Type)
		provider.DefaultImageResolution = strings.TrimSpace(provider.DefaultImageResolution)
		provider.DefaultImageAspectRatio = strings.TrimSpace(provider.DefaultImageAspectRatio)
		provider.DefaultImageOutputFormat = strings.ToLower(strings.TrimSpace(provider.DefaultImageOutputFormat))
		provider.DefaultVideoResolution = strings.TrimSpace(provider.DefaultVideoResolution)
		provider.DefaultVideoAspectRatio = strings.TrimSpace(provider.DefaultVideoAspectRatio)
		if len(provider.Config) == 0 {
			provider.Config = json.RawMessage("{}")
		}
		normalizeProviderImagePrices(provider)
		for j := range provider.VideoPrices {
			provider.VideoPrices[j].Resolution = strings.TrimSpace(provider.VideoPrices[j].Resolution)
		}
		for j := range provider.AspectRatios {
			provider.AspectRatios[j] = strings.TrimSpace(provider.AspectRatios[j])
		}
	}
	return settings
}

func validateSettings(settings model.AISettings) error {
	seen := map[string]bool{}
	for _, provider := range settings.Providers {
		if provider.ID == "" || provider.Name == "" || provider.Type == "" {
			return errors.New("供应商实例配置不完整")
		}
		if seen[provider.ID] {
			return errors.New("供应商实例 ID 重复")
		}
		seen[provider.ID] = true
		typeInfo, ok := ai.Type(provider.Type)
		if !ok {
			return errors.New("供应商类型未注册")
		}
		if !json.Valid(provider.Config) {
			return errors.New("供应商参数不是有效 JSON")
		}
		if err := validateProviderImagePrices(provider); err != nil {
			return err
		}
		if err := validateConfiguredImageOptions(provider, typeInfo); err != nil {
			return err
		}
		if err := validateProviderVideoSettings(provider, typeInfo); err != nil {
			return err
		}
		if typeInfo.New != nil && (provider.Enabled || !missingProviderCredential(typeInfo, provider.Config)) {
			if _, err := typeInfo.New(provider.Config); err != nil {
				return err
			}
		}
	}
	if settings.ImageProviderID != "" && !providerHasCapability(settings, settings.ImageProviderID, ai.CapabilityImageGenerate) {
		return errors.New("生图供应商不可用或不支持生图")
	}
	if settings.VideoProviderID != "" && !providerHasCapability(settings, settings.VideoProviderID, ai.CapabilityVideoGenerate) {
		return errors.New("生视频供应商不可用或不支持生视频")
	}
	return nil
}

var maximumGenerationAmount = decimal.RequireFromString("99999999.9999")

func validateImageCallAmount(amount decimal.Decimal) error {
	if amount.IsNegative() || amount.GreaterThan(maximumGenerationAmount) || amount.Exponent() < -4 {
		return errors.New("图片调用单价必须是 0 至 99999999.9999 之间、最多四位小数的金额")
	}
	return nil
}

func normalizeProviderImagePrices(provider *model.AIProvider) {
	for index := range provider.ImagePrices {
		provider.ImagePrices[index].Resolution = strings.TrimSpace(provider.ImagePrices[index].Resolution)
	}
}

func validateProviderImagePrices(provider model.AIProvider) error {
	seen := make(map[string]struct{}, len(provider.ImagePrices))
	for _, price := range provider.ImagePrices {
		resolution := strings.TrimSpace(price.Resolution)
		if err := validateImageResolutionParameter(resolution); err != nil {
			return err
		}
		key := strings.ToLower(resolution)
		if _, exists := seen[key]; exists {
			return errors.New("图片分辨率价格重复")
		}
		seen[key] = struct{}{}
		if err := validateImageCallAmount(price.Amount); err != nil {
			return err
		}
	}
	return nil
}

func validateImageResolutionParameter(resolution string) error {
	if resolution == "" || utf8.RuneCountInString(resolution) > 64 {
		return errors.New("图片分辨率参数必须为 1 至 64 个字符")
	}
	for _, value := range resolution {
		if unicode.IsControl(value) {
			return errors.New("图片分辨率参数不能包含控制字符")
		}
	}
	return nil
}

// Fixed option lists are model constraints; legacy lists remain administrator-defined.
func validateConfiguredImageOptions(provider model.AIProvider, info ai.ProviderType) error {
	if (provider.DefaultImageResolution != "" || provider.DefaultImageAspectRatio != "" || provider.DefaultImageOutputFormat != "") && info.ImageRequestSchema == nil {
		return errors.New("当前供应商不支持图片默认设置")
	}
	if provider.DefaultImageResolution != "" && !slices.ContainsFunc(provider.ImagePrices, func(price model.ImageResolutionPrice) bool {
		return price.Resolution == provider.DefaultImageResolution
	}) {
		return errors.New("默认图片分辨率必须从已配置价格的分辨率中选择")
	}
	if provider.DefaultImageAspectRatio != "" && !slices.Contains(provider.AspectRatios, provider.DefaultImageAspectRatio) {
		return errors.New("默认图片比例必须从已配置的比例中选择")
	}
	if info.ImageRequestSchema == nil {
		return nil
	}
	if provider.DefaultImageOutputFormat != "" && !slices.ContainsFunc(info.ImageRequestSchema.Fields, func(field ai.ImageRequestField) bool {
		return field.Key == "outputFormat" && field.Type == ai.ImageRequestFieldSelect && slices.ContainsFunc(field.Options, func(option ai.ImageRequestFieldOption) bool {
			return option.Value == provider.DefaultImageOutputFormat
		})
	}) {
		return errors.New("默认图片格式必须从模型支持的输出格式中选择")
	}
	for _, field := range info.ImageRequestSchema.Fields {
		if !field.FixedOptions {
			continue
		}
		values := []string{}
		if field.Key == "size" {
			values = provider.AspectRatios
		}
		if field.Key == "resolution" {
			for _, price := range provider.ImagePrices {
				values = append(values, price.Resolution)
			}
		}
		for _, value := range values {
			found := false
			for _, option := range field.Options {
				if value == option.Value {
					found = true
					break
				}
			}
			if !found {
				return fmt.Errorf("%s 不支持%s：%s", info.Name, field.Label, value)
			}
		}
	}
	return nil
}

func configuredImageRequestSchema(provider model.AIProvider, schema ai.ImageRequestSchema) ai.ImageRequestSchema {
	schema.Fields = append([]ai.ImageRequestField(nil), schema.Fields...)
	for index := range schema.Fields {
		field := &schema.Fields[index]
		if field.Key == "outputFormat" && provider.DefaultImageOutputFormat != "" {
			field.Default, _ = json.Marshal(provider.DefaultImageOutputFormat)
		}
		if field.Key != "size" && field.Key != "resolution" {
			continue
		}
		declared := *field
		options := []ai.ImageRequestFieldOption{}
		if field.Key == "size" {
			for _, ratio := range provider.AspectRatios {
				options = append(options, ai.ImageRequestFieldOption{Value: ratio, Label: ratio})
			}
		} else {
			for _, price := range provider.ImagePrices {
				resolution := strings.TrimSpace(price.Resolution)
				options = append(options, ai.ImageRequestFieldOption{Value: resolution, Label: resolution, Price: price.Amount.String()})
			}
		}
		field.Type = ai.ImageRequestFieldSelect
		field.Required = true
		field.Options = nil
		field.Default = nil
		preferred := provider.DefaultImageResolution
		if field.Key == "size" {
			preferred = provider.DefaultImageAspectRatio
		}
		if preferred == "" && declared.FixedOptions {
			_ = json.Unmarshal(declared.Default, &preferred)
		}
		for _, option := range options {
			if declared.FixedOptions {
				allowed := false
				for _, original := range declared.Options {
					if option.Value == original.Value {
						allowed = true
						break
					}
				}
				if !allowed {
					continue
				}
			}
			field.Options = append(field.Options, option)
			if option.Value == preferred {
				field.Default, _ = json.Marshal(preferred)
			}
		}
		if len(field.Default) == 0 && len(field.Options) > 0 {
			field.Default, _ = json.Marshal(field.Options[0].Value)
		}
	}
	return schema
}

func providerAvailable(settings model.AISettings, id string, capability ai.Capability) bool {
	provider, ok := findProvider(settings, id)
	if !ok || !provider.Enabled {
		return false
	}
	typeInfo, ok := ai.Type(provider.Type)
	if !ok || !typeInfo.Supports(capability) {
		return false
	}
	if capability == ai.CapabilityVideoGenerate {
		return len(provider.VideoPrices) > 0 && len(provider.AspectRatios) > 0
	}
	return (capability != ai.CapabilityImageGenerate && capability != ai.CapabilityImageEdit) || (len(provider.ImagePrices) > 0 && (!requiresImageAspectRatios(typeInfo) || len(provider.AspectRatios) > 0))
}

func findProvider(settings model.AISettings, id string) (model.AIProvider, bool) {
	for _, provider := range settings.Providers {
		if provider.ID == id {
			return provider, true
		}
	}
	return model.AIProvider{}, false
}

type safeMessageError struct{ message string }

func (err safeMessageError) Error() string       { return err.message }
func (err safeMessageError) SafeMessage() string { return err.message }

func configuredVideoRequestSchema(provider model.AIProvider, info ai.ProviderType) *ai.VideoRequestSchema {
	schema := ai.VideoRequestSchema{MinDuration: 4, MaxDuration: 15, DefaultDuration: 5, MaxReferenceImages: 9, MaxReferenceVideos: 3, MaxReferenceVideoDuration: 15, SupportsAudio: true}
	if info.VideoRequestSchema != nil {
		schema = *info.VideoRequestSchema
	}
	definition := schema
	schema.AspectRatios = nil
	for _, ratio := range provider.AspectRatios {
		if definition.AllowsAspectRatio(ratio) {
			schema.AspectRatios = append(schema.AspectRatios, ratio)
		}
	}
	schema.Resolutions = make([]ai.ImageRequestFieldOption, 0, len(provider.VideoPrices))
	for _, price := range provider.VideoPrices {
		if definition.AllowsResolution(price.Resolution) {
			schema.Resolutions = append(schema.Resolutions, ai.ImageRequestFieldOption{Value: price.Resolution, Label: price.Resolution, Price: price.Amount.String()})
		}
	}
	if provider.DefaultVideoResolution != "" && len(schema.Resolutions) > 0 && schema.AllowsResolution(provider.DefaultVideoResolution) {
		schema.DefaultResolution = provider.DefaultVideoResolution
	}
	if provider.DefaultVideoAspectRatio != "" && len(schema.AspectRatios) > 0 && schema.AllowsAspectRatio(provider.DefaultVideoAspectRatio) {
		schema.DefaultAspectRatio = provider.DefaultVideoAspectRatio
	}
	if schema.DefaultResolution == "" || len(schema.Resolutions) == 0 || !schema.AllowsResolution(schema.DefaultResolution) || schema.IsFinalOnlyResolution(schema.DefaultResolution) {
		schema.DefaultResolution = ""
		for _, resolution := range schema.Resolutions {
			if !schema.IsFinalOnlyResolution(resolution.Value) {
				schema.DefaultResolution = resolution.Value
				break
			}
		}
	}
	if schema.DefaultAspectRatio == "" || len(schema.AspectRatios) == 0 || !schema.AllowsAspectRatio(schema.DefaultAspectRatio) {
		schema.DefaultAspectRatio = ""
		if len(schema.AspectRatios) > 0 {
			schema.DefaultAspectRatio = schema.AspectRatios[0]
		}
	}
	return &schema
}

var aspectRatioParameter = regexp.MustCompile(`^[1-9][0-9]{0,3}:[1-9][0-9]{0,3}$`)

func validateProviderVideoSettings(provider model.AIProvider, info ai.ProviderType) error {
	isVideoProvider := info.Supports(ai.CapabilityVideoGenerate)
	if !isVideoProvider && (provider.DefaultVideoResolution != "" || provider.DefaultVideoAspectRatio != "") {
		return errors.New("当前供应商不支持视频默认设置")
	}
	if len(provider.AspectRatios) > 0 && !isVideoProvider {
		supportsRatio := false
		if info.ImageRequestSchema != nil {
			for _, field := range info.ImageRequestSchema.Fields {
				if field.Key == "size" {
					supportsRatio = true
				}
			}
		}
		if !supportsRatio {
			return errors.New("当前图片供应商不支持独立比例参数，请通过分辨率配置尺寸")
		}
	}
	seenRatios := map[string]bool{}
	for _, ratio := range provider.AspectRatios {
		if isVideoProvider && info.VideoRequestSchema != nil && !info.VideoRequestSchema.AllowsAspectRatio(ratio) {
			return errors.New("请选择当前视频模型支持的比例")
		}
		if isVideoProvider {
			if err := validateImageResolutionParameter(ratio); err != nil {
				return errors.New("视频比例参数必须为 1 至 64 个非控制字符")
			}
		} else if !aspectRatioParameter.MatchString(ratio) && ratio != "auto" {
			return errors.New("比例必须为正整数比例（例如 16:9）或 auto")
		}
		if seenRatios[ratio] {
			return errors.New("比例参数重复")
		}
		seenRatios[ratio] = true
	}
	if provider.DefaultVideoAspectRatio != "" && !seenRatios[provider.DefaultVideoAspectRatio] {
		return errors.New("默认视频比例必须从已配置的比例中选择")
	}
	seen := map[string]bool{}
	defaultResolutionFound := provider.DefaultVideoResolution == ""
	for _, price := range provider.VideoPrices {
		if info.VideoRequestSchema != nil && !info.VideoRequestSchema.AllowsResolution(price.Resolution) {
			return errors.New("请选择当前视频模型支持的分辨率")
		}
		if err := validateImageResolutionParameter(price.Resolution); err != nil {
			return errors.New("视频分辨率参数必须为 1 至 64 个非控制字符")
		}
		key := strings.ToLower(price.Resolution)
		if seen[key] {
			return errors.New("视频分辨率价格重复")
		}
		seen[key] = true
		defaultResolutionFound = defaultResolutionFound || price.Resolution == provider.DefaultVideoResolution
		if err := validateImageCallAmount(price.Amount); err != nil {
			return errors.New("视频每秒价格必须为非负金额，最多四位小数且不超过 99999999.9999")
		}
	}
	if info.VideoRequestSchema != nil && info.VideoRequestSchema.IsFinalOnlyResolution(provider.DefaultVideoResolution) {
		return errors.New("正式片专用分辨率不能设为默认分辨率")
	}
	if !defaultResolutionFound {
		return errors.New("默认视频分辨率必须从已配置价格的分辨率中选择")
	}
	return nil
}

func requiresImageAspectRatios(info ai.ProviderType) bool {
	if info.ImageRequestSchema != nil {
		for _, field := range info.ImageRequestSchema.Fields {
			if field.Key == "size" {
				return true
			}
		}
	}
	return false
}

// A selected default may be incomplete while an administrator configures it.
func providerHasCapability(settings model.AISettings, id string, capability ai.Capability) bool {
	p, ok := findProvider(settings, id)
	if !ok || !p.Enabled {
		return false
	}
	info, ok := ai.Type(p.Type)
	return ok && info.Supports(capability)
}
