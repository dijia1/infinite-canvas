import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasVideoCostEstimate } from "../components/canvas-video-cost-estimate";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { useCanvasConfigInputs } from "./use-canvas-config-inputs";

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
            connections: mediaId ? ["config", "prompt"].map(id => ({ id, fromNodeId: "ref", toNodeId: id })) : [],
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
