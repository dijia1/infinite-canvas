import assert from "node:assert/strict";
import test from "node:test";

import { hookHarness, sourceModule } from "@/test-utils/source-component";
import type { useCanvasKeyboard } from "./use-canvas-keyboard";

test("canvas receives native clipboard events and leaves text selection and editors to the browser", () => {
    const h = hookHarness();
    let selection = false;
    const editable = {};
    const document = { querySelector: () => null, activeElement: null as object | null };
    const window = Object.assign(new EventTarget(), { getSelection: () => ({ isCollapsed: !selection }) });
    const { useCanvasKeyboard: useKeyboard } = sourceModule<{ useCanvasKeyboard: typeof useCanvasKeyboard }>(new URL("./use-canvas-keyboard.ts", import.meta.url),
        { react: { ...h.hooks, useLayoutEffect: h.hooks.useEffect }, "@/lib/editable-target": { isEditableTarget: (target: unknown) => target === editable, isClipboardEditor: (target: unknown) => target === editable } },
        { document, window, HTMLSelectElement: class HTMLSelectElement {} },
    );
    const calls: string[] = [];
    const render = (readOnly = false) => h.render(() => useKeyboard({
        clipboard: "native",
        execute: (id) => { if (readOnly) return false; calls.push(id); return true; },
    }));
    const send = (type: string, attrs: object = {}) => {
        const event = Object.assign(new Event(type, { cancelable: true }), attrs);
        window.dispatchEvent(event);
        return event.defaultPrevented;
    };
    render();
    for (const key of ["c", "v"]) {
        assert.equal(send("keydown", { key, metaKey: true }), false);
        assert.equal(send(key === "c" ? "copy" : "paste", { clipboardData: {} }), true);
        send("keyup", { key });
    }
    assert.deepEqual(calls, ["copy", "paste"]);
    for (const key of ["c", "v"]) {
        send("keydown", { key, ctrlKey: true });
        send("keyup", { key });
    }
    assert.deepEqual(calls.splice(0), ["copy", "paste", "copy", "paste"]);
    send("keydown", { key: "v", ctrlKey: true });
    send("blur");
    send("keyup", { key: "v" });
    document.activeElement = editable;
    assert.equal(send("copy", { clipboardData: {} }), false);
    assert.equal(send("paste", { clipboardData: {} }), false);
    document.activeElement = null;
    selection = true;
    assert.equal(send("copy", { clipboardData: {} }), false);
    assert.equal(send("paste", { clipboardData: {} }), false);
    selection = false;
    send("keydown", { key: "v", ctrlKey: true });
    const drawerPaste = Object.assign(new Event("paste", { cancelable: true }), { clipboardData: {} });
    drawerPaste.preventDefault();
    window.dispatchEvent(drawerPaste);
    send("keyup", { key: "v" });
    send("keydown", { key: "v", ctrlKey: true });
    render(true);
    send("keyup", { key: "v" });
    assert.equal(send("paste", { clipboardData: {} }), false);
    h.unmount();
    assert.deepEqual(calls, []);
});

test("canvas clipboard skips text editors but works with sliders, switches and closed model pickers", () => {
    const h = hookHarness();
    class HTMLInputElement {
        constructor(readonly type: string, readonly readOnly = false, readonly expanded = false, readonly value = "") {}
        getAttribute(name: string) {
            if (name === "role") return this.type === "search" ? "combobox" : null;
            if (name === "aria-expanded") return String(this.expanded);
            return null;
        }
    }
    const globals = { HTMLInputElement, HTMLTextAreaElement: class {}, HTMLSelectElement: class {}, HTMLElement: class {} };
    const inputs = sourceModule(new URL("../../lib/editable-target.ts", import.meta.url), {}, globals);
    const document = { querySelector: () => null, activeElement: null as object | null };
    const window = Object.assign(new EventTarget(), { getSelection: () => ({ isCollapsed: true }) });
    const { useCanvasKeyboard: useKeyboard } = sourceModule<{ useCanvasKeyboard: typeof useCanvasKeyboard }>(
        new URL("./use-canvas-keyboard.ts", import.meta.url),
        { react: { ...h.hooks, useLayoutEffect: h.hooks.useEffect }, "@/lib/editable-target": inputs },
        { document, window, ...globals },
    );
    const calls: string[] = [];
    h.render(() => useKeyboard({ clipboard: "native", execute: id => { calls.push(id); return true; } }));
    const press = (type: string, key: string) => window.dispatchEvent(Object.assign(new Event(type), { key, ctrlKey: true }));
    const clipboard = () => {
        press("keydown", "c");
        window.dispatchEvent(new Event("copy"));
        press("keyup", "c");
        press("keydown", "v");
        press("keyup", "v"); // browser supplied no paste event
        press("keydown", "Delete");
        return calls.splice(0);
    };
    for (const input of [new HTMLInputElement("range"), new HTMLInputElement("radio"), new HTMLInputElement("checkbox"), new HTMLInputElement("search", true)]) {
        document.activeElement = input;
        assert.deepEqual(clipboard(), ["copy", "paste"]);
    }
    for (const editor of [new HTMLInputElement("text"), new HTMLInputElement("search"), new HTMLInputElement("search", true, true),
        new HTMLInputElement("search", true, false, "selected"), new globals.HTMLTextAreaElement(), new globals.HTMLSelectElement()]) {
        document.activeElement = editor;
        assert.deepEqual(clipboard(), []);
    }
    h.unmount();
});

test("workflow shortcuts ignore IME, active dialogs, repeats and gestures but allow Escape to finish a gesture", () => {
    const h = hookHarness();
    const window = Object.assign(new EventTarget(), { getSelection: () => ({ isCollapsed: true }) });
    let dialog = false;
    const document = { activeElement: null, querySelector: () => dialog ? {} : null };
    const { useCanvasKeyboard: useKeyboard } = sourceModule<{ useCanvasKeyboard: typeof useCanvasKeyboard }>(
        new URL("./use-canvas-keyboard.ts", import.meta.url),
        { react: { ...h.hooks, useLayoutEffect: h.hooks.useEffect }, "@/lib/editable-target": { isEditableTarget: () => false } },
        { document, window, HTMLSelectElement: class HTMLSelectElement {} },
    );
    const calls: string[] = [];
    const render = (blocked: boolean) => h.render(() => useKeyboard({
        clipboard: "internal", blocked, execute: id => { calls.push(id); return id !== "paste"; },
    }));
    const press = (key: string, attrs: object = {}) => {
        const event = Object.assign(new Event("keydown", { cancelable: true }), { key }, attrs);
        window.dispatchEvent(event);
        return event.defaultPrevented;
    };
    render(false);
    for (const key of ["c", "z", "y", "s"]) assert.equal(press(key, { ctrlKey: true }), true);
    assert.equal(press("Z", { metaKey: true, shiftKey: true }), true);
    assert.equal(press("v", { metaKey: true }), false);
    window.dispatchEvent(Object.assign(new Event("paste"), { clipboardData: {} }));
    assert.equal(press("Delete", { repeat: true }), false);
    assert.equal(press("Backspace", { isComposing: true }), false);
    assert.equal(press("z", { ctrlKey: true, altKey: true }), false);
    dialog = true;
    assert.equal(press("Delete"), false);
    assert.equal(press("Escape"), false);
    dialog = false;
    render(true);
    assert.equal(press("Backspace"), false);
    assert.equal(press("Escape"), true);
    h.unmount();
    assert.equal(press("Delete"), false);
    assert.deepEqual(calls, ["copy", "undo", "redo", "save", "redo", "paste", "escape"]);
});
