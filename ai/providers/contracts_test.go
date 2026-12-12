package providers

import (
	"encoding/json"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
)

// Run every actual constructor without sending any requests. This catches a
// factory returning the wrong adapter even when its declaration looks valid.
func TestBuiltinAdapterContracts(t *testing.T) {
	types := ai.Types()
	if len(types) == 0 {
		t.Fatal("no providers registered")
	}
	for _, entry := range types {
		t.Run(entry.ID, func(t *testing.T) {
			info, ok := ai.Type(entry.ID)
			if !ok || info.New == nil {
				t.Fatal("constructor missing")
			}
			config := map[string]string{}
			for _, field := range info.ConfigFields {
				value := field.Placeholder
				if field.Type == "password" || value == "" {
					value = "fixture"
				}
				config[field.Key] = value
			}
			raw, err := json.Marshal(config)
			if err != nil {
				t.Fatal(err)
			}
			adapter, err := info.New(raw)
			if err != nil {
				t.Fatal(err)
			}
			_, image := adapter.(interface {
				ai.ImageTaskProvider
				ai.ImageTaskRequestAdapter
				ai.ImageTaskRequestSummarizer
			})
			_, video := adapter.(ai.VideoGenerator)
			if image != info.Supports(ai.CapabilityImageGenerate) || video != info.Supports(ai.CapabilityVideoGenerate) {
				t.Fatalf("adapter %T does not match declared capabilities %v", adapter, info.Capabilities)
			}
		})
	}
}
