package service

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/basketikun/infinite-canvas/ai"
	"github.com/basketikun/infinite-canvas/model"
	"github.com/shopspring/decimal"
)

func TestGenerationCostMatchesEditorAndHistoricalTotals(t *testing.T) {
	data, err := os.ReadFile("../web/src/test-utils/generation-cost-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Model, Resolution    string
		Price, Amount, Total decimal.Decimal
		Count, Seconds       int
		References           []float64
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		t.Run(c.Model, func(t *testing.T) {
			info, ok := ai.Type(c.Model)
			if !ok {
				t.Fatal("missing model")
			}
			price := []model.ImageResolutionPrice{{Resolution: c.Resolution, Amount: c.Price}}
			provider := model.AIProvider{Type: c.Model, AspectRatios: []string{"16:9"}}
			var amount, total decimal.Decimal
			if info.Supports(ai.CapabilityVideoGenerate) {
				provider.VideoPrices = price
				schema := configuredVideoRequestSchema(provider, info)
				refs, err := videoReferenceSeconds(schema, c.References)
				if err != nil {
					t.Fatal(err)
				}
				amount, err = videoTaskAmount(provider, CreateVideoTaskRequest{Resolution: c.Resolution, Size: "16:9", Seconds: c.Seconds}, schema, refs)
				if err != nil {
					t.Fatal(err)
				}
				tasks := make([]model.VideoGenerationTask, c.Count)
				for i := range tasks {
					tasks[i] = model.VideoGenerationTask{Status: model.VideoTaskSucceeded, Amount: amount, ResultMediaIDsJSON: `["video"]`}
				}
				total = aggregateVideoTaskStatistics(tasks, nil).Amount
			} else {
				provider.ImagePrices = price
				amount, err = imageTaskAmount(provider, c.Resolution)
				if err != nil {
					t.Fatal(err)
				}
				tasks := make([]model.ImageGenerationTask, c.Count)
				for i := range tasks {
					tasks[i] = model.ImageGenerationTask{AmountRecorded: true, Amount: amount, ResultMediaIDsJSON: `["image"]`}
				}
				total = aggregateImageTaskStatistics(tasks, nil).Amount
			}
			if !amount.Equal(c.Amount) || !total.Equal(c.Total) {
				t.Fatalf("per task=%s total=%s, want %s and %s", amount, total, c.Amount, c.Total)
			}
		})
	}
}

func TestImageFormatDefaultWithoutAspectRatio(t *testing.T) {
	provider := model.AIProvider{ID: "first", Name: "Seedream", Type: "doubao-seedream-5-pro", Enabled: true,
		Config: json.RawMessage(`{"apiKey":"test","model":"test"}`), ImagePrices: []model.ImageResolutionPrice{{Resolution: "2K"}},
		DefaultImageOutputFormat: " PNG "}
	other := provider
	other.ID, other.DefaultImageOutputFormat = "second", ""
	settings := normalizeSettings(model.Settings{AI: model.AISettings{Providers: []model.AIProvider{provider, other}}}).AI
	if err := validateSettings(settings); err != nil {
		t.Fatal(err)
	}
	choices := publicAIModelChoices(settings, ai.CapabilityImageGenerate)
	for i, want := range []string{"png", "jpeg"} {
		options, err := ai.NormalizeImageRequestOptions(*choices[i].ImageRequestSchema, ai.ImageRequestOptions{"resolution": json.RawMessage(`"2K"`)})
		if err != nil || string(options["outputFormat"]) != `"`+want+`"` {
			t.Fatalf("public defaults for %s: %v, err=%v", choices[i].ID, options, err)
		}
		node := model.WorkflowNode{Config: &model.WorkflowNodeConfig{ProviderID: choices[i].ID, Resolution: "2K"}}
		request, err := workflowImageRequest(node, workflowResolvedInputs{Prompt: "test"}, "request")
		if err != nil {
			t.Fatal(err)
		}
		normalized, err := normalizeImageTaskRequestForProvider(settings.Providers[i], request)
		if err != nil || normalized.Request.OutputFormat != want {
			t.Fatalf("task format=%q, want %q, err=%v", normalized.Request.OutputFormat, want, err)
		}
	}
	request := CreateImageTaskRequest{Request: ai.ImageRequest{Prompt: "test", Resolution: "2K", OutputFormat: "jpeg"}}
	normalized, err := normalizeImageTaskRequestForProvider(settings.Providers[0], request)
	if err != nil || normalized.Request.OutputFormat != "jpeg" {
		t.Fatalf("explicit format=%q, err=%v", normalized.Request.OutputFormat, err)
	}
}

func TestRejectUnsupportedDefaultImageOutputFormat(t *testing.T) {
	for _, tc := range []struct{ providerType, format string }{
		{"doubao-seedream-5-pro", "webp"},
		{"maizi-nano-banana-3", "png"},
		{"apimart-video-happywan", "jpeg"},
	} {
		info, ok := ai.Type(tc.providerType)
		if !ok {
			t.Fatalf("unknown model %s", tc.providerType)
		}
		if err := validateConfiguredImageOptions(model.AIProvider{DefaultImageOutputFormat: tc.format}, info); err == nil {
			t.Errorf("%s accepted %s", tc.providerType, tc.format)
		}
	}
}

