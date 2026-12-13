import assert from "node:assert/strict";
import test from "node:test";

import { folderBreadcrumbs, folderChildren, materialThumbnailGridClass } from "./material-folder-ui.tsx";

test("folder grids show only immediate children and breadcrumbs preserve the entire path", () => {
    const root = { id: "a", name: "项目" };
    const child = { id: "b", parentId: "a", name: "草稿" };
    const nested = { id: "c", parentId: "b", name: "分镜" };
    const folders = [nested, child, root];
    assert.deepEqual(folderChildren(folders), [root]);
    assert.deepEqual(folderChildren(folders, root.id), [child]);
    assert.deepEqual(folderBreadcrumbs(folders, nested.id), [root, child, nested]);
});

test("maps every thumbnail stage to the supported grid class", () => {
    assert.deepEqual([0, 1, 2, 3].map(materialThumbnailGridClass), ["grid-cols-6", "grid-cols-4", "grid-cols-3", "grid-cols-2"]);
});
