import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { renderToStaticMarkup } from "react-dom/server";
import { canvasMaterialsKey, type CanvasMaterial } from "@/services/api/shared-canvas";
import { CanvasMaterialPanel } from "./canvas-material-panel";

test("each canvas image and video has an unchecked checkbox outside the preview button", () => {
    const client = new QueryClient();
    const scope = { ownerUid: "owner", projectId: "canvas" };
    const common = {
        source: "upload", createdAt: "2026-12-12T00:00:00Z", width: 320, height: 180,
        bytes: 100, referenced: true, canRemove: false,
    } as const;
    client.setQueryData<CanvasMaterial[]>(canvasMaterialsKey(scope), [
        { ...common, id: "image", mediaId: "image", contentType: "image/png", duration: 0, title: "风景", filename: "image.png", favorited: true },
        { ...common, id: "video", mediaId: "video", contentType: "video/mp4", duration: 6, title: "", filename: "movie.mp4" },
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
});