func TestImageModelDefaultsFollowEnabledOptionsAndTaskSnapshot(t *testing.T) {
	provider := model.AIProvider{ID: "gemini", Name: "Gemini", Type: "maizi-nano-banana-3", Enabled: true, Config: json.RawMessage(`{"apiKey":"test"}`),
		ImagePrices:  []model.ImageResolutionPrice{{Resolution: "1K"}, {Resolution: "2K", Amount: decimal.NewFromInt(1)}},
		AspectRatios: []string{"1:1", "9:16"}, DefaultImageResolution: " 2K ", DefaultImageAspectRatio: " 9:16 "}
	settings := normalizeSettings(model.Settings{AI: model.AISettings{Providers: []model.AIProvider{provider}}}).AI
	if err := validateSettings(settings); err != nil {
		t.Fatal(err)
	}
	provider = settings.Providers[0]
	info, _ := ai.Type(provider.Type)
	schema := publicAIModelChoices(settings, ai.CapabilityImageGenerate)[0].ImageRequestSchema
	for _, field := range schema.Fields {
		switch field.Key {
		case "size":
			if string(field.Default) != `"9:16"` || field.Options[0].Value != "1:1" {
				t.Fatal(field)
			}
		case "resolution":
			if string(field.Default) != `"2K"` || field.Options[0].Value != "1K" || field.Options[1].Price != "1" {
				t.Fatal(field)
			}
		}
	}
	node := model.WorkflowNode{Config: &model.WorkflowNodeConfig{ProviderID: "gemini"}}
	if err := validateWorkflowImageNode(settings, node, workflowResolvedInputs{Prompt: "test"}); err != nil {
		t.Fatal(err)
	}
	node.Config.Resolution = "4K"
	node.Config.Options = map[string]any{"resolution": "2K"}
	if err := validateWorkflowImageNode(settings, node, workflowResolvedInputs{Prompt: "test"}); err != nil {
		t.Fatal(err)
	}
	_, encoded, err := imageTaskRequestSchemaSnapshot(provider)
	if err != nil {
		t.Fatal(err)
	}
	provider.DefaultImageResolution = "4K"
	if err := validateConfiguredImageOptions(provider, info); err == nil || !strings.Contains(err.Error(), "默认图片分辨率") {
		t.Fatal(err)
	}
	provider.DefaultImageResolution = "1K"
	provider.DefaultImageAspectRatio = "16:9"
	if err := validateConfiguredImageOptions(provider, info); err == nil || !strings.Contains(err.Error(), "默认图片比例") {
		t.Fatal(err)
	}
	snapshot, err := decodeImageTaskRequestSchema(encoded)
	if err != nil {
		t.Fatal(err)
	}
	options, err := ai.NormalizeImageRequestOptions(*snapshot, nil)
	if err != nil || string(options["resolution"]) != `"2K"` || string(options["size"]) != `"9:16"` {
		t.Fatal(options, err)
	}
}

func TestWorkflowPlannedReferenceDurations(t *testing.T) {
	seconds := 5
	graph := model.WorkflowGraph{
		Nodes:       []model.WorkflowNode{{ID: "video", Type: model.WorkflowNodeVideoGeneration, Config: &model.WorkflowNodeConfig{Seconds: &seconds}}},
		Connections: []model.WorkflowConnection{{SourceNodeID: "video", TargetNodeID: "target"}, {SourceNodeID: "video", TargetNodeID: "target"}},
	}
	schema := &ai.VideoRequestSchema{MinReferenceVideoDuration: 2, MaxReferenceVideoDuration: 10}
	planned, err := workflowVideoReferenceSeconds(graph, "target", schema, nil)
	if err != nil || !planned.Equal(decimal.NewFromInt(10)) {
		t.Fatalf("planned reference seconds = %s, error = %v", planned, err)
	}
	provider := model.AIProvider{AspectRatios: []string{"16:9"}, VideoPrices: []model.ImageResolutionPrice{{Resolution: "720p", Amount: decimal.NewFromInt(10000000)}}}
	request := CreateVideoTaskRequest{Resolution: "720p", Size: "16:9", Seconds: 5}
	if _, err := videoTaskAmount(provider, request, schema, planned); err != nil {
		t.Fatal(err)
	}
	schema.BillReferenceVideoDuration = true
	if _, err := videoTaskAmount(provider, request, schema, planned); err == nil || !strings.Contains(err.Error(), "超过单次记录上限") {
		t.Fatalf("expected planned reference duration to exceed amount limit, got %v", err)
	}
	seconds = 6
	if _, err := workflowVideoReferenceSeconds(graph, "target", schema, nil); err == nil || !strings.Contains(err.Error(), "不能超过 10 秒") {
		t.Fatal(err)
	}
	if _, err := videoReferenceSeconds(schema, []float64{5, 5.1}); err == nil {
		t.Fatal("actual output over limit accepted")
	}
	if _, err := videoReferenceSeconds(&ai.VideoRequestSchema{}, []float64{0}); err == nil {
		t.Fatal("missing duration accepted")
	}
}
