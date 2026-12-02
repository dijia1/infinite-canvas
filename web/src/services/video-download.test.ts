import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { deferred } from "@/test-utils/source-component";
import { createVideoDownloadQueue, downloadVideo } from "./video-download";

function captureBrowserDownloads(t: TestContext) {
    const get = axios.get;
    const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
    const timer = globalThis.setTimeout;
    const frames: HTMLIFrameElement[] = [];
    Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
            createElement: (tag: string) => {
                assert.equal(tag, "iframe");
                return { hidden: false, title: "", src: "", remove() {} };
            },
            body: { appendChild: (frame: HTMLIFrameElement) => frames.push(frame) },
        },
    });
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => args[1] === 120_000 ? 0 : timer(...args)) as unknown as typeof setTimeout;
    t.after(() => {
        axios.get = get;
        globalThis.setTimeout = timer;
        if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
        else Reflect.deleteProperty(globalThis, "document");
    });
    return frames;
}

test("remote download uses an attachment request and hidden iframe without fetching video bytes", async (t) => {
    const frames = captureBrowserDownloads(t);
    axios.get = (async (_url, config) => {
        assert.deepEqual(config?.params, { download: "1", filename: "canvas-video-v.mp4" });
        return { data: { code: 0, data: { url: "https://oss.example/download" } } };
    }) as typeof axios.get;
    await downloadVideo("media", undefined, "canvas-video-v.mp4");
    assert.equal(frames[0]?.src, "https://oss.example/download");
    assert.equal(frames[0]?.hidden, true);
    axios.get = (async () => ({ data: { code: 1, msg: "无权访问" } })) as typeof axios.get;
    await assert.rejects(downloadVideo("media", undefined, "video.mp4"), /无权访问/);
    assert.equal(frames.length, 1);
});

test("video batch snapshots current versions, requests attachments in order and retries only failures", async (t) => {
    const frames = captureBrowserDownloads(t);
    const requests: string[] = [];
    const gate = deferred<void>();
    let denied = true;
    axios.get = (async (url, config) => {
        const id = url.split("/").at(-2)!;
        requests.push(id);
        assert.deepEqual(config?.params, { download: "1", filename: `${id}.mp4` });
        assert.ok(config?.signal);
        if (id === "muted") await gate.promise;
        if (id === "original" && denied) return { data: { code: 1, msg: "无权访问" } };
        return { data: { code: 0, data: { url: `https://oss.example/${id}` } } };
    }) as typeof axios.get;
    const targets = ["muted", "original", "clip"].map(mediaId => ({ mediaId, filename: `${mediaId}.mp4` }));
    const queue = createVideoDownloadQueue();
    const done = queue.start(targets, 1);
    assert.deepEqual(requests, ["muted"]);
    targets[1]!.mediaId = "replacement";
    assert.equal(await queue.start(targets), false);
    gate.resolve();
    await done;
    assert.deepEqual(requests, ["muted", "original", "clip"]);
    assert.deepEqual(frames.map(frame => frame.src), ["https://oss.example/muted", "https://oss.example/clip"]);
    assert.deepEqual(queue.getSnapshot(), {
        phase: "completed", total: 3, processed: 3, issued: 2, failed: 1, skipped: 1,
        currentFilename: undefined, error: "original.mp4：无权访问",
    });
    denied = false;
    assert.equal(await queue.retry(), true);
    assert.deepEqual(requests, ["muted", "original", "clip", "original"]);
    assert.deepEqual(frames.map(frame => frame.src), ["https://oss.example/muted", "https://oss.example/clip", "https://oss.example/original"]);
    assert.equal(queue.getSnapshot()?.failed, 0);
});

test("cancelling a video batch aborts the in-flight attachment request and stops new downloads", async (t) => {
    const frames = captureBrowserDownloads(t);
    const gate = deferred<void>();
    const requests: string[] = [];
    let signal: AbortSignal | undefined;
    axios.get = (async (url, config) => {
        requests.push(url);
        signal = config?.signal as AbortSignal;
        await gate.promise;
        return { data: { code: 0, data: { url: "https://oss.example/download" } } };
    }) as typeof axios.get;
    const queue = createVideoDownloadQueue();
    const done = queue.start([{ mediaId: "first", filename: "first.mp4" }, { mediaId: "second", filename: "second.mp4" }]);
    queue.cancel();
    assert.equal(signal?.aborted, true);
    gate.resolve();
    await done;
    assert.equal(requests.length, 1);
    assert.equal(frames.length, 0);
    assert.equal(queue.getSnapshot()?.phase, "cancelled");
    assert.equal(queue.getSnapshot()?.issued, 0);
});
