import assert from "node:assert/strict";
import test from "node:test";

import { materialSource, materialSources } from "./material-panel.ts";

test("the current canvas is first and is only offered when registered", () => {
    assert.equal(materialSource("canvas", true), "canvas");
    assert.deepEqual(materialSources(true).map(item => item.label), ["当前画布", "我的素材", "公共素材"]);
    assert.equal(materialSource("canvas", false), "private");
    assert.deepEqual(materialSources(false).map(item => item.label), ["我的素材", "公共素材"]);
});

test("personal and public tabs remain available after losing canvas access", () => {
    for (const source of ["private", "public"] as const) {
        assert.equal(materialSource(source, true), source);
        assert.equal(materialSource(source, false), source);
    }
});
