import test from "node:test";
import assert from "node:assert/strict";
import { applyCanvasVideoMuteResult, restoreCanvasVideoMuteMarkers, sameCanvasHistoryNodes } from "./use-canvas-video-mute";
import { buildNodeGenerationInputs } from "../components/canvas-node-generation";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { replaceNodeWithUploadedVideo } from "../utils/canvas-generation-utils";

const original: CanvasNodeData = {
    id: "video",
    type: CanvasNodeType.Video,
    title: "原视频",
    position: { x: 10, y: 20 },
    width: 200,
    height: 120,
    metadata: { mediaId: "original", duration: 3, videoTaskId: "old-generation" },
};
const pending: CanvasNodeData = { ...original, metadata: { ...original.metadata, videoMuteRequestId: "mute-request" } };
const output = { mediaId: "quiet", width: 320, height: 180, duration: 3, bytes: 900 };

test("the muted file becomes the only supplied reference and its origin stays recoverable", () => {
    const muted = applyCanvasVideoMuteResult(pending, output);
    assert.equal(muted.id, original.id);
    assert.equal(muted.position, original.position);
    assert.equal(muted.metadata?.videoTaskId, undefined);
    assert.equal(muted.metadata?.videoMuteRequestId, undefined);
    assert.equal(muted.metadata?.videoOriginalMediaId, "original");
    assert.equal(muted.metadata?.videoMutedMediaId, "quiet");
    assert.equal(muted.metadata?.videoHasAudio, false);
    const refs = buildNodeGenerationInputs("generate", [muted], [{ id: "wire", fromNodeId: muted.id, toNodeId: "generate" }]);
    assert.equal(refs[0]?.video?.mediaId, "quiet");
    const replacement = replaceNodeWithUploadedVideo(muted, original.title, { mediaId: "replacement" });
    assert.equal(replacement.metadata?.videoOriginalMediaId, undefined);
    assert.equal(replacement.metadata?.videoMutedMediaId, undefined);
    assert.equal(replacement.metadata?.videoHasAudio, undefined);
});

test("undo never revives a completed mute request and an already-silent file needs no new media", () => {
    assert.equal(sameCanvasHistoryNodes([original], [pending]), true);
    assert.equal(restoreCanvasVideoMuteMarkers([original], [pending])[0]?.metadata?.videoMuteRequestId, "mute-request");
    const quiet = applyCanvasVideoMuteResult(pending, output);
    assert.equal(restoreCanvasVideoMuteMarkers([pending], [quiet])[0]?.metadata?.videoMuteRequestId, undefined);
    const alreadyQuiet = applyCanvasVideoMuteResult(pending, { ...output, mediaId: "original" });
    assert.equal(alreadyQuiet.metadata?.mediaId, "original");
    assert.equal(alreadyQuiet.metadata?.videoHasAudio, false);
    assert.equal(alreadyQuiet.metadata?.videoOriginalMediaId, undefined);
});
