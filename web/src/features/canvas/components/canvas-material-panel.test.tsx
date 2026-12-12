import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { renderToStaticMarkup } from "react-dom/server";
import { canvasMaterialsKey, type CanvasMaterial } from "@/services/api/shared-canvas";
import { CanvasMaterialPanel } from "./canvas-material-panel";
import { MaterialCard } from "./material-card";

test("each canvas image and video has an unchecked checkbox outside the preview button", () => {
    const client = new QueryClient();
    const scope = { ownerUid: "owner", projectId: "canvas" };
    const common = {
        source: "upload", createdAt: "2026-12-12T00:00:00Z", width: 320, height: 180,
        bytes: 100, referenced: true, canRemove: false,
    } as const;
    client.setQueryData<CanvasMaterial[]>(canvasMaterialsKey(scope), [
        { ...common, id: "image", mediaId: "image", contentType: "image/png", duration: 0, title: "风景", filename: "image.png", favorited: true, uploader: "同名", uploadedByMe: true },
        { ...common, id: "video", mediaId: "video", contentType: "video/mp4", duration: 6, title: "", filename: "movie.mp4", uploader: "同名" },
    ]);
    const html = renderToStaticMarkup(
        <QueryClientProvider client={client}>
            <App><CanvasMaterialPanel scope={scope} open referencedIDs={new Set()} onClose={() => {}} onLocate={() => {}} /></App>
        </QueryClientProvider>,
    );
    const checkboxes = html.match(/<input\b[^>]*type="checkbox"[^>]*>/g) ?? [];
    assert.equal(checkboxes.length, 2);
    for (const name of ["风景", "movie.mp4"]) {
        assert.ok(html.includes(`aria-label="预览 ${name}"`));
        assert.ok(checkboxes.some(input => input.includes(`aria-label="选择 ${name}"`) && !input.includes("checked=")));
    }
    for (const button of html.match(/<button\b[\s\S]*?<\/button>/g) ?? []) assert.doesNotMatch(button, /type="checkbox"/);
    assert.equal(html.match(/material-checkbox-idle/g)?.length, 2);
    const [image, video] = ["风景", "movie.mp4"].map(name =>
        (html.match(/<button\b[\s\S]*?<\/button>/g) ?? []).find(button => button.includes(`aria-label="预览 ${name}"`))!);
    assert.match(image, /已收藏/);
    assert.doesNotMatch(image, /同名/);
    assert.match(video, /同名/);
    assert.match(video, /0:06/);
});

test("one selected material reveals every checkbox, except on non-selectable cards", () => {
    const selection = { selected: new Set(["a"]), toggle: () => {} };
    const html = renderToStaticMarkup(<>
        {["a", "b", "pending"].map(id => <MaterialCard key={id} id={id} title={id} selection={id === "pending" ? undefined : selection} onPreview={() => {}}>{id}</MaterialCard>)}
    </>);
    assert.doesNotMatch(html, /material-checkbox-idle|选择 pending|data-material-card="pending"/);
    assert.equal(html.match(/type="checkbox"/g)?.length, 2);
    assert.equal(html.match(/checked=""/g)?.length, 1);
    assert.match(html, /aria-label="选择 a"[^>]*checked=""/);
});
