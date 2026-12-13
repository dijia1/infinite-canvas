import assert from "node:assert/strict";
import test from "node:test";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { locateCanvasMaterial } from "./canvas-materials";

test("locate uses the center of the canvas visible beside the left library and keeps zoom", () => {
    const screen = { width: 1440, height: 900 };
    const viewport = { x: 20, y: 0, k: 0.5 };
    const nodes: CanvasNodeData[] = [1400, 1800].map(x => ({
        type: CanvasNodeType.Image, id: String(x), title: "图", metadata: { mediaId: "img" },
        position: { x: x - 100, y: 100 }, width: 200, height: 100,
    }));
    const open = locateCanvasMaterial("img", nodes, viewport, screen, screen.width - 416);
    assert.deepEqual(open, { id: "1800", viewport: { x: 28, y: 375, k: 0.5 } });
    const closed = locateCanvasMaterial("img", nodes, viewport, screen);
    assert.deepEqual(closed, { id: "1400", viewport: { x: 20, y: 375, k: 0.5 } });
});
