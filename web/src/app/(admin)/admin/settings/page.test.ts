import assert from "node:assert/strict";
import ts from "typescript";
import test from "node:test";
import type * as React from "react";

import type { AdminSettings } from "@/services/api/admin";
import { ApiRequestError } from "@/services/api/request";
import { sourceBehavior } from "@/test-utils/source-behavior";
import { deferred, elements, flushAsync, hookHarness, sourceModule } from "@/test-utils/source-component";
import { flashVideoModel } from "@/test-utils/flash-video";

const pageURL = new URL("./page.tsx", import.meta.url);

test("adding provider price rules always produces independent blank rows", () => {
    const rows: unknown[] = [];
    let matched = false;
    const add = sourceBehavior(pageURL, { add: (row: unknown) => rows.push(row) }).select(
        (node) => ts.isArrowFunction(node) && ts.isJsxExpression(node.parent) && ts.isJsxAttribute(node.parent.parent) && node.parent.parent.name.getText() === "onClick" && node.getText().includes("add(") && !matched && (matched = true),
    );
    add();
    add();
    assert.deepEqual(rows, [
        { resolution: "", amount: "" },
        { resolution: "", amount: "" },
    ]);
    assert.notEqual(rows[0], rows[1]);
});

test("default provider selection uses actual capabilities and configured image prices", () => {
    const supportsImagePricing = sourceBehavior(pageURL).named("supportsImagePricing");
    const supportsAspectRatios = sourceBehavior(pageURL).named("supportsAspectRatios");
    const supports = sourceBehavior(pageURL, { supportsImagePricing, supportsAspectRatios }).named("supports");
    const types = [
        { id: "image", capabilities: ["image_generate"] },
        { id: "edit", capabilities: ["image_edit"] },
        { id: "video", capabilities: ["video_generate"] },
        { id: "hybrid", capabilities: ["image_generate", "video_generate"] },
    ];
    const providers = [
        { id: "missing", type: "image" },
        { id: "null", type: "image", imagePrices: null },
        { id: "empty", type: "image", imagePrices: [] },
        { id: "priced", type: "image", aspectRatios: ["16:9"], imagePrices: [{ resolution: "2K", amount: "0.125" }] },
        { id: "edit", type: "edit", aspectRatios: ["1:1"], imagePrices: [{ resolution: "2K", amount: "1" }] },
        { id: "video", type: "video", videoPrices: [{ resolution: "720p", amount: "0.1" }], aspectRatios: ["16:9"] },
        { id: "hybrid", type: "hybrid", imagePrices: [] },
        { id: "unknown", type: "unknown", imagePrices: [{ resolution: "2K", amount: "1" }] },
    ];
    for (const id of ["missing", "null", "empty", "unknown", "absent", "video", "edit", "hybrid"]) {
        assert.equal(supports(types, providers, id, "image_generate"), false, id);
    }
    assert.equal(supports(types, providers, "priced", "image_generate"), true);
    assert.equal(supports(types, providers, "edit", "image_edit"), true);
    assert.equal(supports(types, providers, "video", "video_generate"), true);
    assert.equal(supports(types, providers, "priced", "video_generate"), false);
    assert.equal(supports(types, providers, "hybrid", "video_generate"), false, "image-capable providers still require pricing");
});

test("image providers require configured ratios when their schema exposes size", () => {
    const supportsImagePricing = sourceBehavior(pageURL).named("supportsImagePricing");
    const supportsAspectRatios = sourceBehavior(pageURL).named("supportsAspectRatios");
    const supports = sourceBehavior(pageURL, { supportsImagePricing, supportsAspectRatios }).named("supports");
    const types = ["gpt-image", "maizi-seedream-5-5", "doubao-seedream-5-pro"].map((id) => ({
        id,
        capabilities: ["image_generate"],
        imageRequestSchema: { fields: id === "doubao-seedream-5-pro" ? [{ key: "resolution" }] : [{ key: "size" }, { key: "resolution" }] },
    }));
    const providers = types.map((type) => ({ id: type.id, type: type.id, imagePrices: [{ resolution: "2K", amount: "1" }] }));
    assert.equal(supports(types, providers, "gpt-image", "image_generate"), false);
    assert.equal(supports(types, providers, "maizi-seedream-5-5", "image_generate"), false);
    assert.equal(supports(types, providers, "doubao-seedream-5-pro", "image_generate"), true);
    const configuredProviders = providers.map((provider) => ({ ...provider, aspectRatios: ["1:1"] }));
    assert.equal(supports(types, configuredProviders, "gpt-image", "image_generate"), true);
    assert.equal(supports(types, configuredProviders, "maizi-seedream-5-5", "image_generate"), true);
});

