import assert from "node:assert/strict";
import test from "node:test";
import { Download } from "lucide-react";
import { hookHarness, sourceModule } from "@/test-utils/source-component";
import { actionsAt, runCanvasAction, type CanvasAction, type useCanvasActions } from "./canvas-actions";
import { editorActions } from "./editor-actions";

test("a retained menu item resolves the original ID against current data, visibility, lease and pending work", () => {
    const h = hookHarness();
    const { useCanvasActions: useActions } = sourceModule<{ useCanvasActions: typeof useCanvasActions }>(
        new URL("./canvas-actions.ts", import.meta.url),
        { react: { ...h.hooks, useLayoutEffect: h.hooks.useEffect, useCallback: (fn: unknown) => fn } },
    );
    const calls: string[] = [];
    function render(media?: string, changes: Partial<CanvasAction> = {}) {
        return h.render(() => useActions<string>(id => media ? [{
            id: "download", label: "下载", icon: Download, places: ["toolbar", "menu"],
            run: () => { calls.push(id + "/" + media); }, ...changes,
        }] : []));
    }
    const initial = render("old");
    const menu = initial.items("a", "menu")[0]!;
    const toolbar = initial.items("b", "toolbar")[0]!;
    render("replacement");
    assert.equal(menu.onClick(), true);
    assert.equal(toolbar.onClick(), true);
    for (const changes of [{ disabledReason: "只读" }, { loading: true }, { visible: false }]) {
        render("replacement", changes);
        assert.equal(menu.onClick(), false);
        assert.equal(toolbar.onClick(), false);
    }
    render("replacement", { places: ["toolbar"] });
    assert.equal(menu.onClick(), false);
    render();
    assert.equal(toolbar.onClick(), false);
    assert.deepEqual(calls, ["a/replacement", "b/replacement"]);
    h.unmount();
});

test("header, dock and shortcuts apply the same edit lease, selection and history rules", () => {
    const calls: string[] = [];
    function actions(readOnly: boolean, selectedCount: number) {
        const record = (id: string) => () => { calls.push(id); };
        const noop = () => {};
        return editorActions({
            readOnly, selectedCount, homeLabel: "返回", home: record("home"), deselect: noop,
            canUndo: true, canRedo: false, undo: record("undo"), redo: record("redo"),
            addText: noop, addImage: noop, addVideo: noop, addConfig: noop, upload: noop, clear: noop,
            deleteSelection: record("delete"), escape: noop, save: record("save"),
            clipboard: "internal", copy: () => true, paste: () => true,
        });
    }
    const editable = actions(false, 1);
    const locked = actions(true, 1);
    for (const place of ["header", "history", "shortcut"] as const) {
        assert.equal(runCanvasAction(editable, place, "undo"), true);
        assert.equal(runCanvasAction(editable, place, "redo"), false);
        assert.equal(runCanvasAction(locked, place, "undo"), false);
    }
    for (const place of ["remove", "shortcut"] as const) {
        assert.equal(runCanvasAction(editable, place, "delete"), true);
        assert.equal(runCanvasAction(actions(false, 0), place, "delete"), false);
        assert.equal(runCanvasAction(locked, place, "delete"), false);
    }
    assert.equal(actionsAt(actions(false, 0), "remove").some(action => action.id === "delete"), false);
    for (const id of ["save", "copy", "paste"] as const) assert.equal(runCanvasAction(locked, "shortcut", id), false);
    assert.equal(runCanvasAction(locked, "navigation", "home"), true);
    assert.deepEqual(calls, ["undo", "undo", "undo", "delete", "delete", "home"]);
});
