import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasToolbar } from "./canvas-toolbar";
import { CanvasToolButton } from "./canvas-tools";
import { CanvasNodeToolbarAction } from "./canvas-node-toolbar-shell";
import { CanvasMediaError } from "./canvas-media-error";
import { CanvasResizeHandles } from "./canvas-node-primitives";

const noop = () => {};
const toolbar = {
    homeLabel: "返回",
    onHome: noop,
    selectedCount: 1,
    canUndo: true,
    canRedo: false,
    backgroundMode: "dots" as const,
    showImageInfo: true,
    onAddText: noop,
    onAddImage: noop,
    onAddVideo: noop,
    onAddConfig: noop,
    onUndo: noop,
    onRedo: noop,
    onUpload: noop,
    onClear: noop,
    onDelete: noop,
    onDeselect: noop,
};

function button(markup: string, name: string) {
    const tag = markup.match(/<button [^>]*>/g)?.find((item) => item.includes(`aria-label="${name}"`));
    assert.ok(tag, name);
    return tag;
}

test("the shared toolbar explains read-only actions and leaves navigation and local workflow appearance available", () => {
    const canvas = renderToStaticMarkup(<CanvasToolbar {...toolbar} readOnly />);
    for (const name of ["文本", "生成配置", "上传图片", "撤销", "删除选中", "清空画布", "画布外观"]) {
        assert.match(button(canvas, name), /disabled=""[^>]+当前为只读模式/);
    }
    for (const name of ["返回", "移动/选择"]) assert.doesNotMatch(button(canvas, name), /disabled=""/);
    const workflow = renderToStaticMarkup(<CanvasToolbar {...toolbar} readOnly onBackgroundModeChange={noop} />);
    assert.doesNotMatch(button(workflow, "画布外观"), /disabled=""/);
});

test("editable toolbar exposes only supported actions and selection state", () => {
    const html = renderToStaticMarkup(<CanvasToolbar {...toolbar} selectedCount={0} onAddFrame={noop} onBackgroundModeChange={noop} />);
    assert.match(button(html, "移动/选择"), /aria-pressed="true"/);
    assert.doesNotMatch(html, /删除选中/);
    assert.doesNotMatch(button(html, "包裹框"), /disabled=""/);
    assert.match(button(html, "重做"), /暂无可重做/);
});

test("floating and dock actions share the same busy behavior", () => {
    for (const Action of [CanvasToolButton, CanvasNodeToolbarAction]) {
        const html = renderToStaticMarkup(<Action title="下载" loading icon="download-icon" />);
        assert.match(button(html, "下载"), /disabled=""[^>]*aria-busy="true"/);
        assert.doesNotMatch(html, /download-icon/);
    }
});

test("media retry announces busy state and cannot submit twice", () => {
    const html = renderToStaticMarkup(<CanvasMediaError message="加载失败" placement="top" busy onRetry={noop} />);
    assert.match(html, /role="alert"/);
    assert.match(html, /disabled=""[^>]*aria-busy="true"/);
    assert.match(html, /重试中/);
});

test("the canvas and workflow use the same four resize corners", () => {
    const html = renderToStaticMarkup(<CanvasResizeHandles onPointerDown={noop} />);
    assert.deepEqual(
        [...html.matchAll(/data-canvas-resize="([^"]+)"/g)].map((match) => match[1]),
        ["top-left", "top-right", "bottom-left", "bottom-right"],
    );
});
