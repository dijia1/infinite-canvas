import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EditorOccupiedNotice, EditorSyncStatus } from "./editor-sync-status";

test("occupied editors announce read-only status for the correct document", () => {
    for (const subject of ["画布", "流程"] as const) {
        const markup = renderToStaticMarkup(<EditorOccupiedNotice subject={subject} />);
        assert.match(markup, /role="status"/);
        assert.ok(markup.includes(`当前${subject}由另一标签页编辑`));
        assert.match(markup, /只读/);
    }
});

test("saved and saving states use compact accessible icons and version tooltip", () => {
    const saved = renderToStaticMarkup(<EditorSyncStatus kind="saved" label="已保存" detail="流程版本 v73" />);
    assert.match(saved, /text-emerald-500/);
    assert.match(saved, /aria-label="已保存"/);
    assert.match(saved, /title="已保存 · 流程版本 v73"/);
    assert.doesNotMatch(saved, />已保存</);
    assert.match(renderToStaticMarkup(<EditorSyncStatus kind="saving" label="保存中" />), /animate-spin/);
});

test("errors show an actionable label instead of a saved indicator", () => {
    const markup = renderToStaticMarkup(<EditorSyncStatus kind="error" label="保存失败" action={{ label: "重试", onClick: () => {} }} />);
    assert.match(markup, /保存失败/);
    assert.match(markup, /重试/);
    assert.doesNotMatch(markup, /text-emerald-500/);
});
