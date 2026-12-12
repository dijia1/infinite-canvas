import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasVideoCostEstimate } from "../components/canvas-video-cost-estimate";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { indexCanvasConnections } from "../components/canvas-node-generation";
import { deriveConfigInputs, useCanvasConfigInputs } from "./use-canvas-config-inputs";

function preview(mediaId?: string, duration?: number) {
    const geometry = { position: { x: 0, y: 0 }, width: 360, height: 274 };
    const nodes: CanvasNodeData[] = [
        { ...geometry, id: "ref", title: "同名视频", type: CanvasNodeType.Video, metadata: { mediaId, duration } },
        { ...geometry, id: "config", title: "生成配置", type: CanvasNodeType.Config },
        { ...geometry, id: "prompt", title: "视频", type: CanvasNodeType.Video },
    ];
    let version = "";
    let promptReferences: ReturnType<typeof useCanvasConfigInputs>["promptVideoReferences"];
    function Preview() {
        const { configInputsById, configInputPanelMetaById, promptVideoReferences } = useCanvasConfigInputs({
            nodes, nodeById: new Map(nodes.map(node => [node.id, node])),
            incident: indexCanvasConnections(mediaId ? ["config", "prompt"].map(id => ({ id, fromNodeId: "ref", toNodeId: id })) : []),
            maskResources: {}, configPreviewImageIds: {}, dialogNodeId: "prompt", activeNodeId: null,
        });
        version = configInputPanelMetaById.get("config")!.version;
        const references = configInputsById.get("config")!.flatMap(input => input.video ? [input.video] : []);
        promptReferences = promptVideoReferences;
        return <CanvasVideoCostEstimate price="1" outputSeconds={5} references={references} />;
    }
    const html = renderToStaticMarkup(<Preview />);
    return { version, html, promptReferences };
}

test("reference identity and duration invalidate the video estimate even for a same-title replacement", () => {
    const original = preview("a", 3);
    const sameLength = preview("b", 3);
    const pending = preview("b");
    const ready = preview("b", 8);
    const removed = preview();
    assert.notEqual(original.version, sameLength.version);
    assert.notEqual(sameLength.version, pending.version);
    assert.notEqual(pending.version, ready.version);
    assert.notEqual(ready.version, removed.version);
    assert.equal(ready.version, preview("b", 8).version);
    assert.match(original.html, /¥8\.00/);
    assert.match(pending.html, /暂无法预估费用/);
    assert.match(ready.html, /¥13\.00/);
    assert.match(removed.html, /¥5\.00/);
});

test("the open video prompt receives the same reference changes as the configuration panel", () => {
    assert.deepEqual(preview("a", 3).promptReferences, [{ mediaId: "a", duration: 3 }]);
    assert.deepEqual(preview("b").promptReferences, [{ mediaId: "b", duration: undefined }]);
    assert.deepEqual(preview("b", 8).promptReferences, [{ mediaId: "b", duration: 8 }]);
    assert.deepEqual(preview().promptReferences, []);
});

test("moving a node reuses all previews, while order, mask, link and media changes invalidate just its consumers", () => {
    const geometry = { position: { x: 1, y: 2 }, width: 200, height: 100 };
    const nodes: CanvasNodeData[] = [
        { ...geometry, id: "one", type: CanvasNodeType.Image, title: "one", metadata: { mediaId: "a", maskId: "paint" } },
        { ...geometry, id: "two", type: CanvasNodeType.Text, title: "two", metadata: { content: "prompt" } },
        { ...geometry, id: "config", type: CanvasNodeType.Config, title: "first" },
        { ...geometry, id: "other", type: CanvasNodeType.Config, title: "other" },
    ];
    const edges = ["one", "two"].map(id => ({ id, fromNodeId: id, toNodeId: "config" }));
    const incident = indexCanvasConnections([...edges, { id: "extra", fromNodeId: "two", toNodeId: "other" }]);
    const index = () => new Map(nodes.map(node => [node.id, node]));
    const first = deriveConfigInputs(nodes, index(), incident, {});
    nodes[0] = { ...nodes[0], position: { x: 300, y: 400 } };
    assert.equal(deriveConfigInputs(nodes, index(), incident, {}, first), first);
    nodes[0] = { ...nodes[0], metadata: { mediaId: "b", maskId: "paint" } };
    const changed = deriveConfigInputs(nodes, index(), incident, {}, first);
    assert.equal(changed.configInputsById.get("config")![0].image!.mediaId, "b");
    assert.notEqual(changed.configInputPanelMetaById.get("config")!.version, first.configInputPanelMetaById.get("config")!.version);
    const masks = { paint: { version: 1 as const, strokes: [{ id: "stroke", tool: "paint" as const, radius: 0.1, points: [{ x: 0.4, y: 0.5 }] }] } };
    const painted = deriveConfigInputs(nodes, index(), incident, masks, changed);
    assert.notEqual(painted.configInputPanelMetaById.get("config")!.version, changed.configInputPanelMetaById.get("config")!.version);
    assert.deepEqual(painted.configInputsById.get("config")![0].image!.mask, masks.paint);
    nodes[2] = { ...nodes[2], metadata: { inputOrder: ["two"] } };
    const reordered = deriveConfigInputs(nodes, index(), incident, masks, painted);
    assert.deepEqual(reordered.configInputsById.get("config")!.map(input => input.nodeId), ["two", "one"]);
    assert.equal(reordered.configInputsById.get("other"), first.configInputsById.get("other"));
    const disconnected = deriveConfigInputs(nodes, index(), indexCanvasConnections([]), masks, reordered);
    assert.deepEqual(disconnected.configInputsById.get("config"), []);
    assert.deepEqual(disconnected.configInputsById.get("other"), []);
});
