import assert from "node:assert/strict";
import test from "node:test";
import { ApiRequestError } from "@/services/api/request";
import type { CanvasProjectDetail, CanvasProjectsApi } from "@/services/api/canvas-projects";
import { bootstrapCanvasProjects } from "@/services/canvas-project-bootstrap";
import { summarizeCanvasProject } from "@/services/canvas-project-summary";
import { memoryCanvasDisk } from "@/test-utils/canvas-document-storage";
import { createCanvasStorage, createCanvasStore, selectCanvasProjectSummaries } from "./use-canvas-store";

const owner = "deletion-owner";
const storageName = `infinite-canvas:canvas_store:${owner}`;
function project(id: string, revision = 1): CanvasProjectDetail {
    return {
        id, revision, title: `画布 ${id}`, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
        document: { nodes: [], connections: [], backgroundMode: "lines", showImageInfo: false, viewport: { x: 0, y: 0, k: 1 } },
    };
}

async function setup(overrides: Partial<CanvasProjectsApi> = {}, online = () => true, disk = memoryCanvasDisk().disk) {
    const calls: string[] = [];
    const api: CanvasProjectsApi = {
        list: async () => ({ items: [], total: 0 }),
        get: async (id) => project(id),
        create: async (input) => { assert.fail(`unexpected create ${input.id}`); },
        update: async (id) => { assert.fail(`unexpected update ${id}`); },
        delete: async () => {},
        importProjects: async () => { assert.fail("unexpected legacy import"); },
        ...overrides,
    };
    const deleteRemote = api.delete;
    api.delete = async (...args) => {
        calls.push(`${args[0]}:${args[1]}`);
        await deleteRemote(...args);
    };
    const store = createCanvasStore({ api, isOnline: online, serverDebounceMs: 60_000, storage: createCanvasStorage(disk) });
    await store.getState().hydrate(owner);
    return { store, api, calls };
}

const catalogIDs = (store: Awaited<ReturnType<typeof setup>>["store"]) => selectCanvasProjectSummaries(store.getState()).map(({ id }) => id).sort();

test("editor delete sends once immediately and keeps the project visible until acknowledgement", async () => {
    const sent = Promise.withResolvers<void>();
    const response = Promise.withResolvers<void>();
    const { store, calls } = await setup({ delete: async () => { sent.resolve(); await response.promise; } });
    store.getState().replaceProjectsFromServer([project("editing", 4)]);
    store.getState().startSync(owner);
    store.getState().setProjectEditorOwned("editing", true);
    store.getState().renameProject("editing", "未保存的编辑");
    const deletion = store.getState().deleteProjectsConfirmed(["editing"]);
    await sent.promise;
    try {
        assert.deepEqual(calls, ["editing:4"]);
        assert.equal(store.getState().openProject("editing")?.title, "未保存的编辑");
        assert.equal(store.getState().projectSync.editing?.operation, "save");
        assert.deepEqual(catalogIDs(store), ["editing"]);
        assert.match((await store.getState().deleteProjectsConfirmed(["editing"])).failed[0].reason, /正在删除/);
    } finally {
        response.resolve();
    }
    assert.deepEqual(await deletion, { deleted: ["editing"], failed: [] });
    store.getState().releaseProjectEditor("editing");
    await store.getState().retryPendingSaves();
    assert.deepEqual(calls, ["editing:4"]);
    assert.deepEqual(catalogIDs(store), []);
    assert.deepEqual(await store.getState().readPersistedProjects(), []);
});

test("batch deletion preserves failed cards and removes confirmed cards", async () => {
    const { store, calls } = await setup({ delete: async (id) => {
        if (id === "keep") throw new ApiRequestError("未经过 Portal Gateway 身份验证", 200, 1);
    } });
    store.getState().mergeProjectSummaries(["remove", "keep"].map((id) => summarizeCanvasProject(project(id))));
    store.getState().startSync(owner);
    const result = await store.getState().deleteProjectsConfirmed(["remove", "keep", "remove"]);
    assert.deepEqual(result.deleted, ["remove"]);
    assert.equal(result.failed[0].id, "keep");
    assert.match(result.failed[0].reason, /登录已过期或没有删除权限/);
    assert.deepEqual(calls, ["remove:1", "keep:1"]);
    assert.deepEqual(catalogIDs(store), ["keep"]);
    assert.equal(store.getState().projectSync.keep.operation, "save");
});