test("image and video tabs scope both types and provider lists", () => {
    const supportsImagePricing = sourceBehavior(pageURL).named("supportsImagePricing");
    const types = [
        { id: "image", capabilities: ["image_generate"] },
        { id: "video", capabilities: ["video_generate"] },
    ];
    const providers = types.map((type) => ({ id: `${type.id}-instance`, type: type.id }));
    for (const activeTab of ["image", "video"]) {
        const scopedTypes = sourceBehavior(pageURL, { types, activeTab, supportsImagePricing }).named("scopedTypes");
        const scopedProviders = sourceBehavior(pageURL, { providers, scopedTypes }).named("scopedProviders");
        assert.deepEqual(
            scopedTypes.map((item: { id: string }) => item.id),
            [activeTab],
        );
        assert.deepEqual(
            scopedProviders.map((item: { id: string }) => item.id),
            [`${activeTab}-instance`],
        );
        let formValue: { type?: string } = {};
        const openEditor = sourceBehavior(pageURL, {
            scopedTypes,
            setEditingId: () => {},
            setDrawerOpen: () => {},
            nanoid: () => "new-provider",
            form: {
                resetFields: () => {},
                setFieldsValue: (value: { type?: string }) => {
                    formValue = value;
                },
            },
        }).named("openEditor");
        openEditor();
        assert.equal(formValue.type, activeTab);
    }
});


test("image ratio validation keeps the numeric or auto rule", async () => {
    const validate = sourceBehavior(pageURL, { acceptsOpaqueAspectRatios: false, isImageResolutionInput: () => false }).select(
        (node) => ts.isArrowFunction(node) && ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === "validator" && node.getText().includes("auto|"),
    );
    for (const value of ["auto", "16:9", "9999:1", "1:9999"]) await validate(undefined, value);
    for (const value of ["portrait", "10000:1", "1:10000", "0:1", "01:1"]) await assert.rejects(validate(undefined, value));
});

test("video ratio validation accepts safe upstream parameter names", async () => {
    const isImageResolutionInput = (value: string) => value.trim().length > 0 && Array.from(value.trim()).length <= 64 && !/[\u0000-\u001F\u007F-\u009F]/.test(value.trim());
    const validate = sourceBehavior(pageURL, { acceptsOpaqueAspectRatios: true, isImageResolutionInput }).select(
        (node) => ts.isArrowFunction(node) && ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === "validator" && node.getText().includes("auto|"),
    );
    for (const value of ["portrait", "landscape", "square", "16:9"]) await validate(undefined, value);
    for (const value of ["", "bad\nratio", "x".repeat(65)]) await assert.rejects(validate(undefined, value));
});

test("Flash admin options are constrained by the video definition without changing legacy free text", () => {
    const options = sourceBehavior(pageURL, { selectedProviderType: flashVideoModel }).named("fixedOptions");
    assert.deepEqual(options("resolution").map((option: { value: string }) => option.value), ["480p", "720p"]);
    assert.equal(options("size").length, 7);
    assert.ok(options("size").some((option: { value: string }) => option.value === "adaptive"));
    const legacy = sourceBehavior(pageURL, { selectedProviderType: { capabilities: ["video_generate"] } }).named("fixedOptions");
    assert.equal(legacy("resolution"), undefined);
    assert.equal(legacy("size"), undefined);
});

