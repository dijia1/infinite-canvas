package ai

import (
	"encoding/json"
	"testing"
)

func TestRegistryListsProviderTypesAndRejectsDuplicates(t *testing.T) {
	registry := NewRegistry()
	image := ProviderType{ID: "image-test", Name: "测试生图", Capabilities: []Capability{CapabilityImageGenerate, CapabilityImageEdit}}
	if err := registry.Register(image); err != nil {
		t.Fatalf("Register() error = %v", err)
	}
	if err := registry.Register(image); err == nil {
		t.Fatal("Register() duplicate error = nil")
	}

	types := registry.Types()
	if len(types) != 1 || types[0].ID != "image-test" || !types[0].Supports(CapabilityImageEdit) {
		t.Fatalf("Types() = %#v", types)
	}
}

func TestRejectInvalidBuiltinContracts(t *testing.T) {
	newProvider := func(json.RawMessage) (Provider, error) { return nil, nil }
	for _, item := range []ProviderType{
		{Capabilities: []Capability{CapabilityImageGenerate}},
		{Capabilities: []Capability{CapabilityImageEdit}, New: newProvider},
		{Capabilities: []Capability{CapabilityImageGenerate}, New: newProvider, ImageRequestSchema: &ImageRequestSchema{}},
		{Capabilities: []Capability{CapabilityVideoGenerate}, New: newProvider},
		{Capabilities: []Capability{CapabilityVideoGenerate, CapabilityVideoGenerate}, New: newProvider, VideoRequestSchema: &VideoRequestSchema{}},
		{Capabilities: []Capability{"unknown"}, New: newProvider},
		{Capabilities: []Capability{CapabilityVideoGenerate}, New: newProvider, VideoRequestSchema: &VideoRequestSchema{}, ConfigFields: []ConfigField{{Key: "apiKey", Type: "password"}, {Key: "apiKey", Type: "text"}}},
	} {
		if err := validateProviderType(item); err == nil {
			t.Fatalf("invalid capabilities accepted: %v", item.Capabilities)
		}
	}
}