test("offline deletion preserves remote canvases and removes local-only drafts", async () => {
    const { store, calls } = await setup({}, () => false);
    store.getState().replaceProjectsFromServer([project("remote")]);
    store.getState().markBootstrapUnavailable(owner);
    const local = store.getState().createProject("本地草稿");
    const result = await store.getState().deleteProjectsConfirmed(["remote", local]);
    assert.deepEqual(result.deleted, [local]);
    assert.match(result.failed[0].reason, /当前离线/);
    assert.deepEqual(calls, []);
    assert.deepEqual(catalogIDs(store), ["remote"]);
});

test("a local draft remains visible when deleting it cannot be persisted", async () => {
    const { disk } = memoryCanvasDisk();
    const { store, calls } = await setup({}, () => false, disk);
    store.getState().markBootstrapUnavailable(owner);
    const id = store.getState().createProject("保留的本地草稿");
    await store.getState().waitForLocalPersistence();
    const commit = disk.compareAndSetItems;
    disk.compareAndSetItems = async (entries, expected) => {
        if (entries.some(([key, raw]) => key.endsWith(id) && JSON.parse(raw).project === null)) throw new Error("storage error");
        return commit(entries, expected);
    };
    const result = await store.getState().deleteProjectsConfirmed([id]);
    assert.deepEqual(result.deleted, []);
    assert.match(result.failed[0].reason, /本地画布删除失败/);
    assert.deepEqual(catalogIDs(store), [id]);
    assert.deepEqual(calls, []);
});

test("a lost delete response checks the catalog without another DELETE", async () => {
    const { store, calls } = await setup({
        delete: async () => { throw new Error("connection lost"); },
        list: async () => ({ items: [summarizeCanvasProject(project("remaining"))], total: 1 }),
    });
    store.getState().replaceProjectsFromServer([project("remaining"), project("gone")]);
    store.getState().startSync(owner);
    const result = await store.getState().deleteProjectsConfirmed(["remaining", "gone"]);
    assert.deepEqual(result.deleted, ["gone"]);
    assert.match(result.failed[0].reason, /结果未知/);
    assert.deepEqual(calls, ["remaining:1", "gone:1"]);
    assert.deepEqual(catalogIDs(store), ["remaining"]);
});

test("successful bootstrap restores legacy pending deletions only for server-listed canvases", async () => {
    const { disk } = memoryCanvasDisk();
    const previous = await setup({}, () => false, disk);
    previous.store.getState().replaceProjectsFromServer([project("restored"), project("gone"), project("other")]);
    previous.store.setState((state) => ({
        projects: state.projects.filter(({ id }) => id !== "restored"),
        projectSync: {
            ...state.projectSync,
            restored: { ...state.projectSync.restored, operation: "delete", pending: true, dirty: true },
            gone: { ...state.projectSync.gone, operation: "delete", dirty: true, conflict: true, deletedProject: state.projects.find(({ id }) => id === "gone") },
        },
    }));
    await previous.store.getState().waitForLocalPersistence();

    let failList = true;
    const serverItems = [summarizeCanvasProject(project("restored", 8)), summarizeCanvasProject(project("other"))];
    const { store, api, calls } = await setup({ list: async () => {
        if (failList) throw new Error("offline");
        return { items: serverItems, total: serverItems.length };
    } }, () => true, disk);
    const restoredCounts: number[] = [];
    const run = () => bootstrapCanvasProjects({
        uid: owner, api,
        getProjects: () => store.getState().projects,
        recoverLegacyDeletes: async (records) => { restoredCounts.push(await store.getState().recoverLegacyDeletes(records)); },
        mergeProjectSummaries: store.getState().mergeProjectSummaries,
        startSync: store.getState().startSync,
    });
    await assert.rejects(run, /offline/);
    assert.equal(store.getState().projectSync.restored.operation, "delete");
    assert.equal(store.getState().projectSync.gone.operation, "delete");
    assert.deepEqual(restoredCounts, []);

    failList = false;
    assert.equal(await run(), true);
    await store.getState().retryPendingSaves();
    assert.deepEqual(restoredCounts, [1]);
    assert.deepEqual(catalogIDs(store), ["other", "restored"]);
    assert.equal(store.getState().projectSync.restored.serverRevision, 8);
    assert.equal(store.getState().projectSync.gone, undefined);
    assert.equal(store.getState().openProject("gone"), null);
    assert.deepEqual(calls, []);
    const persisted = await createCanvasStorage(disk).getItem(storageName);
    assert.equal(persisted?.state.projectSync.gone, undefined);
    assert.notEqual(persisted?.state.projectSync.restored?.operation, "delete");
    await run();
    assert.deepEqual(restoredCounts, [1, 0]);
});
