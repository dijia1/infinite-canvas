import assert from "node:assert/strict";
import test from "node:test";

import { canvasGraphMediaRefreshDelay, refreshGraphMedia } from "@/features/canvas/hooks/use-shared-canvas-media";
import type { VideoMediaAccess } from "./video-media";

const signed = (expiresAt: string): VideoMediaAccess => ({
    expiresAt, mediaId: "media", url: "https://oss.example/media", contentType: "image/png", bytes: 42, width: 2, height: 3, duration: 0,
});

test("shared canvas renews the earliest signed media before expiration", async () => {
    const updatedAt = Date.parse("2026-12-02T00:00:00Z");
    const access = new Map([
        ["local", signed("0001-01-01T00:00:00Z")],
        ["long", signed("2026-12-02T00:15:00Z")],
        ["short", signed("2026-12-02T00:02:00Z")],
    ]);
    const items = await refreshGraphMedia(new Map(), new Set(access.keys()), async () => access, updatedAt);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt), 60_000);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt + 20_000), 40_000);
    assert.equal(canvasGraphMediaRefreshDelay(items, updatedAt + 125_000), 5_000);
    assert.equal(canvasGraphMediaRefreshDelay(new Map([["local", items.get("local")!]]), updatedAt), false);
});

test("shared media keeps fresh entries across moves and requests only additions or expiring IDs", async () => {
    const start = Date.parse("2026-12-02T00:00:00Z");
    const requests: string[][] = [];
    const load = async (ids: string[]) => {
        requests.push(ids);
        return new Map(ids.map(id => [id, signed(id === "short" ? "2026-12-02T00:02:00Z" : "2026-12-02T00:15:00Z")]));
    };
    const first = await refreshGraphMedia(new Map(), new Set(["short", "long"]), load, start);
    const moved = await refreshGraphMedia(first, new Set(["long", "short"]), load, start + 1000);
    assert.equal(moved.get("long"), first.get("long"));
    const added = await refreshGraphMedia(moved, new Set(["short", "new"]), load, start + 30_000);
    assert.equal(added.has("long"), false);
    assert.equal(canvasGraphMediaRefreshDelay(added, start + 30_000), 30_000);
    const renewed = await refreshGraphMedia(added, new Set(["short", "new"]), load, start + 60_000);
    assert.notEqual(renewed.get("short"), first.get("short"));
    assert.equal(renewed.get("new"), added.get("new"));
    assert.equal((await refreshGraphMedia(renewed, new Set(), load)).size, 0);
    assert.deepEqual(requests, [["short", "long"], ["new"], ["short"]]);
});

test("shared media does not keep expired URLs omitted from a response or discard good entries after a failed fetch", async () => {
    const now = Date.parse("2026-12-02T00:00:00Z");
    const ids = new Set(["short", "long"]);
    const first = await refreshGraphMedia(new Map(), ids, async () => new Map([
        ["short", signed("2026-12-02T00:02:00Z")], ["long", signed("2026-12-02T00:15:00Z")],
    ]), now);
    await assert.rejects(refreshGraphMedia(first, ids, async () => { throw new Error("offline"); }, now + 140_000), /offline/);
    const result = await refreshGraphMedia(first, ids, async () => new Map(), now + 140_000);
    assert.equal(result.get("short"), undefined);
    assert.equal(result.get("long"), first.get("long"));
});
