import assert from "node:assert/strict";
import test from "node:test";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "../types";
import { CANVAS_NODE_CLIPBOARD_TYPE, type CanvasClipboardGraph } from "../utils/canvas-node-clipboard";
import { createCanvasClipboardEditing, createCanvasNode, createCanvasNodeEditing, type CanvasNodeInsertion } from "./canvas-node-editing";

const center = { x: 70, y: 160 };

function image(id: string, metadata: CanvasNodeMetadata = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title: id, position: { x: 10, y: 20 }, width: 100, height: 60, metadata };
}

function nodeEditor(initialNodes: CanvasNodeData[], initialConnections: CanvasConnection[] = []) {
    let nodes = initialNodes;
    let connections = initialConnections;
    const inserted: Parameters<CanvasNodeInsertion>[] = [];
    const discarded: string[][] = [];
    const removed: string[][] = [];
    const warnings: string[] = [];
    const editor = createCanvasNodeEditing({
        getNodes: () => nodes,
        getCanvasCenter: () => center,
        createInteractionNode: createCanvasNode,
        insertNode: (...args) => inserted.push(args),
        setNodes: (update) => { nodes = typeof update === "function" ? update(nodes) : update; },
        setConnections: (update) => { connections = typeof update === "function" ? update(connections) : update; },
        discardLocalImageUploads: (items) => discarded.push(items.map((item) => item.id)),
        onNodesRemoved: (ids) => removed.push([...ids]),
        warn: (text) => warnings.push(text),
    });
    return { editor, read: () => ({ nodes, connections }), inserted, discarded, removed, warnings };
}

test("node creation keeps the insertion point and image dialog behavior", () => {
    const { editor, inserted } = nodeEditor([]);
    editor.createNode(CanvasNodeType.Text);
    editor.createNode(CanvasNodeType.Image, { x: 200, y: 100 });
    for (const [[node, options], position] of [[inserted[0], center], [inserted[1], { x: 200, y: 100 }]] as const) {
        assert.deepEqual({ x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 }, position);
        assert.equal(options.openDialog, node.type !== CanvasNodeType.Text);
    }
});

test("deleting a batch child promotes a survivor and deleting its root removes the remaining links", () => {
    const fixture = nodeEditor([
        image("root", { isBatchRoot: true, batchChildIds: ["a", "b"], primaryImageId: "a", content: "a" }),
        image("a", { batchRootId: "root" }),
        image("b", { batchRootId: "root", content: "b", naturalWidth: 80, naturalHeight: 60 }),
        image("outside"),
    ], [
        { id: "a-outside", fromNodeId: "a", toNodeId: "outside" },
        { id: "outside-b", fromNodeId: "outside", toNodeId: "b" },
    ]);
    fixture.editor.deleteNodes(new Set());
    assert.deepEqual(fixture.discarded, []);
    fixture.editor.deleteNodes(new Set(["a"]));
    assert.deepEqual(fixture.read().nodes[0].metadata, {
        isBatchRoot: true, batchChildIds: ["b"], primaryImageId: "b", content: "b", naturalWidth: 80, naturalHeight: 60,
    });
    assert.deepEqual(fixture.read().connections.map((connection) => connection.id), ["outside-b"]);
    fixture.editor.deleteNodes(new Set(["root"]));
    assert.deepEqual(fixture.read().nodes.map((node) => node.id), ["outside"]);
    assert.deepEqual(fixture.read().connections, []);
    assert.deepEqual(fixture.discarded, [["a"], ["root", "b"]]);
    assert.deepEqual(fixture.removed, [["a"], ["root", "b"]]);
});

test("right-click duplication preserves a saved reference and blocks an unfinished image upload", () => {
    const saved = image("ready", { mediaId: "media-1" });
    const { editor, inserted, warnings } = nodeEditor([saved, image("pending", { localUploadState: "verifying", storageKey: "draft" })]);
    editor.duplicateNode("missing");
    editor.duplicateNode("pending");
    editor.duplicateNode("ready");
    assert.equal(warnings.length, 1);
    assert.equal(inserted.length, 1);
    const [[copy, options]] = inserted;
    assert.notEqual(copy.id, saved.id);
    assert.equal(copy.title, "ready Copy");
    assert.deepEqual(copy.position, { x: 46, y: 56 });
    assert.equal(copy.metadata?.mediaId, "media-1");
    assert.equal(options.openDialog, true);
});

