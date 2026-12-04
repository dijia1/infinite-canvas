import assert from "node:assert/strict";
import test from "node:test";

import { hasCanvasImage } from "./canvas-node-actions";
import { defaultMode } from "./canvas-node-prompt-panel";
import { CanvasNodeType, type CanvasNodeData } from "../types";

function node(type: CanvasNodeType, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return { id: type, type, title: type, position: { x: 0, y: 0 }, width: 320, height: 240, metadata };
}

test("image actions recognize stored references and external images without requiring a transient URL", () => {
    assert.equal(hasCanvasImage(node(CanvasNodeType.Text, { content: "note" })), false);
    assert.equal(hasCanvasImage(node(CanvasNodeType.Video, { mediaId: "video" })), false);
    assert.equal(hasCanvasImage(node(CanvasNodeType.Image, { content: " " })), false);
    for (const key of ["mediaId", "publicImageId", "storageKey", "content"] as const) {
        assert.equal(hasCanvasImage(node(CanvasNodeType.Image, { [key]: "reference" })), true, key);
    }
    assert.equal(defaultMode(CanvasNodeType.Text), "image");
});
