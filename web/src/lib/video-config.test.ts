import assert from "node:assert/strict";
import test from "node:test";
import { defaultAiConfig, normalizePersistedAiConfig } from "./ai-config";
import { estimateVideoAmount, reconcileVideoConfig, videoDurationOptions, videoResolutionOptions, videoSupportsAudio } from "./video-config";
import type { VideoModelStatus } from "./video-config";
import { flashVideoModel } from "@/test-utils/flash-video";

const status: VideoModelStatus = {
    videoModels: [
        {
            id: "a",
            name: "A",
            type: "video",
            videoRequestSchema: {
                resolutions: [
                    { value: "480p", label: "480p", price: "0.1" },
                    { value: "720p", label: "720p", price: "0.2" },
                ],
                aspectRatios: ["16:9"],
                minDuration: 4,
                maxDuration: 15,
                defaultDuration: 5,
                maxReferenceImages: 9,
                maxReferenceVideos: 3,
                maxReferenceVideoDuration: 15,
                supportsAudio: true,
            },
        },
        {
            id: "b",
            name: "B",
            type: "video",
            videoRequestSchema: {
                resolutions: [
                    { value: "1080p", label: "1080p", price: "0.5" },
                    { value: "720p", label: "720p", price: "0.4" },
                ],
                aspectRatios: ["9:16"],
                minDuration: 5,
                maxDuration: 15,
                defaultDuration: 5,
                maxReferenceImages: 9,
                maxReferenceVideos: 0,
                maxReferenceVideoDuration: 0,
                supportsAudio: false,
            },
        },
    ],
};

test("HappyWan estimate adds each reference clip, including repeated and fractional clips", () => {
    assert.deepEqual(estimateVideoAmount("0.5", 10, []), { amount: 5, total: 5, referenceSeconds: 0 });
    assert.deepEqual(estimateVideoAmount("0.5", 10, [2.5, 3, 2.5]), { amount: 9, total: 9, referenceSeconds: 8 });
    assert.equal(estimateVideoAmount("0.5", 10, [3, undefined]), undefined);
    assert.equal(estimateVideoAmount("", 10, []), undefined);
});

test("video resolution initializes from administrator order and removes invalid legacy values", () => {
    for (const vquality of [null, "", "720", "removed"]) {
        assert.equal(reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "a", vquality }, status).vquality, "480p");
    }
    assert.equal(reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "a", vquality: "720p" }, status).vquality, "720p");
});
test("switching models resets even a shared valid choice and uses matching price", () => {
    const next = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "b", vquality: "720p", videoSize: "16:9", videoSeconds: "4", generateAudio: "true" }, status, true);
    assert.equal(next.vquality, "1080p");
    assert.equal(next.videoSize, "9:16");
    assert.equal(next.videoSeconds, "5");
    assert.equal(next.generateAudio, "false");
    assert.equal(status.videoModels![1].videoRequestSchema?.resolutions.find((r) => r.value === next.vquality)?.price, "0.5");
});
test("loading preserves saved state; loaded empty options become persisted null", () => {
    const config = { ...defaultAiConfig, videoProviderId: "a", vquality: "720" };
    assert.equal(reconcileVideoConfig(config, null), config);
    assert.equal(reconcileVideoConfig(config, status).vquality, "480p");
    const next = reconcileVideoConfig(config, { videoModels: [] });
    assert.equal(next.vquality, null);
    assert.equal(normalizePersistedAiConfig(JSON.parse(JSON.stringify(next))).vquality, null);
    assert.equal(reconcileVideoConfig(next, { videoModels: [] }), next);
});

test("MiniMax H3 capability drives duration choices and hides audio", () => {
    const schema = status.videoModels![1].videoRequestSchema;
    assert.deepEqual(
        videoDurationOptions(schema).map((option) => option.value),
        ["5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"],
    );
    assert.equal(videoSupportsAudio(schema), false);
    assert.equal(videoSupportsAudio(undefined), true);
});

test("draft selection locks 480p and leaving a capable model clears draft mode", () => {
    const capable = {
        ...status.videoModels![0]!,
        videoRequestSchema: {
            ...status.videoModels![0]!.videoRequestSchema!,
            supportsDraft: true,
            resolutions: [
                { value: "720p", label: "720p", price: "1.4" },
                { value: "480p", label: "480p", price: "0.77" },
                { value: "1080p", label: "1080p", price: "4.2" },
            ],
        },
    };
    const next = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: capable.id, videoMode: "draft", vquality: "720p" }, { videoModels: [capable] });
    assert.equal(next.vquality, "480p");
    assert.equal(next.videoMode, "draft");
    const oldModel = { ...capable, videoRequestSchema: { ...capable.videoRequestSchema, supportsDraft: false } };
    assert.equal(reconcileVideoConfig(next, { videoModels: [oldModel] }).videoMode, undefined);
});

