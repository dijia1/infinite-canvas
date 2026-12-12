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
function cards(currentSystemSource?: string, currentFolderId?: string, keyword = "") {
    const filter = sourceBehavior(source, { privateMediaSource }).named("filterPrivateMaterials");
    return filter(assets, currentSystemSource, currentFolderId, keyword).map((item: { id: string }) => item.id);
}

test("AI image and video categories are separate and retain moved assets", () => {
    assert.deepEqual(cards("generated_image"), ["generated-image"]);
    assert.deepEqual(cards("generated_video"), ["generated-video"]);
    assert.deepEqual(cards("upload"), ["upload-image", "upload-video"]);
});

test("folder and keyword filters apply to both media types", () => {
    assert.deepEqual(cards(undefined, "folder"), ["generated-video"]);
    assert.deepEqual(cards("generated_video", undefined, "missing"), []);
});

test("shared items remain in their category and only filed ones appear in folders", () => {
    const shared = [
        { id: "a", kind: "image", title: "a", metadata: { receivedFromShare: true } },
        { id: "b", kind: "video", title: "b", folderId: "folder", metadata: { receivedFromShare: true } },
    ];
    const filter = sourceBehavior(source, { privateMediaSource }).named("filterPrivateMaterials");
    assert.deepEqual(filter(shared, "shared", undefined, ""), shared);
    assert.deepEqual(filter(shared, "upload", undefined, ""), []);
    assert.deepEqual(filter(shared, undefined, undefined, ""), []);
    assert.deepEqual(filter(shared, undefined, "folder", ""), [shared[1]]);
});
