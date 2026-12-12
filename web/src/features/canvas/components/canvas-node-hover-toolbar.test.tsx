import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Brush, Trash2 } from "lucide-react";
import { actionsAt, runCanvasAction, useCanvasActions } from "@/components/canvas/canvas-actions";
import { canvasNodeActions, viewerNodeActions } from "./canvas-node-actions";
import { CanvasNodeHoverToolbar } from "./canvas-node-hover-toolbar";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { sanitizeCanvasProjectDocument } from "@/services/canvas-project-document";
import type { CanvasProjectDocument } from "@/services/api/canvas-projects";

const noop = () => undefined;
const handlers = {
    onEditText: noop, onDuplicate: noop, onDecreaseFont: noop, onIncreaseFont: noop, onGenerateImage: noop,
    onUpload: noop, onDownload: noop, onCrop: noop, onTrimVideo: noop, onToggleVideoSound: noop,
    onViewImage: noop, onMask: noop, onRetry: noop, onDelete: noop,
};
function Toolbar({ node, imageReady, imageError }: { node: CanvasNodeData; imageReady: boolean; imageError?: string }) {
    const { items } = useCanvasActions<void>(() => canvasNodeActions({ ...handlers, node, imageReady, imageError }));
    return <CanvasNodeHoverToolbar node={node} viewport={{ x: 0, y: 0, k: 1 }} items={items(undefined, "toolbar")} onKeep={noop} onLeave={noop} />;
}

function render(node: CanvasNodeData, imageReady = true, imageError?: string) {
    return renderToStaticMarkup(<Toolbar node={node} imageReady={imageReady} imageError={imageError} />);
}
const image: CanvasNodeData = { id: "image", type: CanvasNodeType.Image, title: "image", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { mediaId: "remote" } };

test("remote image toolbar survives sanitization without persisting runtime URLs", () => {
    const document = sanitizeCanvasProjectDocument({ nodes: [{ ...image, metadata: { ...image.metadata, content: "blob:temporary" } }], connections: [], viewport: { x: 0, y: 0, k: 1 } } as unknown as CanvasProjectDocument);
    const restored = document.nodes[0];
    const markup = render(restored);
    for (const label of ["下载图片", "替换图片", "编辑遮罩", "裁剪并生成新节点", "查看图片详情"]) {
        assert.ok(markup.includes('aria-label="' + label + '"'), label);
    }
    for (const removed of ["加入我的素材", "编辑", "生成角度"]) {
        assert.ok(!markup.includes('aria-label="' + removed + '"'), removed);
    }
    assert.match(markup, /<span>下载<\/span>/);
    assert.equal(restored.metadata?.content, undefined);
    assert.ok(!markup.includes('aria-label="上传图片"'));
});

test("loading and failed resources keep image tools but disable pixel-dependent actions", () => {
    for (const error of [undefined, "network failed"]) {
        const markup = render(image, false, error);
        assert.match(markup, /disabled=""/);
        assert.ok(markup.includes("替换图片"));
        assert.ok(markup.includes(error ? "图片加载失败" : "图片加载中"));
    }
    assert.ok(!render(image).includes('disabled=""'));
    assert.ok(render({ ...image, metadata: {} }).includes('aria-label="上传图片"'));
});


test("video downloads have a visible label while text editing remains available", () => {
    const videoMarkup = render({ ...image, type: CanvasNodeType.Video });
    assert.match(videoMarkup, /aria-label="下载视频"/);
    assert.match(videoMarkup, /<span>下载<\/span>/);
    assert.ok(!videoMarkup.includes('aria-label="编辑"'));
    assert.ok(!videoMarkup.includes('aria-label="编辑遮罩"'));
    assert.ok(videoMarkup.includes('aria-label="截取视频"'));
    assert.ok(!render({ ...image, type: CanvasNodeType.Video, metadata: {} }).includes('aria-label="截取视频"'));
    assert.ok(!render({ ...image, type: CanvasNodeType.Video, metadata: { content: "https://example.invalid/legacy.mp4" } }).includes('aria-label="截取视频"'));
    assert.ok(!render({ ...image, type: CanvasNodeType.Video, metadata: { ...image.metadata, status: "loading" } }).includes('aria-label="截取视频"'));
    assert.ok(!render(image).includes('aria-label="截取视频"'));
    const textMarkup = render({ ...image, type: CanvasNodeType.Text, metadata: { content: "text" } });
    assert.ok(textMarkup.includes('aria-label="编辑文本"'));
    assert.ok(textMarkup.includes('aria-label="用文本生图"'));
});

test("the card labels removal and restoration separately from playback mute", () => {
    const video = { ...image, type: CanvasNodeType.Video };
    assert.match(render(video), /aria-label="移除视频音轨"/);
    assert.match(render(video), /<span>静音<\/span>/);
    assert.match(render({ ...video, metadata: { mediaId: "media", videoMuteRequestId: "pending" } }), /disabled=""[^>]*aria-label="静音中"/);
    assert.match(render({ ...video, metadata: { mediaId: "quiet", videoOriginalMediaId: "original", videoMutedMediaId: "quiet" } }), /aria-label="恢复声音"/);
    assert.match(render({ ...video, metadata: { mediaId: "quiet", videoHasAudio: false } }), /disabled=""[^>]*aria-label="已静音"/);
});

