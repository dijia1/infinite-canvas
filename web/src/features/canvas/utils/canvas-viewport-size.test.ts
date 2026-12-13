import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { sourceBehavior } from "@/test-utils/source-behavior";
import { hookHarness } from "@/test-utils/source-component";

import { getCanvasViewportSize } from "./canvas-viewport-size";

test("the editor measures after the loading shell and tracks resizes without moving the viewport", () => {
    const hooks = hookHarness();
    const element = { getBoundingClientRect: () => ({ width, height: 896 }) };
    let width = 1440;
    let resize: (() => void) | undefined;
    const sizes: unknown[] = [];
    const render = (ready: boolean) => hooks.render(() => sourceBehavior(new URL("../editor/canvas-client-page.tsx", import.meta.url), {
        useLayoutEffect: hooks.hooks.useEffect,
        canRestoreDocument: ready, documentReady: ready,
        containerRef: { current: ready ? element : null },
        setSize: (size: unknown) => sizes.push(size),
        setViewport: () => assert.fail("measuring must preserve the restored viewport"),
        ResizeObserver: class {
            constructor(private update: () => void) {}
            observe(target: unknown) { assert.equal(target, element); resize = this.update; }
            disconnect() { resize = undefined; }
        },
    }).select(node => ts.isCallExpression(node) && node.expression.getText() === "useLayoutEffect" && node.arguments[0]?.getText().includes("new ResizeObserver")));
    render(false);
    assert.deepEqual(sizes, []);
    render(true);
    assert.deepEqual(sizes, [{ width: 1440, height: 896 }]);
    width = 1280;
    resize!();
    assert.deepEqual(sizes.at(-1), { width: 1280, height: 896 });
    hooks.unmount();
    assert.equal(resize, undefined);
});

test("uses the current canvas rect instead of an earlier fallback size", () => {
    assert.deepEqual(
        getCanvasViewportSize(
            {
                getBoundingClientRect: () => ({ width: 1920, height: 864 }),
            } as HTMLElement,
            { width: 1200, height: 720 },
        ),
        { width: 1920, height: 864 },
    );
});

test("keeps the fallback while the canvas has not been laid out", () => {
    assert.deepEqual(
        getCanvasViewportSize(
            {
                getBoundingClientRect: () => ({ width: 0, height: 0 }),
            } as HTMLElement,
            { width: 1200, height: 720 },
        ),
        { width: 1200, height: 720 },
    );
});