test("default image format follows the selected model's options and original default", () => {
    const field = { key: "outputFormat", type: "select", default: "png", options: [{ value: "jpeg", label: "JPG" }, { value: "png", label: "PNG" }] };
    const selectedProviderType = { imageRequestSchema: { fields: [field] } };
    const outputFormat = sourceBehavior(pageURL, { activeTab: "image", selectedProviderType }).named("outputFormat");
    assert.deepEqual(outputFormat.options, field.options);
    assert.equal(sourceBehavior(pageURL, { outputFormat }).named("modelFormat").label, "PNG");
    assert.equal(sourceBehavior(pageURL, { activeTab: "video", selectedProviderType }).named("outputFormat"), undefined);
    assert.equal(sourceBehavior(pageURL, { activeTab: "image", selectedProviderType: { imageRequestSchema: { fields: [] } } }).named("outputFormat"), undefined);
});

test("image and video default choices preserve row order and are cleared only when removed", () => {
    const options = sourceBehavior(pageURL).named("configuredOptions");
    assert.deepEqual(options([" 9:16 ", "", "16:9", "9:16"]), [{ value: "9:16", label: "9:16" }, { value: "16:9", label: "16:9" }]);
    for (const activeTab of ["image", "video"]) {
        const page = sourceBehavior(pageURL, { activeTab });
        const priceKey = page.named("priceKey");
        const resolutionKey = page.named("resolutionKey");
        const ratioKey = page.named("ratioKey");
        const cleared: string[] = [];
        const onValuesChange = sourceBehavior(pageURL, { priceKey, resolutionKey, ratioKey, form: { setFieldValue: (name: string) => cleared.push(name) } }).named("clearRemovedDefaults");
        const prices = (activeTab === "image" ? ["1K", "2K"] : ["480p", "720p"]).map(resolution => ({ resolution, amount: "0.4" }));
        const aspectRatios = ["9:16", "16:9"];
        const values = { [priceKey]: prices, aspectRatios, [resolutionKey]: prices[1].resolution, [ratioKey]: "16:9" };
        onValuesChange({ [priceKey]: prices, aspectRatios }, values);
        onValuesChange({ [priceKey]: prices }, { ...values, [priceKey]: [...prices].reverse() });
        assert.deepEqual(cleared, []);
        onValuesChange({ [priceKey]: [] }, { ...values, [priceKey]: [] });
        onValuesChange({ aspectRatios: ["9:16"] }, { ...values, aspectRatios: ["9:16"] });
        assert.deepEqual(cleared, activeTab === "image" ? ["defaultImageResolution", "defaultImageAspectRatio"] : ["defaultVideoResolution", "defaultVideoAspectRatio"]);
    }
});

function settingsPage() {
    let currentHooks!: ReturnType<typeof hookHarness>["hooks"];
    const initial: AdminSettings = { revision: 4, ai: { providers: [], imageProviderId: "server", videoProviderId: "" } };
    const saveResult = deferred<AdminSettings>();
    const saves: AdminSettings[] = [];
    const errors: string[] = [];
    const successes: string[] = [];
    const messages = { error: (text: string) => errors.push(text), success: (text: string) => successes.push(text) };
    const form = { resetFields() {}, setFieldsValue() {}, validateFields: async () => ({}) };
    const FormComponent = Object.assign((props: unknown) => props, {
        useForm: () => [form],
        useWatch: () => "",
        Item: "FormItem",
        List: "FormList",
    });
    const InputComponent = Object.assign((props: unknown) => props, { TextArea: "TextArea" });
    const module = sourceModule<{ default: () => React.ReactNode }>(pageURL, {
        react: { useState: (initialValue: unknown) => currentHooks.useState(initialValue), useEffect: (setup: () => void | (() => void), dependencies?: readonly unknown[]) => currentHooks.useEffect(setup, dependencies) },
        antd: {
            App: { useApp: () => ({ message: messages }) },
            Button: "Button", Card: "Card", Drawer: "Drawer", Empty: "Empty", Form: FormComponent, Input: InputComponent, Select: "Select", Space: "Space", Switch: "Switch", Table: "Table", Tabs: "Tabs", Tag: "Tag",
        },
        "@ant-design/icons": { DeleteOutlined: "DeleteOutlined", EditOutlined: "EditOutlined", PlusOutlined: "PlusOutlined", SaveOutlined: "SaveOutlined" },
        nanoid: { nanoid: () => "provider-id" },
        "@/services/api/admin": {
            fetchAdminSettings: async () => initial,
            fetchAIProviderTypes: async () => [],
            saveAdminSettings: (value: AdminSettings) => { saves.push(value); return saveResult.promise; },
        },
        "@/lib/money": { isCNYAmountInput: () => true },
        "@/lib/image-pricing": { formatImagePrices: () => "", isImageResolutionInput: () => true },
        "@/stores/use-admin-store": { useAdminStore: (selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: "admin" } }) },
    });
    const harness = hookHarness();
    const render = () => harness.render(() => { currentHooks = harness.hooks; return module.default(); });
    return { saveResult, saves, errors, successes, render, close: () => harness.unmount() };
}

