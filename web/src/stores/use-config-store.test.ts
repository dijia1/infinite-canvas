import assert from "node:assert/strict";
import axios from "axios";
import test from "node:test";

import { defaultConfig, isCapabilityReady, normalizePersistedAiConfig, reconcileProviderConfig, useConfigStore, type AIStatus } from "./use-config-store.ts";
import { flashVideoModel } from "@/test-utils/flash-video";

test("keeps a persisted upstream resolution unchanged while removing obsolete fields", () => {
    const normalized = normalizePersistedAiConfig({ model: "old", imageModel: "old-image", videoModel: "old-video", textModel: "old-text", models: ["old"], systemPrompt: "old prompt", size: "16:9", resolution: "1024x1024" });

    assert.deepEqual(normalized, { ...defaultConfig, size: "16:9", resolution: "1024x1024" });
    for (const obsoleteField of ["model", "imageModel", "videoModel", "textModel", "models", "systemPrompt"]) {
        assert.equal(obsoleteField in normalized, false);
    }
});

test("reports readiness for the requested capability only", () => {
    assert.equal(isCapabilityReady({ imageAvailable: false, imageEditable: false, videoAvailable: true }, "image"), false);
    assert.equal(isCapabilityReady({ imageAvailable: true, imageEditable: false, videoAvailable: true }, "imageEdit"), false);
    assert.equal(isCapabilityReady({ imageAvailable: true, imageEditable: true, videoAvailable: false }, "imageEdit"), true);
});

test("edit readiness respects the requested instance even when the default differs or is unset", () => {
    const status: AIStatus = {
        imageAvailable: true, imageEditable: false, videoAvailable: false,
        imageModels: [
            { id: "text", name: "Text", type: "text", capabilities: ["image_generate"] },
            { id: "edit", name: "Edit", type: "edit", capabilities: ["image_generate", "image_edit"] },
        ],
    };
    assert.equal(isCapabilityReady(status, "imageEdit", "edit"), true);
    assert.equal(isCapabilityReady({ ...status, defaultImageModelId: "text" }, "imageEdit", "edit"), true);
    const editableDefault = { ...status, defaultImageModelId: "edit", imageEditable: true };
    assert.equal(isCapabilityReady(editableDefault, "imageEdit", "text"), false);
    assert.equal(isCapabilityReady(editableDefault, "imageEdit", "removed"), false);
    assert.equal(isCapabilityReady(editableDefault, "imageEdit"), true);
    assert.equal(isCapabilityReady({ ...editableDefault, imageModels: [{ id: "edit", name: "Old", type: "legacy" }] }, "imageEdit", "edit"), true);
});

test("loading public settings refreshes default video values even when cached values are still valid", async () => {
    const previousState = useConfigStore.getState();
    const previousAdapter = axios.defaults.adapter;
    try {
        useConfigStore.setState({ config: { ...defaultConfig, videoProviderId: "flash", vquality: "480p", videoSize: "16:9" } });
        const videoRequestSchema = { ...flashVideoModel.videoRequestSchema!, defaultResolution: "720p", defaultAspectRatio: "9:16" };
        axios.defaults.adapter = async (config) => ({ config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { videoModels: [{ ...flashVideoModel, videoRequestSchema }], videoAvailable: true } } });
        await useConfigStore.getState().loadPublicSettings();
        assert.equal(useConfigStore.getState().config.vquality, "720p");
        assert.equal(useConfigStore.getState().config.videoSize, "9:16");
    } finally {
        axios.defaults.adapter = previousAdapter;
        useConfigStore.setState(previousState);
    }
});

test("model reconciliation keeps a removed ratio until the user explicitly changes it", () => {
    const next = reconcileProviderConfig(
        { ...defaultConfig, size: "1:1", imageProviderType: "image", providerOptions: { size: "1:1" } },
        {
            imageAvailable: true,
            imageEditable: true,
            videoAvailable: false,
            imageProviderType: "image",
            imageRequestSchema: { version: "v2", maxReferenceImages: 0, supportsMask: false, fields: [{ key: "size", label: "比例", type: "select", required: true, default: "7:3", options: [{ value: "7:3", label: "7:3" }] }] },
        },
    );
    assert.equal(next.size, "1:1");
    assert.equal(next.providerOptions?.size, "1:1");
});


