import assert from "node:assert/strict";
import test from "node:test";

import { cropAspectPresets, fitCropAspect, imageCropPixels, moveImageCrop, resizeImageCrop } from "./canvas-image-crop";

const crop = { x: 0.12, y: 0.12, width: 0.76, height: 0.76 };

test("presets fit and export exact pixel proportions on a landscape or portrait source", () => {
    for (const image of [{ width: 2048, height: 671 }, { width: 671, height: 2048 }]) {
        for (const aspect of cropAspectPresets) {
            const selected = fitCropAspect(crop, aspect.width * image.height / (aspect.height * image.width));
            const result = imageCropPixels(selected, image, aspect);
            assert.equal(result.width * aspect.height, result.height * aspect.width);
            assert.ok(result.x >= 0 && result.y >= 0 && result.x + result.width <= image.width && result.y + result.height <= image.height);
        }
    }
});

test("moving and dragging a locked crop keep its aspect ratio and respect image edges", () => {
    const chosen = fitCropAspect(crop, 9 / 16);
    const moved = moveImageCrop(chosen, -1, 1);
    assert.equal(moved.x, 0);
    assert.ok(Math.abs(moved.y + moved.height - 1) < 1e-9);
    const resized = resizeImageCrop(chosen, 1, 1, "se", 9 / 16);
    assert.equal(resized.x, chosen.x);
    assert.equal(resized.y, chosen.y);
    assert.ok(Math.abs(resized.width / resized.height - 9 / 16) < 1e-9);
    assert.ok(resized.x + resized.width <= 1 + 1e-9 && resized.y + resized.height <= 1 + 1e-9);
});

test("free crop resizing independently adjusts one side", () => {
    const chosen = resizeImageCrop(crop, -0.05, 0.25, "e");
    assert.equal(chosen.height, crop.height);
    assert.equal(chosen.width, crop.width - 0.05);
    assert.equal(chosen.x, crop.x);
});
