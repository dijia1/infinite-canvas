import assert from "node:assert/strict";
import test from "node:test";

import { canvasGraphMediaRefreshDelay } from "./shared-canvas";
import type { VideoMediaAccess } from "./video-media";

const signed = (expiresAt: string): VideoMediaAccess => ({
    expiresAt, mediaId: "media", url: "https://oss.example/media", contentType: "image/png", bytes: 42, width: 2, height: 3, duration: 0,
});

test("shared canvas renews the earliest signed media before expiration", () => {
    const updatedAt = Date.parse("2026-12-02T00:00:00Z");
    const items = new Map([
        ["local", signed("0001-01-01T00:00:00Z")],
        ["long", signed("2026-12-02T00:15:00Z")],
        ["short", signed("2026-12-02T00:02:00Z")],
    ]);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt, updatedAt), 60_000);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt, updatedAt + 20_000), 40_000);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt, updatedAt + 125_000), 5_000);
    assert.equal(canvasGraphMediaRefreshDelay(new Map([["local", items.get("local")!]]), updatedAt, updatedAt), false);
});
