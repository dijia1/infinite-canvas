import assert from "node:assert/strict";
import test from "node:test";
import { elements, hookHarness, oneElement, sourceModule } from "@/test-utils/source-component";
import { isSelectableMaterial } from "./use-material-library-actions";
import { materialDownloadTarget } from "@/services/material-download";
import type { MediaAsset } from "@/stores/use-asset-store";

const source = new URL("./use-material-library-actions.tsx", import.meta.url);
const items = Array.from({ length: 5 }, (_, id) => ({ id: String(id), title: "图片" + id, mediaId: "media" + id, uploaderUid: "member", createdAt: "" }));

function library() {
    const harness = hookHarness();
    const selected = new Set(items.map(item => item.id));
    const writes: string[] = [];
    const messages: string[] = [];
    const successes: { key: string; content: string }[] = [];
    const batches: string[][] = [];
    const selection = {
        selected, clear: () => selected.clear(),
        deselect(ids: Set<string>) { ids.forEach(id => selected.delete(id)); },
    };
    const { useMaterialLibraryActions: useActions } = sourceModule<typeof import("./use-material-library-actions")>(source, {
        react: harness.hooks,
        antd: { Modal: "modal", App: { useApp: () => ({ message: { success: (notice: typeof successes[number]) => successes.push(notice), error: (text: string) => messages.push(text) } }) } },
        "./use-material-selection": { useMaterialSelection: () => selection },
        "./use-material-download-status": { useMaterialDownloadStatus: () => ({}) },
        "@/services/material-download": { createMaterialDownloadQueue: () => ({}), materialDownloadTarget },
        "../components/material-batch-bar": { MaterialBatchBar: "bar" },
        "../components/material-folder-ui": { MaterialMenuItem: "item", MaterialContextMenu: "menu", folderPath: () => "目标" },
    });
    const options = {
        scope: "my", items, canManage: true, folders: [{ id: "dest", name: "目标" }],
        onDelete: async ({ id }: { id: string }) => {
            writes.push(id);
            if (id === "1" || id === "4") throw new Error("仍在使用");
        },
        onRename() {},
        onMove: async ({ id }: { id: string }, folder?: string) => { writes.push(id + "/" + folder); },
        onApplied: async (action: string, succeeded: ReadonlySet<string>) => { batches.push([action, ...succeeded]); },
    };
    const render = () => harness.render(() => useActions(options));
    const bar = () => oneElement(render().controls, "bar").props;
    const modal = () => oneElement(render().controls, "modal").props;
    const rightClick = (index: number) => render().openMenu(items[index], { preventDefault() {}, stopPropagation() {} } as React.MouseEvent);
    return { options, render, bar, modal, rightClick, selected, writes, messages, successes, batches };
}

test("multi-selection requires a single confirmation and keeps only failed items selected", async () => {
    const ui = library();
    ui.bar().onDelete();
    assert.match(JSON.stringify(ui.modal().children.props.children), /5 项素材/);
    assert.match(JSON.stringify(ui.modal().children.props.children), /删除后不可恢复/);
    assert.deepEqual(ui.writes, []);
    ui.modal().onCancel();
    assert.equal(ui.bar().count, 5);
    assert.deepEqual(ui.writes, []);
    ui.bar().onDelete();
    await ui.modal().onOk();
    assert.deepEqual(ui.writes, ["0", "1", "2", "3", "4"]);
    assert.deepEqual(ui.batches, [["delete", "0", "2", "3"]]);
    assert.deepEqual([...ui.selected], ["1", "4"]);
    assert.deepEqual(ui.messages, ["已删除 3 项，2 项仍在使用"]);
    assert.deepEqual(ui.successes, []);
});

test("right-click uses all selected items only when the clicked item belongs to the selection", async () => {
    const ui = library();
    ui.selected.delete("0");
    ui.rightClick(0);
    const menu = () => elements(ui.render().controls, node => node.type === "item");
    menu().at(-1)!.props.onClick();
    assert.match(JSON.stringify(ui.modal().children.props.children), /图片0/);
    assert.deepEqual(ui.writes, []);
    await ui.modal().onOk();
    assert.deepEqual(ui.writes, ["0"]);
    assert.equal(ui.bar().count, 4);
    ui.rightClick(2);
    assert.equal(menu().length, 3);
    menu()[1].props.onClick();
    const buttons = elements(ui.modal().children, node => node.type === "button");
    await buttons[1].props.onClick();
    assert.deepEqual(ui.writes, ["0", "1/dest", "2/dest", "3/dest", "4/dest"]);
    assert.equal(ui.bar().count, 0);
    assert.deepEqual(ui.batches, [["delete", "0"], ["move", "1", "2", "3", "4"]]);
    assert.deepEqual(ui.successes.map(item => item.content), ["已删除 1 项", "已移动 4 项"]);
    assert.ok(ui.successes[0].key);
    assert.equal(ui.successes[1].key, ui.successes[0].key);
});

test("loss of management capability dismisses pending confirmation and leaves only download", () => {
    const ui = library();
    ui.bar().onDelete();
    assert.ok(ui.modal());
    ui.options.canManage = false;
    assert.equal(elements(ui.render().controls, node => node.type === "modal").length, 0);
    assert.equal(ui.bar().onMove, undefined);
    assert.equal(ui.bar().onDelete, undefined);
    ui.rightClick(0);
    assert.equal(elements(ui.render().controls, node => node.type === "item").length, 1);
    ui.options.canManage = true;
    assert.equal(elements(ui.render().controls, node => node.type === "modal").length, 0);
    assert.deepEqual(ui.writes, []);
});

test("pending and failed uploads are excluded and downloads use the right media identities", () => {
    const base = { coverUrl: "", tags: [], createdAt: "", updatedAt: "" };
    const dimensions = { width: 64, height: 64, bytes: 1024 };
    const image: MediaAsset = { ...base, id: "local", title: "示例.png", kind: "image", metadata: { mediaId: "private" },
        data: { ...dimensions, dataUrl: "", storageKey: "cache", mimeType: "image/png" } };
    for (const uploadState of ["pending", "failed"]) {
        assert.equal(isSelectableMaterial({ ...image, metadata: { uploadState } }), false);
    }
    assert.ok(isSelectableMaterial(image));
    assert.deepEqual(materialDownloadTarget(items[0]), { kind: "image", publicImageId: "0", filename: "图片0" });
    assert.deepEqual(materialDownloadTarget(image), { kind: "image", mediaId: "private", storageKey: "cache", publicImageId: undefined, mimeType: "image/png", filename: "示例" });
    const video: MediaAsset = { ...base, id: "video", kind: "video", title: "片段.MP4", metadata: { mediaId: "movie" },
        data: { ...dimensions, url: "", mimeType: "video/mp4" } };
    assert.deepEqual(materialDownloadTarget(video), { kind: "video", mediaId: "movie", filename: "片段.mp4", localURL: "" });
});