test("a 409 save keeps local settings and does not refetch over the edit", async (t) => {
    const page = settingsPage();
    t.after(page.close);
    page.render();
    await flushAsync();
    let tree = page.render();
    const providerSelect = elements(tree, (element) => typeof element.type === "function" && element.props.label === "默认图片模型")[0];
    assert.ok(providerSelect);
    providerSelect.props.onChange("local-edit");
    tree = page.render();
    const card = elements(tree, (element) => element.type === "Card")[0];
    assert.ok(card);
    card.props.extra.props.onClick();
    await flushAsync();
    assert.equal(page.saves.length, 1);
    assert.equal(page.saves[0].revision, 4);
    assert.equal(page.saves[0].ai.imageProviderId, "local-edit");
    page.saveResult.reject(new ApiRequestError("AI 配置已在其他位置更新，请刷新后重试", 409, 1, { currentRevision: 5 }));
    await flushAsync();
    tree = page.render();
    const preservedSelect = elements(tree, (element) => typeof element.type === "function" && element.props.label === "默认图片模型")[0];
    assert.equal(preservedSelect.props.value, "local-edit");
    assert.deepEqual(page.errors, ["AI 配置已在其他位置更新，请刷新后重试"]);
    assert.deepEqual(page.successes, []);
});

test("a successful save replaces the base revision with the server response", async (t) => {
    const page = settingsPage();
    t.after(page.close);
    page.render();
    await flushAsync();
    let tree = page.render();
    const card = elements(tree, (element) => element.type === "Card")[0];
    card.props.extra.props.onClick();
    await flushAsync();
    assert.equal(page.saves[0].revision, 4);
    page.saveResult.resolve({ revision: 5, ai: { providers: [], imageProviderId: "authoritative", videoProviderId: "" } });
    await flushAsync();
    tree = page.render();
    const providerSelect = elements(tree, (element) => typeof element.type === "function" && element.props.label === "默认图片模型")[0];
    assert.equal(providerSelect.props.value, "authoritative");
    assert.deepEqual(page.successes, ["AI 配置已保存"]);
    assert.deepEqual(page.errors, []);
});

test("only a replacement sends the current provider's secret", () => {
    const config = sourceBehavior(pageURL).named("providerFormConfig");
    const definitions = [{ key: "apiKey", type: "password" }, { key: "model", type: "text" }];
    const fields = { apiKey: " fixture ", model: " test ", other: "unrelated" };
    for (const action of ["keep", "clear"]) {
        assert.deepEqual(config(definitions, ["apiKey"], fields, { apiKey: action }), {
            config: { model: "test" }, secretActions: { apiKey: action },
        });
    }
    const replacement = { config: { apiKey: "fixture", model: "test" }, secretActions: { apiKey: "replace" } };
    assert.deepEqual(config(definitions, ["apiKey"], fields, { apiKey: "replace" }), replacement);
    assert.deepEqual(config(definitions, [], fields), replacement);
    assert.deepEqual(config(definitions, [], { model: "test" }), { config: { model: "test" }, secretActions: { apiKey: "keep" } });
});