function clipboardEditor() {
    const inserted: Parameters<CanvasNodeInsertion>[] = [];
    const pasted: CanvasClipboardGraph[] = [];
    const warnings: string[] = [];
    const graph = { nodes: [image("one", { mediaId: "media-1" })], connections: [], maskResources: {} };
    const options: Parameters<typeof createCanvasClipboardEditing>[0] = {
        memory: { current: null },
        scope: "owner",
        isNodeDragging: false,
        getGraph: () => graph,
        getSelection: () => new Set(["one"]),
        isVideoUploadPending: () => false,
        getCanvasCenter: () => center,
        insertNode: (...args) => inserted.push(args),
        createImageFileNode: async () => assert.fail("clipboard contains no image file"),
        commitPaste: (value) => pasted.push(value),
        message: { success() {}, error(text) { assert.fail(text); }, warning(text) { warnings.push(text); } },
    };
    const content = new Map<string, string>();
    const clipboard = {
        get types() { return [...content.keys()]; },
        getData: (type: string) => content.get(type) ?? "",
        setData: (type: string, value: string) => content.set(type, value),
        items: [],
        files: [],
    } as unknown as DataTransfer;
    return { editor: createCanvasClipboardEditing(options), options, graph, clipboard, content, warnings, inserted, pasted };
}

test("clipboard commands apply one graph and reject another account's clipboard before falling back to text", () => {
    const { editor, options, clipboard, content, warnings, inserted, pasted } = clipboardEditor();
    assert.equal(editor.copy(clipboard), true);
    clipboard.setData("text/plain", " 备用文本 ");
    assert.equal(createCanvasClipboardEditing({ ...options, scope: "other" }).paste(clipboard), true);
    assert.match(warnings[0], /复制时的账号/);
    assert.equal(pasted.length, 0);
    assert.equal(inserted.length, 0);
    assert.equal(editor.paste(clipboard), true);
    assert.equal(pasted.length, 1);
    assert.equal(pasted[0].nodes[0].metadata?.mediaId, "media-1");
    content.delete(CANVAS_NODE_CLIPBOARD_TYPE);
    assert.equal(editor.paste(clipboard), true);
    assert.equal(inserted[0][0].metadata?.content, "备用文本");
    assert.equal(createCanvasClipboardEditing({ ...options, isNodeDragging: true }).paste(clipboard), false);
});

test("a stripped custom format recovers the original snapshot only with its own marker and account", () => {
    const { editor, options, graph, clipboard, content, pasted, inserted, warnings } = clipboardEditor();
    editor.copy(clipboard);
    const marker = clipboard.getData("text/plain");
    assert.ok(marker && !marker.includes("media-1") && !marker.includes("owner"));
    content.delete(CANVAS_NODE_CLIPBOARD_TYPE);
    graph.nodes[0].metadata!.mediaId = "changed";
    options.memory.current!.allowUnmarked = false;
    createCanvasClipboardEditing({ ...options, scope: "another-user" }).paste(clipboard);
    assert.match(warnings[0], /复制时的账号/);
    createCanvasClipboardEditing(options).paste(clipboard);
    editor.paste(clipboard);
    assert.equal(pasted.length, 2);
    assert.equal(pasted[0].nodes[0].metadata?.mediaId, "media-1");
    assert.notEqual(pasted[0].nodes[0].id, pasted[1].nodes[0].id);
    editor.copy(clipboard);
    content.delete(CANVAS_NODE_CLIPBOARD_TYPE);
    content.set("text/plain", marker);
    editor.paste(clipboard);
    assert.equal(pasted.length, 2);
    assert.equal(inserted.length, 0);
    assert.match(warnings.at(-1)!, /重新复制/);
});

test("missing native events and empty data use the local copy until focus or clipboard changes", () => {
    const { editor, options, clipboard, content, pasted, inserted, warnings } = clipboardEditor();
    assert.equal(editor.copy(), true);
    assert.match(warnings[0], /当前页面/);
    editor.paste();
    editor.paste(clipboard);
    assert.equal(pasted.length, 2);
    options.memory.current!.allowUnmarked = false;
    editor.paste();
    editor.paste(clipboard);
    assert.equal(pasted.length, 2);
    editor.copy(clipboard);
    content.clear();
    content.set("text/plain", "外部文本");
    editor.paste(clipboard);
    editor.paste();
    assert.equal(inserted[0][0].metadata?.content, "外部文本");
    assert.equal(pasted.length, 2);
    editor.copy();
    assert.equal(createCanvasClipboardEditing({ ...options, getSelection: () => new Set() }).copy(), false);
    editor.paste();
    assert.equal(pasted.length, 2);
});

test("rejected custom writes keep a marker and an external screenshot takes priority over memory", () => {
    const { editor, options, clipboard, content, pasted, inserted } = clipboardEditor();
    clipboard.setData = (key, value) => {
        if (key === CANVAS_NODE_CLIPBOARD_TYPE) throw new Error("unsupported");
        content.set(key, value);
    };
    editor.copy(clipboard);
    assert.deepEqual(clipboard.types, ["text/plain"]);
    editor.paste(clipboard);
    assert.equal(pasted.length, 1);
    const screenshot = new File(["test"], "shot.png", { type: "image/png" });
    const images: File[] = [];
    options.createImageFileNode = async file => images.push(file);
    content.clear();
    content.set("Files", "");
    Object.assign(clipboard, { files: [screenshot] });
    createCanvasClipboardEditing(options).paste(clipboard);
    editor.paste();
    assert.deepEqual(images, [screenshot]);
    assert.equal(inserted.length, 0);
    assert.equal(pasted.length, 1);
});
