package service

import (
	"encoding/json"
	"strings"

	"github.com/basketikun/infinite-canvas/ai"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/basketikun/infinite-canvas/repository"
)

// Only the admin HTTP boundary uses these fields. Stored settings and task
// snapshots keep their existing format, including the original credentials.
type AdminSettingsDocument struct {
	Revision int             `json:"revision"`
	AI       AdminAISettings `json:"ai"`
}

type AdminAISettings struct {
	Providers       []AdminProvider `json:"providers"`
	ImageProviderID string          `json:"imageProviderId"`
	VideoProviderID string          `json:"videoProviderId"`
}

type AdminProvider struct {
	model.AIProvider
	ConfiguredSecrets []string          `json:"configuredSecrets"`
	SecretActions     map[string]string `json:"secretActions,omitempty"`
}

func ReadAdminSettings() (AdminSettingsDocument, error) {
	settings, err := AdminSettings()
	if err != nil {
		return AdminSettingsDocument{}, err
	}
	return adminSettingsDocument(settings)
}

func adminSettingsDocument(settings model.Settings) (AdminSettingsDocument, error) {
	doc := AdminSettingsDocument{Revision: settings.Revision, AI: AdminAISettings{
		ImageProviderID: settings.AI.ImageProviderID, VideoProviderID: settings.AI.VideoProviderID,
		Providers: make([]AdminProvider, 0, len(settings.AI.Providers)),
	}}
	for _, p := range settings.AI.Providers {
		var config map[string]json.RawMessage
		if err := json.Unmarshal(p.Config, &config); err != nil {
			return AdminSettingsDocument{}, err
		}
		visible := make(map[string]string)
		configured := []string{}
		// Only declared text values may leave the server, even for an
		// unregistered legacy provider or an unknown configuration key.
		info, _ := ai.Type(p.Type)
		for _, field := range info.ConfigFields {
			value, ok := config[field.Key]
			if !ok {
				continue
			}
			var text string
			if err := json.Unmarshal(value, &text); err != nil {
				return AdminSettingsDocument{}, err
			}
			switch field.Type {
			case "text":
				visible[field.Key] = text
			case "password":
				if strings.TrimSpace(text) != "" {
					configured = append(configured, field.Key)
				}
			}
		}
		encoded, err := json.Marshal(visible)
		if err != nil {
			return AdminSettingsDocument{}, err
		}
		p.Config = encoded
		doc.AI.Providers = append(doc.AI.Providers, AdminProvider{AIProvider: p, ConfiguredSecrets: configured})
	}
	return doc, nil
}

func SaveAdminSettings(doc AdminSettingsDocument) (AdminSettingsDocument, error) {
	stored, err := AdminSettings()
	if err != nil {
		return AdminSettingsDocument{}, err
	}
	// Merge only against the revision read by this editor. SaveSettings also
	// compares the revision in the UPDATE to fence concurrent writers.
	if doc.Revision != stored.Revision {
		return AdminSettingsDocument{}, &repository.SettingsRevisionConflictError{CurrentRevision: stored.Revision}
	}
	next := model.Settings{Revision: doc.Revision, AI: model.AISettings{
		ImageProviderID: doc.AI.ImageProviderID, VideoProviderID: doc.AI.VideoProviderID,
	}}
	for _, input := range doc.AI.Providers {
		p := input.AIProvider
		p.ID, p.Type = strings.TrimSpace(p.ID), strings.TrimSpace(p.Type)
		previous, found := findProvider(stored.AI, p.ID)
		var original json.RawMessage
		if found && previous.Type == p.Type {
			original = previous.Config
		}
		info, ok := ai.Type(p.Type)
		if !ok {
			return AdminSettingsDocument{}, safeMessageError{message: "供应商类型未注册"}
		}
		p.Config, err = mergeAdminConfig(info, p.Enabled, original, p.Config, input.SecretActions)
		if err != nil {
			return AdminSettingsDocument{}, err
		}
		next.AI.Providers = append(next.AI.Providers, p)
	}
	saved, err := SaveSettings(next)
	if err != nil {
		return AdminSettingsDocument{}, err
	}
	return adminSettingsDocument(saved)
}

func mergeAdminConfig(info ai.ProviderType, enabled bool, original, submitted json.RawMessage, actions map[string]string) (json.RawMessage, error) {
	var saved map[string]json.RawMessage
	if len(original) > 0 {
		if err := json.Unmarshal(original, &saved); err != nil {
			return nil, err
		}
	}
	var input map[string]string
	if len(submitted) > 0 && json.Unmarshal(submitted, &input) != nil {
		return nil, safeMessageError{message: "供应商参数格式无效"}
	}
	config := make(map[string]string)
	handled := 0
	for _, field := range info.ConfigFields {
		value := strings.TrimSpace(input[field.Key])
		if field.Type == "password" {
			action, explicit := actions[field.Key]
			if explicit {
				handled++
			} else {
				// Legacy clients send a value to replace the key. An omitted
				// or blank field must never erase an existing credential.
				action = "keep"
				if value != "" {
					action = "replace"
				}
			}
			switch action {
			case "keep":
				if value != "" {
					return nil, safeMessageError{message: "保留密钥时请勿提交新值"}
				}
				if raw, ok := saved[field.Key]; ok {
					if err := json.Unmarshal(raw, &value); err != nil {
						return nil, err
					}
				}
			case "replace":
				if value == "" {
					return nil, safeMessageError{message: "请输入新密钥"}
				}
			case "clear":
				if enabled || value != "" {
					return nil, safeMessageError{message: "请停用供应商后再清除密钥，且不要同时填写新密钥"}
				}
			default:
				return nil, safeMessageError{message: "密钥操作无效"}
			}
		}
		if field.Required && value == "" && (enabled || field.Type != "password") {
			return nil, safeMessageError{message: "请填写" + field.Label}
		}
		config[field.Key] = value
	}
	if handled != len(actions) {
		return nil, safeMessageError{message: "密钥字段无效"}
	}
	return json.Marshal(config)
}

func missingProviderCredential(info ai.ProviderType, raw json.RawMessage) bool {
	var config map[string]json.RawMessage
	if json.Unmarshal(raw, &config) != nil {
		return false
	}
	for _, field := range info.ConfigFields {
		if field.Type == "password" && field.Required {
			var value string
			if len(config[field.Key]) == 0 || json.Unmarshal(config[field.Key], &value) == nil && strings.TrimSpace(value) == "" {
				return true
			}
		}
	}
	return false
}