test("switching to Seedream NSFW removes hidden quality and transparency settings", () => {
    const schema = {
        version: "v1", maxReferenceImages: 10, supportsMask: false,
        fields: [
            { key: "size", label: "宽高比", type: "select" as const, required: true, default: "1:1", options: [{ value: "1:1", label: "1:1" }] },
            { key: "resolution", label: "尺寸", type: "select" as const, required: true, default: "2K", options: [{ value: "2K", label: "2K" }] },
            { key: "outputFormat", label: "输出格式", type: "select" as const, required: false, default: "jpeg", options: [{ value: "jpeg", label: "JPEG" }, { value: "png", label: "PNG" }] },
        ],
    };
    const previous = { ...defaultConfig, imageProviderId: "nsfw", imageProviderType: "maizi-image", quality: "high", outputFormat: "png", background: "transparent", providerOptions: { quality: "high", background: "transparent", nsfw_check: true } };
    const status = { imageAvailable: true, imageEditable: true, videoAvailable: false, imageModels: [{ id: "nsfw", name: "Seedream NSFW", type: "maizi-seedream-5-pro-nsfw", imageRequestSchema: schema }] };
    const next = reconcileProviderConfig(previous, status);
    assert.equal(next.imageProviderId, "nsfw");
    assert.equal(next.quality, "auto");
    assert.equal(next.background, "opaque");
    assert.equal(next.outputFormat, "png");
    assert.deepEqual(next.providerOptions, { size: "1:1", resolution: "2K", outputFormat: "png" });
    assert.equal(previous.background, "transparent");
    const ordinary = reconcileProviderConfig(previous, { ...status, imageModels: [{ ...status.imageModels[0]!, type: "maizi-image", imageRequestSchema: { ...schema, fields: [...schema.fields, { key: "quality", label: "质量", type: "text" as const, required: false }, { key: "background", label: "背景", type: "text" as const, required: false }] } }] });
    assert.equal(ordinary.quality, "high");
    assert.equal(ordinary.background, "transparent");
});

test("Seedream 5.5 shares schema reconciliation and removes unsupported quality", () => {
    const schema = { version: "v1", maxReferenceImages: 10, supportsMask: false, fields: [
        { key: "size", label: "比例", type: "select" as const, required: true, fixedOptions: true, default: "1:1", options: [{ value: "1:1", label: "1:1" }] },
        { key: "resolution", label: "尺寸", type: "select" as const, required: true, fixedOptions: true, default: "2K", options: ["1K", "1.5K", "2K"].map(value => ({ value, label: value })) },
        { key: "outputFormat", label: "格式", type: "select" as const, required: false, default: "png", options: ["png", "jpeg"].map(value => ({ value, label: value })) },
        { key: "background", label: "背景", type: "select" as const, required: false, default: "auto", options: ["auto", "opaque", "transparent"].map(value => ({ value, label: value })) },
    ] };
    const previous = { ...defaultConfig, imageProviderType: "maizi-image", quality: "high", resolution: "4K", outputFormat: "png" as const, background: "transparent" as const, providerOptions: { quality: "high", resolution: "4K" } };
    const next = reconcileProviderConfig(previous, { imageAvailable: true, imageEditable: true, videoAvailable: false, defaultImageModelId: "55", imageModels: [{ id: "55", name: "Seedream 5.5", type: "maizi-seedream-5-5", imageRequestSchema: schema }] });
    assert.equal(next.quality, "auto");
    assert.equal(next.resolution, "2K");
    assert.equal(next.outputFormat, "png");
    assert.equal(next.background, "transparent");
    assert.equal("quality" in next.providerOptions!, false);
    assert.equal(previous.quality, "high");
});

test("image defaults replace cached options on selection but preserve explicit saved choices on edit", () => {
    const imageRequestSchema = { version: "v1", supportsMask: false, maxReferenceImages: 9, fields: [
        { key: "resolution", label: "尺寸", type: "select" as const, required: true, default: "2K", options: ["1K", "2K"].map(value => ({ value, label: value })) },
        { key: "size", label: "比例", type: "select" as const, required: true, default: "9:16", options: ["1:1", "9:16"].map(value => ({ value, label: value })) },
        { key: "outputFormat", label: "输出格式", type: "select" as const, required: false, default: "png", options: ["jpeg", "png"].map(value => ({ value, label: value.toUpperCase() })) },
    ] };
    const status = { imageAvailable: true, imageEditable: true, videoAvailable: false, imageModels: [{ id: "a", name: "A", type: "image", imageRequestSchema }] };
    const saved = { ...defaultConfig, imageProviderId: "a", imageProviderType: "image", resolution: "1K", size: "1:1", outputFormat: "jpeg", providerOptions: { resolution: "1K", size: "1:1", outputFormat: "jpeg" } };
    const fresh = reconcileProviderConfig(saved, status, true);
    assert.deepEqual(fresh.providerOptions, { resolution: "2K", size: "9:16", outputFormat: "png" });
    assert.equal(fresh.outputFormat, "png");
    assert.equal(fresh.resolution, "2K");
    assert.equal(fresh.size, "9:16");
    assert.deepEqual(reconcileProviderConfig(saved, status).providerOptions, saved.providerOptions);
});
