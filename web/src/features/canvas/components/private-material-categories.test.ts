import assert from "node:assert/strict";
import test from "node:test";
import { sourceBehavior } from "@/test-utils/source-behavior";

const source = new URL("./asset-picker-modal.tsx", import.meta.url);
const privateMediaSource = sourceBehavior(source).named("privateMediaSource");
const assets = [
    { id: "upload-image", kind: "image", title: "upload", metadata: { mediaSource: "upload" } },
    { id: "upload-video", kind: "video", title: "upload", metadata: { mediaSource: "upload" } },
    { id: "generated-image", kind: "image", title: "generated", metadata: { mediaSource: "generated" } },
    { id: "generated-video", kind: "video", title: "generated", folderId: "folder", metadata: { mediaSource: "generated" } },
];
function cards(currentSystemSource?: string, currentFolderId?: string) {
    const filter = sourceBehavior(source, { privateMediaSource }).named("filterPrivateMaterials");
    return filter(assets, currentSystemSource, currentFolderId).map((item: { id: string }) => item.id);
}

test("AI image and video categories are separate and retain moved assets", () => {
    assert.deepEqual(cards("generated_image"), ["generated-image"]);
    assert.deepEqual(cards("generated_video"), ["generated-video"]);
    assert.deepEqual(cards("upload"), ["upload-image", "upload-video"]);
});

test("全部 keeps the root separate from the contents of a folder", () => {
    assert.deepEqual(cards(), ["upload-image", "upload-video", "generated-image"]);
    assert.deepEqual(cards(undefined, "folder"), ["generated-video"]);
});

test("shared items remain in their category and only filed ones appear in folders", () => {
    const shared = [
        { id: "a", kind: "image", title: "a", metadata: { receivedFromShare: true } },
        { id: "b", kind: "video", title: "b", folderId: "folder", metadata: { receivedFromShare: true } },
    ];
    const filter = sourceBehavior(source, { privateMediaSource }).named("filterPrivateMaterials");
    assert.deepEqual(filter(shared, "shared"), shared);
    assert.deepEqual(filter(shared, "upload"), []);
    assert.deepEqual(filter(shared), []);
    assert.deepEqual(filter(shared, undefined, "folder"), [shared[1]]);
});