test("Flash drops draft identity and unsupported resolution, defaults to five seconds and keeps adaptive", () => {
    for (const videoMode of ["draft", "final", undefined] as const) {
        const next = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "flash", videoMode, sourceDraftTaskId: "stale-sample", vquality: "1080p", videoSeconds: "-1", videoSize: "2:1" }, { videoModels: [flashVideoModel] });
        assert.equal(next.videoMode, undefined);
        assert.equal(next.sourceDraftTaskId, undefined);
        assert.equal(next.vquality, "480p");
        assert.equal(next.videoSize, "16:9");
        assert.equal(next.videoSeconds, "5");
    }
    const next = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "flash", vquality: "720p", videoSize: "adaptive", videoSeconds: "30", generateAudio: "true" }, { videoModels: [flashVideoModel] });
    assert.equal(next.videoSize, "adaptive");
    assert.equal(next.videoSeconds, "30");
    assert.equal(next.vquality, "720p");
    assert.equal(next.generateAudio, "true");
    const reversed = { ...flashVideoModel, videoRequestSchema: { ...flashVideoModel.videoRequestSchema!, resolutions: [...flashVideoModel.videoRequestSchema!.resolutions].reverse(), aspectRatios: [...flashVideoModel.videoRequestSchema!.aspectRatios].reverse() } };
    const defaults = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "flash" }, { videoModels: [reversed] }, true);
    assert.equal(defaults.vquality, "480p");
    assert.equal(defaults.videoSize, "16:9");
});

test("MAGI-2 defaults to 1080p with output audio and preserves a saved mute choice", () => {
    const schema = {
        resolutions: [{ value: "1080p", label: "1080p", price: "0.56" }],
        aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        defaultResolution: "1080p", defaultAspectRatio: "16:9",
        minDuration: 4, maxDuration: 30, defaultDuration: 5,
        maxReferenceImages: 10, maxReferenceVideos: 5, maxReferenceVideoDuration: 0,
        supportsAudio: true, defaultGenerateAudio: true,
    };
    const models = { videoModels: [{ id: "magi-2", name: "MAGI-2", type: "maizi-video-magi-2", videoRequestSchema: schema }] };
    const selected = reconcileVideoConfig({ ...defaultAiConfig, videoProviderId: "magi-2", vquality: "480p", videoSize: "adaptive", videoMode: "draft" }, models, true);
    assert.equal(selected.vquality, "1080p");
    assert.equal(selected.videoSize, "16:9");
    assert.equal(selected.videoSeconds, "5");
    assert.equal(selected.videoMode, undefined);
    assert.equal(selected.generateAudio, "true");
    assert.equal(reconcileVideoConfig(defaultAiConfig, models).generateAudio, "true");
    assert.equal(reconcileVideoConfig({ ...selected, generateAudio: "false" }, models).generateAudio, "false");
    const switched = reconcileVideoConfig({ ...selected, videoProviderId: "flash" }, { videoModels: [flashVideoModel] }, true);
    assert.equal(switched.generateAudio, "false");
    assert.deepEqual(videoDurationOptions(schema).map(({ value }) => value), Array.from({ length: 27 }, (_, index) => String(index + 4)));
});

test("APIMart reserves 1080p for formal generation while Maizi can keep it in ordinary mode", () => {
    const schema = {
        supportsDraft: true, finalOnlyResolution: "1080p", defaultResolution: "720p",
        resolutions: ["480p", "720p", "1080p"].map(value => ({ value, label: value, price: "1" })),
        aspectRatios: ["9:16"], minDuration: 4, maxDuration: 30, defaultDuration: 5,
        maxReferenceImages: 30, maxReferenceVideos: 10, maxReferenceVideoDuration: 30,
    };
    assert.deepEqual(videoResolutionOptions(schema).map(v => v.value), ["480p", "720p"]);
    assert.deepEqual(videoResolutionOptions(schema, "draft").map(v => v.value), ["480p"]);
    assert.deepEqual(videoResolutionOptions(schema, "final").map(v => v.value), ["1080p"]);
    assert.deepEqual(videoResolutionOptions({ ...schema, finalOnlyResolution: undefined }).map(v => v.value), ["480p", "720p", "1080p"]);
});