test("mask is an image tool and only local uploads have a toolbar delete action", () => {
    const remote = canvasNodeActions({ ...handlers, node: image, imageReady: true });
    const mask = actionsAt(remote, "toolbar").find(item => item.id === "mask");
    assert.equal(mask?.label, "遮罩");
    assert.equal(mask?.icon, Brush);
    assert.equal(runCanvasAction(remote, "toolbar", "delete"), false);
    assert.equal(runCanvasAction(remote, "menu", "delete"), true);
    const local = canvasNodeActions({ ...handlers, node: { ...image, metadata: { localUploadState: "failed" } }, imageReady: false });
    const remove = actionsAt(local, "toolbar").find(item => item.id === "delete");
    assert.equal(remove?.title, "删除本地图片");
    assert.equal(remove?.label, "删除");
    assert.equal(remove?.icon, Trash2);
    assert.equal(remove?.danger, true);
    assert.match(render({ ...image, metadata: { localUploadState: "failed" } }), /重新上传/);
});

test("mixed selection exposes separate batches while duplicate, delete and sound act on the context node", () => {
    const calls: string[] = [];
    const node = { ...image, id: "target", type: CanvasNodeType.Video };
    const options = {
        ...handlers, node, imageReady: true,
        onDuplicate: (target: CanvasNodeData) => { calls.push("duplicate:" + target.id); },
        onDelete: (target: CanvasNodeData) => { calls.push("delete:" + target.id); },
        onToggleVideoSound: (target: CanvasNodeData) => { calls.push("sound:" + target.id); },
        batch: {
            images: 2, videos: 1, skipped: 1, imageBusy: false, videoBusy: false,
            downloadImages: () => { calls.push("images"); }, downloadVideos: () => { calls.push("videos"); },
        },
    };
    const actions = canvasNodeActions(options);
    assert.equal(runCanvasAction(actions, "menu", "download"), false);
    assert.equal(runCanvasAction(actions, "toolbar", "download"), true);
    assert.equal(runCanvasAction(actions, "toolbar", "downloadVideos"), false);
    for (const id of ["downloadImages", "downloadVideos", "duplicate", "delete", "sound"] as const) {
        assert.equal(runCanvasAction(actions, "menu", id), true);
    }
    const pending = canvasNodeActions({ ...options, batch: { ...options.batch, imageBusy: true, videos: 0, skipped: 2 } });
    assert.equal(runCanvasAction(pending, "menu", "downloadImages"), false);
    assert.equal(runCanvasAction(pending, "menu", "downloadVideos"), false);
    assert.deepEqual(calls, ["images", "videos", "duplicate:target", "delete:target", "sound:target"]);
});

test("both entry points block video downloads and sound switches while busy, and block restoration without a source", () => {
    const node = { ...image, type: CanvasNodeType.Video };
    for (const place of ["toolbar", "menu"] as const) {
        for (const pending of [{ videoMuteBusy: true }, { videoUploading: true }]) {
            const actions = canvasNodeActions({ ...handlers, node, imageReady: false, ...pending });
            assert.equal(runCanvasAction(actions, place, "sound"), false);
            assert.equal(runCanvasAction(actions, place, "download"), false);
        }
        const silent = canvasNodeActions({ ...handlers, imageReady: false, node: { ...node, metadata: { mediaId: "silent", videoHasAudio: false } } });
        assert.equal(runCanvasAction(silent, place, "sound"), false);
        assert.equal(runCanvasAction(silent, place, "download"), true);
    }
});

test("shared viewers can preview and download with scoped references and only favorite when permitted", () => {
    const calls: string[] = [];
    const list = viewerNodeActions(image, "media", { label: "等待保存" }, () => { calls.push("preview"); }, id => { calls.push(id); });
    assert.deepEqual(actionsAt(list, "toolbar").map(action => action.id), ["preview", "download"]);
    assert.deepEqual(actionsAt(list, "menu").map(action => action.id), ["preview", "download", "favorite"]);
    for (const id of ["favorite", "delete", "edit", "duplicate", "generate", "retry", "sound"] as const) {
        assert.equal(runCanvasAction(list, "menu", id), false);
    }
    assert.equal(runCanvasAction(list, "card", "preview"), true);
    assert.equal(runCanvasAction(list, "menu", "download"), true);
    const allowed = viewerNodeActions(image, "media", { label: "收藏", onClick: () => { calls.push("favorite"); } }, noop, noop);
    assert.equal(runCanvasAction(allowed, "menu", "favorite"), true);
    assert.deepEqual(calls, ["preview", "media", "favorite"]);
    assert.deepEqual(viewerNodeActions({ ...image, metadata: {} }, undefined, undefined, noop, noop), []);
});
