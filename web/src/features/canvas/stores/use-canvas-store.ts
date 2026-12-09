import { nanoid } from "nanoid";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { canvasDocumentStorage, type CanvasDocumentStorage } from "@/lib/localforage-storage";
import { canvasProjectsApi, type CanvasProjectDocument, type CanvasProjectDetail, type CanvasSummary, type CanvasProjectsApi, type CanvasProjectWriteTrace } from "@/services/api/canvas-projects";
import { ApiRequestError } from "@/services/api/request";
import { sanitizeCanvasProjectDocument } from "@/services/canvas-project-document";
import { summarizeCanvasProject } from "@/services/canvas-project-summary";
import { mergeNormalizedLegacyNodes } from "@/services/canvas-project-bootstrap";
import { migrateCanvasMaskResources } from "../image-mask/mask-resources";
import type { CanvasProject } from "../project-types";
import type { CanvasNodeData, ViewportTransform } from "../types";
import { createCanvasProjectCopy, nextCanvasProjectCopyTitle } from "../utils/canvas-project-copy";
import { isLocalImageUploadNode } from "../utils/canvas-local-image-upload";
import { readCanvasProjectRecoverySnapshots, removeCanvasProjectRecoverySnapshot } from "../sync/canvas-project-recovery-snapshot";
import { withCanvasProjectLocks } from "../sync/canvas-project-editor-lease";
import { createCanvasProjectWriteTracer } from "../sync/canvas-project-write-trace";

export type { CanvasProject } from "../project-types";

export type CanvasProjectSync = {
    serverRevision: number | null;
    dirty: boolean;
    pending: boolean;
    saving: boolean;
    offline: boolean;
    error: string | null;
    conflict: boolean;
    operation: "save" | "delete";
    deletedProject?: CanvasProject;
    unknownRequest?: CanvasProjectSaveRequestSnapshot;
    needsRevalidation?: boolean;
    pauseReason?: "rejected" | "permission" | "recovery";
};

type CanvasProjectSaveRequestSnapshot = {
    trace: CanvasProjectWriteTrace;
    baseRevision: number;
    title: string;
    document: CanvasProjectDocument;
};

export type CanvasBootstrapStatus = "loading" | "ready" | "offline" | "error";
type CanvasProjectPatch = Partial<Pick<CanvasProject, "nodes" | "maskResources" | "connections" | "backgroundMode" | "showImageInfo" | "viewport">>;

type CanvasDeleteResult = { deleted: string[]; failed: { id: string; reason: string }[] };

export type CanvasStore = {
    hydrated: boolean;
    bootstrapStatus: CanvasBootstrapStatus;
    bootstrapError: string | null;
    bootstrapRetry: (() => Promise<void>) | null;
    readyForCanvasMutations: boolean;
    canonicalGeneration: number;
    projects: CanvasProject[];
    summaries: CanvasSummary[];
    summariesLoaded: boolean;
    projectSync: Record<string, CanvasProjectSync>;
    blockedProjectSync: Record<string, true>;
    syncScope: string | null;
    syncEnabled: boolean;
    hydrate: (scope?: string) => Promise<void>;
    markBootstrapUnavailable: (scope: string, error?: unknown) => void;
    setBootstrapRetry: (retry: (() => Promise<void>) | null) => void;
    retryBootstrap: () => Promise<void>;
    startSync: (scope: string) => void;
    setProjectSyncBlocked: (id: string, blocked: boolean) => void;
    releaseProjectEditor: (id: string) => void;
    reloadProjectFromStorage: (id: string, isCurrent?: () => boolean) => Promise<void>;
    waitForLocalPersistence: () => Promise<void>;
    readPersistedProjects: () => Promise<CanvasProject[]>;
    setProjectEditorOwned: (id: string, owned: boolean) => void;
    withProjectMutation: <T>(ids: string[], action: () => Promise<T>) => Promise<T>;
    registerProjectDraftReader: (id: string, reader: () => CanvasProjectPatch | null) => () => void;
    preserveProjectDraft: (id: string, source?: CanvasProject) => Promise<string | null>;
    reportProjectRecoveryError: (id: string, error: unknown) => void;
    reportProjectPersistenceError: (id: string, error: unknown) => void;
    adoptImportedProjects: (projects: CanvasProjectDetail[], snapshots: Map<string, CanvasProject>) => void;
    applyLegacyImageNormalization: (id: string, capturedNodes: CanvasNodeData[], normalizedNodes: CanvasNodeData[]) => boolean;
    replaceProjectsFromServer: (projects: CanvasProjectDetail[], notifyEditor?: boolean) => void;
    mergeProjectSummaries: (summaries: CanvasSummary[]) => void;
    recoverLegacyDeletes: (summaries: CanvasSummary[]) => Promise<number>;
    ensureProjectDetail: (id: string, options?: { revalidate?: boolean }) => Promise<CanvasProject>;
    refreshProjectFromServer: (id: string) => Promise<void>;
    retryPendingSaves: (projectId?: string) => Promise<void>;
    createProject: (title?: string) => string;
    duplicateProject: (id: string) => string | null;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjectsConfirmed: (ids: string[]) => Promise<CanvasDeleteResult>;
    updateProject: (id: string, patch: CanvasProjectPatch) => void;
};

type CanvasStoreOptions = {
    api?: CanvasProjectsApi;
    storage?: PersistStorage<CanvasStore>;
    serverDebounceMs?: number;
    isOnline?: () => boolean;
    writeTracer?: { next: (reason: CanvasProjectWriteTrace["reason"]) => CanvasProjectWriteTrace };
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
const CANVAS_GUEST_SCOPE = "guest";
const DEFAULT_SERVER_DEBOUNCE_MS = 300;

const onlineCallbacks = new Set<() => void>();
let onlineListenerInstalled = false;

function subscribeToBrowserOnline(callback: () => void) {
    onlineCallbacks.add(callback);
    if (typeof window === "undefined" || onlineListenerInstalled) return;
    window.addEventListener("online", () => onlineCallbacks.forEach((listener) => listener()));
    onlineListenerInstalled = true;
}

function browserIsOnline() {
    return typeof navigator === "undefined" || navigator.onLine;
}

function cleanSyncState(serverRevision: number | null): CanvasProjectSync {
    return {
        serverRevision,
        dirty: false,
        pending: false,
        saving: false,
        offline: false,
        error: null,
        conflict: false,
        operation: "save",
    };
}

function pendingSyncState(previous?: CanvasProjectSync): CanvasProjectSync {
    const next: CanvasProjectSync = {
        ...(previous || cleanSyncState(null)),
        dirty: true,
        pending: true,
        error: null,
        operation: "save",
    };
    delete next.deletedProject;
    return next;
}

function canvasDocument(project: CanvasProject): CanvasProjectDocument {
    const document = sanitizeCanvasProjectDocument({
        nodes: project.nodes,
        maskResources: project.maskResources,
        connections: project.connections,
        backgroundMode: project.backgroundMode,
        showImageInfo: project.showImageInfo,
        viewport: project.viewport,
    });
    // Compare the same JSON snapshot we send: undefined object fields disappear
    // and undefined array entries become null. Keep the editor's data untouched.
    return JSON.parse(JSON.stringify(document)) as CanvasProjectDocument;
}

function localProject(project: CanvasProjectDetail): CanvasProject {
    return sanitizeCanvasProject({
        id: project.id,
        title: project.title,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        nodes: project.document.nodes,
        maskResources: project.document.maskResources || {},
        connections: project.document.connections,
        backgroundMode: project.document.backgroundMode,
        showImageInfo: project.document.showImageInfo,
        viewport: project.document.viewport,
    });
}

function preserveLocalImageUploads(server: CanvasProject, local: CanvasProject): CanvasProject {
    const serverNodeIds = new Set(server.nodes.map((node) => node.id));
    const localNodes = local.nodes.filter((node) => isLocalImageUploadNode(node) && !serverNodeIds.has(node.id));
    if (!localNodes.length) return server;

    const localNodeIds = new Set(localNodes.map((node) => node.id));
    const allNodeIds = new Set([...serverNodeIds, ...localNodeIds]);
    const serverConnectionIds = new Set(server.connections.map((connection) => connection.id));
    const localConnections = local.connections.filter(
        (connection) => !serverConnectionIds.has(connection.id) && (localNodeIds.has(connection.fromNodeId) || localNodeIds.has(connection.toNodeId)) && allNodeIds.has(connection.fromNodeId) && allNodeIds.has(connection.toNodeId),
    );
    return { ...server, nodes: [...server.nodes, ...localNodes], connections: [...server.connections, ...localConnections] };
}

function validSaveRequest(value: CanvasProjectSaveRequestSnapshot) {
    try {
        return (
            Number.isInteger(value.baseRevision) &&
            value.baseRevision >= 1 &&
            typeof value.title === "string" &&
            value.title.length > 0 &&
            typeof value.trace?.requestId === "string" &&
            value.trace.requestId.length > 0 &&
            typeof value.trace.tabId === "string" &&
            Number.isInteger(value.trace.requestSeq) &&
            ["autosave", "retry", "delete"].includes(value.trace.reason) &&
            Array.isArray(value.document?.nodes) &&
            Array.isArray(value.document.connections) &&
            sameCanvasJSON(value.document, sanitizeCanvasProjectDocument(value.document))
        );
    } catch {
        return false;
    }
}

function restoredSync(sync: Record<string, CanvasProjectSync>) {
    return Object.fromEntries(
        Object.entries(sync || {}).map(([id, metadata]) => {
            if (metadata.unknownRequest && !validSaveRequest(metadata.unknownRequest)) {
                return [id, { ...metadata, saving: false, dirty: true, pending: false, pauseReason: "recovery", error: "画布保存请求损坏或不兼容，请保留草稿并核对服务器副本" }];
            }
            if (!metadata.saving && !metadata.unknownRequest) return [id, metadata];
            return [id, { ...metadata, saving: false, dirty: true, pending: !metadata.conflict && !metadata.pauseReason, ...(!metadata.unknownRequest ? { needsRevalidation: true } : {}) }];
        }),
    ) as Record<string, CanvasProjectSync>;
}

function sanitizeStoredCanvasValue(value: StorageValue<CanvasStore>) {
    value.state.projects = (value.state.projects || []).map(sanitizeCanvasProject);
    value.state.projectSync = restoredSync(value.state.projectSync);
    return value;
}

type CanvasStoredRecord = { project: CanvasProject | null; sync: CanvasProjectSync | null };
type CanvasPersistStorage = PersistStorage<CanvasStore> & {
    readProject?: (name: string, id: string) => Promise<CanvasStoredRecord | null>;
    readProjects?: (name: string) => Promise<CanvasProject[]>;
};

export function createCanvasStorage(storage: CanvasDocumentStorage = canvasDocumentStorage): CanvasPersistStorage {
    const cached = new Map<string, Map<string, { raw: string | null; project: CanvasProject | null; sync: CanvasProjectSync | null }>>();
    const cachedSummaries = new Map<string, CanvasSummary[]>();
    const prefix = (name: string) => `${name}:v2:project:`;
    const marker = (name: string) => `${name}:v2:migration`;
    const summariesKey = (name: string) => `${name}:summaries`;
    const remember = (name: string, id: string, raw: string | null, record: CanvasStoredRecord) => {
        if (!cached.has(name)) cached.set(name, new Map());
        cached.get(name)!.set(id, { raw, ...record });
    };
    const decode = (raw: string): CanvasStoredRecord => {
        const record = JSON.parse(raw) as CanvasStoredRecord;
        return { project: record.project ? sanitizeCanvasProject(record.project) : null, sync: record.sync ? restoredSync({ value: record.sync }).value : null };
    };
    const migrate = async (name: string) => {
        const keys = [marker(name), `${name}:projects`, `${name}:sync`, name];
        // Compare the legacy source in the same transaction as the migration.
        // Older clients keep their keys; subsequent legacy edits become copies.
        for (let attempt = 0; attempt < 4; attempt++) {
            const [previous, projects, sync, aggregate] = await storage.getItems(keys);
            const legacy = JSON.stringify([projects, sync, aggregate]);
            if (previous === legacy) return;
            const parseLegacy = (tuple: (string | null)[]) => {
                const [p, m, whole] = tuple;
                const state = p ? { projects: JSON.parse(p), projectSync: m ? JSON.parse(m) : {} } : whole ? JSON.parse(whole).state : { projects: [], projectSync: {} };
                return sanitizeStoredCanvasValue({ state } as StorageValue<CanvasStore>).state;
            };
            const state = parseLegacy([projects, sync, aggregate]);
            const old = previous ? parseLegacy(JSON.parse(previous)) : null;
            const entries: [string, string][] = [[marker(name), legacy]];
            const expected: [string, string | null][] = keys.map((key, i) => [key, [previous, projects, sync, aggregate][i]]);
            const ids = new Set([...state.projects.map((p) => p.id), ...Object.keys(state.projectSync)]);
            for (const id of ids) {
                const source = state.projects.find((p) => p.id === id) || null;
                let record: CanvasStoredRecord;
                if (old) {
                    if (!source) continue;
                    const prior = old.projects.find((p) => p.id === source.id);
                    if (sameCanvasJSON(prior, source) && sameCanvasJSON(old.projectSync[source.id], state.projectSync[source.id])) continue;
                    const existing = await storage.getItem(prefix(name) + source.id);
                    if (existing && sameCanvasJSON(decode(existing).project, source)) continue;
                    const project = createCanvasProjectCopy(source, { id: nanoid(), title: `${Array.from(source.title).slice(0, 119).join("")}（旧版本恢复副本）`, now: new Date().toISOString() });
                    record = { project, sync: { ...cleanSyncState(null), dirty: true, pending: true } };
                } else record = { project: source, sync: state.projectSync[id] || null };
                const key = prefix(name) + (record.project?.id || id);
                if ((await storage.getItem(key)) !== null) continue;
                entries.push([key, JSON.stringify(record)]);
                expected.push([key, null]);
            }
            if (await storage.compareAndSetItems(entries, expected)) return;
        }
        throw new Error("本地画布正在被旧页面修改，请关闭旧页面后重试");
    };
    return {
        getItem: async (name) => {
            await migrate(name);
            const entries = await storage.getEntries(prefix(name));
            const projects: CanvasProject[] = [],
                projectSync: Record<string, CanvasProjectSync> = {};
            for (const [key, raw] of entries) {
                const id = key.slice(prefix(name).length),
                    record = decode(raw);
                remember(name, id, raw, record);
                if (record.project) projects.push(record.project);
                if (record.sync) projectSync[id] = record.sync;
            }
            const rawSummaries = await storage.getItem(summariesKey(name));
            const summaries: CanvasSummary[] = rawSummaries ? JSON.parse(rawSummaries) : [];
            cachedSummaries.set(name, summaries);
            return { state: { projects, projectSync, summaries } } as StorageValue<CanvasStore>;
        },
        readProjects: async (name) => {
            const entries = await storage.getEntries(prefix(name));
            return entries.flatMap(([, raw]) => {
                const p = decode(raw).project;
                return p ? [p] : [];
            });
        },
        readProject: async (name, id) => {
            const raw = await storage.getItem(prefix(name) + id);
            const record = raw ? decode(raw) : { project: null, sync: null };
            remember(name, id, raw, record);
            return raw ? record : null;
        },
        setItem: async (name, value) => {
            const state = value.state;
            const local = cached.get(name) || new Map();
            const projects = new Map((state.projects || []).map((p) => [p.id, p]));
            const ids = new Set([...local.keys(), ...projects.keys(), ...Object.keys(state.projectSync || {})]);
            const entries: [string, string][] = [],
                expected: [string, string | null][] = [];
            const changed: [string, string, CanvasStoredRecord][] = [];
            for (const id of ids) {
                if (state.blockedProjectSync?.[id]) continue;
                const record = { project: projects.get(id) || null, sync: state.projectSync?.[id] || null };
                const prior = local.get(id);
                // Unopened clean revisions belong to the catalog, not a local draft.
                // A listing must not contend with another tab's newly loaded detail.
                if (!record.project && !prior?.project && record.sync && !hasUnsyncedChanges(record.sync) && !hasUnsyncedChanges(prior?.sync)) continue;
                if (prior?.project === record.project && prior?.sync === record.sync) continue;
                const raw = JSON.stringify(record);
                if (prior?.raw === raw) {
                    remember(name, id, raw, record);
                    continue;
                }
                const key = prefix(name) + id;
                entries.push([key, raw]);
                expected.push([key, prior?.raw ?? null]);
                changed.push([id, raw, record]);
            }
            if (entries.length && !(await storage.compareAndSetItems(entries, expected))) throw new Error("画布本地版本已被其他页面更新，请保留草稿并重新取得编辑权");
            changed.forEach(([id, raw, record]) => remember(name, id, raw, record));
            // Catalog data cannot overwrite any document or request identity.
            if (cachedSummaries.get(name) !== state.summaries) {
                await storage.setItem(summariesKey(name), JSON.stringify(state.summaries || []));
                cachedSummaries.set(name, state.summaries);
            }
        },
        removeItem: async (name) => {
            const entries = await storage.getEntries(prefix(name));
            await Promise.all(entries.map(([key]) => storage.removeItem(key)));
            cached.delete(name);
            cachedSummaries.delete(name);
        },
    };
}

function withPersistenceBarrier(storage: PersistStorage<CanvasStore>) {
    let latestWrite: Promise<void> | null = null;
    let writeQueue = Promise.resolve();
    return {
        storage: {
            getItem: (name: string) => storage.getItem(name),
            setItem: (name: string, value: StorageValue<CanvasStore>) => {
                const write = writeQueue
                    .catch(() => undefined)
                    .then(async () => {
                        await storage.setItem(name, value);
                    });
                writeQueue = write;
                latestWrite = write;
                // Zustand ignores set() promises; the barrier retains the error.
                return write.catch(() => undefined);
            },
            removeItem: (name: string) => storage.removeItem(name),
        } satisfies PersistStorage<CanvasStore>,
        waitForLatestWrite: () => latestWrite || Promise.resolve(),
    };
}

function hasUnsyncedChanges(metadata?: CanvasProjectSync) {
    return Boolean(metadata && (metadata.dirty || metadata.pending || metadata.saving || metadata.conflict || metadata.unknownRequest));
}

function canvasProjectPatchChanges(project: CanvasProject, patch: CanvasProjectPatch) {
    return (
        (patch.nodes !== undefined && patch.nodes !== project.nodes) ||
        (patch.maskResources !== undefined && patch.maskResources !== project.maskResources) ||
        (patch.connections !== undefined && patch.connections !== project.connections) ||
        (patch.backgroundMode !== undefined && patch.backgroundMode !== project.backgroundMode) ||
        (patch.showImageInfo !== undefined && patch.showImageInfo !== project.showImageInfo) ||
        (patch.viewport !== undefined && patch.viewport !== project.viewport)
    );
}

function sameCanvasJSON(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameCanvasJSON(value, right[index]));
    }
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && sameCanvasJSON(leftRecord[key], rightRecord[key]));
}

function serverRecordMatchesSubmittedProject(record: CanvasProjectDetail, project: CanvasProject, document: CanvasProjectDocument) {
    return record.title === project.title && sameCanvasJSON(record.document, document);
}

export function selectCanvasProjectSummaries(state: Pick<CanvasStore, "summaries" | "projects" | "projectSync" | "summariesLoaded">): CanvasSummary[] {
    const items = new Map(state.summaries.map((summary) => [summary.id, summary]));
    for (const project of state.projects) {
        const sync = state.projectSync[project.id];
        if (!state.summariesLoaded || !sync || sync.serverRevision === null || hasUnsyncedChanges(sync)) {
            items.set(project.id, { id: project.id, title: project.title, createdAt: project.createdAt, updatedAt: project.updatedAt, revision: sync?.serverRevision ?? 0, nodeCount: project.nodes.length, connectionCount: project.connections.length });
        }
    }
    return [...items.values()]
        .filter((item) => {
            const sync = state.projectSync[item.id];
            return sync?.operation !== "delete" || sync.conflict;
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function sanitizeCanvasProject(project: CanvasProject): CanvasProject {
    const migratedMasks = migrateCanvasMaskResources(project.nodes, project.maskResources);
    return {
        id: project.id,
        title: project.title,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        nodes: migratedMasks.nodes,
        maskResources: migratedMasks.maskResources,
        connections: project.connections,
        backgroundMode: project.backgroundMode,
        showImageInfo: project.showImageInfo,
        viewport: project.viewport,
    };
}

export function createCanvasStore(options: CanvasStoreOptions = {}): UseBoundStore<StoreApi<CanvasStore>> {
    const api = options.api || canvasProjectsApi;
    const serverDebounceMs = options.serverDebounceMs ?? DEFAULT_SERVER_DEBOUNCE_MS;
    const isOnline = options.isOnline || browserIsOnline;
    const writeTracer = options.writeTracer || createCanvasProjectWriteTracer();
    const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const inFlight = new Set<string>();
    const inFlightDone = new Map<string, Promise<void>>();
    const finishInFlight = new Map<string, () => void>();
    const refreshing = new Map<string, number>();
    const deletingProjects = new Set<string>();
    const detailLoads = new Map<string, Promise<CanvasProject>>();
    const detailGenerations = new Map<string, number>();
    let catalogGeneration = 0;
    let sessionGeneration = 0;
    const writerGenerations = new Map<string, number>();
    const releasedEditors = new Set<string>();
    const ownedEditors = new Set<string>();
    const draftReaders = new Map<string, () => CanvasProjectPatch | null>();
    const backupWrites = new Map<string, { id: string; write: Promise<string | null> }>();
    const localStorage = (options.storage || createCanvasStorage()) as CanvasPersistStorage;
    const persistence = withPersistenceBarrier(localStorage);
    let subscribedToOnline = false;

    const store = create<CanvasStore>()(
        persist<CanvasStore>(
            (set, get) => {
                const updateSync = (id: string, updater: (current: CanvasProjectSync | undefined) => CanvasProjectSync | undefined) => {
                    set((state) => {
                        const next = updater(state.projectSync[id]);
                        const projectSync = { ...state.projectSync };
                        if (next) projectSync[id] = next;
                        else delete projectSync[id];
                        return { projectSync };
                    });
                };

                const isProjectSyncBlocked = (id: string) => Boolean(get().blockedProjectSync[id]);

                const scheduleSave = (id: string, delay = serverDebounceMs) => {
                    if (!get().syncEnabled || deletingProjects.has(id) || get().projectSync[id]?.operation === "delete") return;
                    const currentTimer = saveTimers.get(id);
                    if (currentTimer) clearTimeout(currentTimer);
                    saveTimers.set(
                        id,
                        setTimeout(() => {
                            saveTimers.delete(id);
                            void saveProject(id);
                        }, delay),
                    );
                };

                const changedSync = (state: CanvasStore, id: string) => {
                    if (!state.syncScope || state.syncScope === CANVAS_GUEST_SCOPE) return state.projectSync;
                    const previous = state.projectSync[id] || (state.summaries.find((item) => item.id === id) ? cleanSyncState(state.summaries.find((item) => item.id === id)!.revision) : undefined);
                    const next = pendingSyncState(previous);
                    if (next.pauseReason === "rejected") delete next.pauseReason;
                    if (next.conflict || next.pauseReason) {
                        next.pending = false;
                        next.error = previous?.error || null;
                    }
                    next.offline = previous?.offline || state.bootstrapStatus === "offline" || !isOnline();
                    return { ...state.projectSync, [id]: next };
                };

                const queueChange = (id: string) => {
                    // An explicit library mutation may start a new operation after leaving an editor.
                    releasedEditors.delete(id);
                    const state = get(),
                        sync = state.projectSync[id];
                    if (state.syncEnabled && sync && !sync.conflict && !sync.pauseReason && !state.blockedProjectSync[id]) scheduleSave(id);
                };

                const saveProject = async (id: string, confirmPreviousSave = false) => {
                    let state = get(),
                        metadata = state.projectSync[id];
                    if (releasedEditors.has(id) || refreshing.has(id) || !state.syncEnabled || isProjectSyncBlocked(id) || !metadata || metadata.operation === "delete" || metadata.conflict || metadata.pauseReason) return;
                    if (confirmPreviousSave ? !metadata.unknownRequest : deletingProjects.has(id) || !hasUnsyncedChanges(metadata)) return;
                    if (inFlight.has(id)) return;
                    const scope = state.syncScope,
                        session = sessionGeneration,
                        writer = writerGenerations.get(id) || 0;
                    const ownsOperation = () => get().syncScope === scope && sessionGeneration === session && (writerGenerations.get(id) || 0) === writer;
                    const maySend = () => ownsOperation() && !releasedEditors.has(id) && get().syncEnabled && !isProjectSyncBlocked(id) && !refreshing.has(id);
                    inFlight.add(id);
                    inFlightDone.set(id, new Promise<void>((resolve) => finishInFlight.set(id, resolve)));
                    let request = metadata.unknownRequest;
                    const replaying = Boolean(request);
                    let completed = false,
                        sent = false,
                        confirming = false;
                    let submittedDocument: CanvasProjectDocument | undefined;
                    let submittedTitle: string | undefined;
                    let submittedRevision = metadata.serverRevision;
                    try {
                        if (!isOnline()) {
                            updateSync(id, (current) => (current ? { ...current, offline: true, pending: true, saving: false } : current));
                            return;
                        }
                        if (metadata.needsRevalidation && !request && metadata.serverRevision !== null) {
                            const remote = await api.get(id);
                            if (!maySend()) return;
                            if (remote.revision !== metadata.serverRevision) throw new ApiRequestError("画布已在其他位置更新，请保留草稿并核对", 409, 1);
                            updateSync(id, (current) => {
                                if (!current) return current;
                                const { needsRevalidation: _, ...rest } = current;
                                return rest;
                            });
                        }
                        state = get();
                        metadata = state.projectSync[id];
                        if (!maySend() || !metadata || metadata.conflict || metadata.pauseReason) return;
                        const project = state.projects.find((item) => item.id === id);
                        if (!project || metadata.operation === "delete") return;
                        if (request && !validSaveRequest(request)) {
                            updateSync(id, (current) => (current ? { ...current, pauseReason: "recovery", error: "画布保存请求损坏或不兼容，请保留草稿并核对服务器副本" } : current));
                            return;
                        }
                        submittedDocument = request?.document || canvasDocument(project);
                        submittedTitle = request?.title ?? project.title;
                        submittedRevision = request?.baseRevision ?? metadata.serverRevision;
                        const trace = request?.trace || writeTracer.next(metadata.offline ? "retry" : "autosave");
                        if (!request && submittedRevision !== null && submittedDocument && submittedTitle) {
                            request = { trace, baseRevision: submittedRevision, title: submittedTitle, document: submittedDocument };
                        }
                        updateSync(id, (current) => (current ? { ...current, ...(request ? { unknownRequest: request } : { needsRevalidation: true }), saving: true, dirty: false, pending: false, offline: false, error: null } : current));
                        await persistence.waitForLatestWrite();
                        const matchesRequest = () => !request || get().projectSync[id]?.unknownRequest?.trace.requestId === request.trace.requestId;
                        if (!maySend() || !matchesRequest() || get().projectSync[id]?.conflict) return;
                        sent = true;
                        const record =
                            submittedRevision === null
                                ? await api.create({ id, title: submittedTitle!, document: submittedDocument, createdAt: project.createdAt, updatedAt: project.updatedAt })
                                : await api.update(id, { revision: submittedRevision, title: submittedTitle!, document: submittedDocument }, trace);
                        if (!ownsOperation() || !matchesRequest()) return;
                        if (record.id !== id || !Number.isInteger(record.revision) || (submittedRevision !== null && record.revision !== submittedRevision + 1)) throw new Error("画布保存回执无效，请重试确认");
                        if ((get().projectSync[id]?.serverRevision ?? 0) > record.revision) throw new ApiRequestError("画布已在其他位置更新，请保留草稿并核对", 409, 1);
                        const savedSummary = summarizeCanvasProject(record);
                        confirming = true;
                        set((state) => {
                            const current = state.projectSync[id];
                            if (!current) return state;
                            const latest = state.projects.find((item) => item.id === id);
                            const changed =
                                !latest ||
                                latest.title !== submittedTitle ||
                                !sameCanvasJSON(canvasDocument(latest), submittedDocument) ||
                                (submittedRevision === null && (!("document" in record) || !serverRecordMatchesSubmittedProject(record, project, submittedDocument!)));
                            const { unknownRequest: _, needsRevalidation: _validation, ...synced } = current;
                            const summary = state.summaries.find((item) => item.id === id);
                            return {
                                summaries: !latest || (summary && summary.revision > record.revision) ? state.summaries : [...state.summaries.filter((item) => item.id !== id), savedSummary],
                                projectSync: { ...state.projectSync, [id]: { ...synced, serverRevision: record.revision, saving: false, dirty: changed, pending: changed, offline: false, error: null } },
                            };
                        });
                        await persistence.waitForLatestWrite();
                        completed = true;
                    } catch (error) {
                        if (!ownsOperation()) return;
                        const conflict = error instanceof ApiRequestError && error.status === 409;
                        const code = error instanceof ApiRequestError && error.data && typeof error.data === "object" ? (error.data as { code?: string }).code : undefined;
                        // A rejection of a retry alone cannot disprove an earlier acceptance.
                        const rejected = sent && !confirming && !replaying && code === "canvas_save_rejected";
                        const permission = error instanceof ApiRequestError && (error.status === 401 || error.status === 403);
                        const recovery = code === "canvas_save_request_mismatch";
                        const resultUnknown = sent && !conflict && !rejected && !permission && !recovery;
                        set((state) => {
                            const current = state.projectSync[id];
                            if (!current) return state;
                            const next: CanvasProjectSync = {
                                ...current,
                                saving: false,
                                dirty: true,
                                pending: !conflict && !rejected && !permission && !recovery,
                                offline: resultUnknown || !isOnline(),
                                error: error instanceof Error ? error.message : "画布保存失败",
                                conflict,
                            };
                            if (confirming) next.serverRevision = submittedRevision;
                            if (request) next.unknownRequest = request;
                            if (rejected) {
                                delete next.unknownRequest;
                                next.pauseReason = "rejected";
                            }
                            if (permission) next.pauseReason = "permission";
                            if (recovery) next.pauseReason = "recovery";
                            return { projectSync: { ...state.projectSync, [id]: next } };
                        });
                        try {
                            await persistence.waitForLatestWrite();
                            completed = rejected;
                        } catch (storageError) {
                            if (!ownsOperation()) return;
                            updateSync(id, (current) =>
                                current
                                    ? {
                                          ...current,
                                          ...(request ? { unknownRequest: request } : {}),
                                          saving: false,
                                          dirty: true,
                                          pending: false,
                                          error: storageError instanceof Error ? storageError.message : "画布本地保存失败",
                                      }
                                    : current,
                            );
                        }
                    } finally {
                        inFlight.delete(id);
                        finishInFlight.get(id)?.();
                        finishInFlight.delete(id);
                        inFlightDone.delete(id);
                        const current = get().projectSync[id];
                        if (ownsOperation() && current?.saving) updateSync(id, (sync) => (sync ? { ...sync, saving: false, pending: true } : sync));
                        if (
                            !releasedEditors.has(id) &&
                            get().syncScope === scope &&
                            current &&
                            !current.offline &&
                            !current.pauseReason &&
                            !isProjectSyncBlocked(id) &&
                            !current.conflict &&
                            (current.dirty || current.pending || current.unknownRequest) &&
                            (completed || !ownsOperation())
                        )
                            scheduleSave(id);
                    }
                };

                const deleteProject = async (id: string) => {
                    const { syncScope, syncEnabled, bootstrapStatus } = get();
                    const session = sessionGeneration;
                    const editorOwned = ownedEditors.has(id);
                    const isCurrent = () => get().syncScope === syncScope && sessionGeneration === session;
                    const checkSession = () => {
                        if (!isCurrent()) throw new Error("画布账号已变更，请重新进入");
                    };
                    if (deletingProjects.has(id)) throw new Error("这张画布正在删除，请稍候");
                    if (syncScope && syncScope !== CANVAS_GUEST_SCOPE && !syncEnabled && bootstrapStatus === "loading") throw new Error("正在同步画布列表，请稍后再删除");
                    deletingProjects.add(id);
                    let resumeSave = false;
                    let removed = false;
                    const trace = writeTracer.next("delete");
                    try {
                        await withCanvasProjectLocks(editorOwned ? [] : [id], trace.tabId, async () => {
                            const timer = saveTimers.get(id);
                            if (timer) clearTimeout(timer);
                            saveTimers.delete(id);
                            resumeSave = true;
                            await inFlightDone.get(id);
                            checkSession();
                            if (!editorOwned) await get().reloadProjectFromStorage(id, isCurrent);
                            checkSession();
                            const project = get().projects.find((item) => item.id === id);
                            let sync = get().projectSync[id];
                            const summary = get().summaries.find((item) => item.id === id);
                            if (sync?.operation === "delete") throw new Error("请刷新画布列表后重新确认删除");
                            if (!project && !summary && !sync) {
                                removed = true;
                                return;
                            }
                            const uncertainCreate = sync?.serverRevision === null && (sync.needsRevalidation || (sync.offline && sync.error));
                            let revision = sync?.serverRevision ?? summary?.revision;
                            const serverCanvas = revision != null || Boolean(uncertainCreate);
                            if (serverCanvas) {
                                if (!isOnline()) throw new Error("当前离线，无法删除画布");
                                if (!get().syncEnabled) throw new Error("画布同步未连接，请刷新后重试");
                                if (sync?.unknownRequest && !sync.conflict && !sync.pauseReason) {
                                    if (!editorOwned) get().setProjectSyncBlocked(id, false);
                                    await saveProject(id, true);
                                    checkSession();
                                    sync = get().projectSync[id];
                                    revision = sync?.serverRevision ?? revision;
                                }
                                if (sync?.conflict) throw new Error("画布已在其他位置更新，请刷新后再删");
                                if (sync?.unknownRequest || sync?.pauseReason === "recovery") throw new Error(sync.error || "上次保存结果尚未确认，请先确认保存状态");
                                if (revision == null && uncertainCreate) {
                                    // A lost create response leaves no version in the local draft.
                                    const latest = (await api.list()).items.find((item) => item.id === id);
                                    checkSession();
                                    revision = latest?.revision;
                                }
                                if (editorOwned && !ownedEditors.has(id)) throw new Error("画布编辑权已失效，请重新进入后再删除");
                                if (revision != null) {
                                    try {
                                        await api.delete(id, revision, trace);
                                    } catch (error) {
                                        checkSession();
                                        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403 || /未登录|未经过 Portal Gateway 身份验证/.test(error.message))) {
                                            throw new Error("登录已过期或没有删除权限，请重新登录后重试");
                                        }
                                        if (error instanceof ApiRequestError && error.status === 409) {
                                            const reason = "画布已在其他位置更新，请刷新后再删";
                                            if (project) updateSync(id, (current) => current && { ...current, conflict: true, pending: false, error: reason });
                                            try {
                                                const latest = summarizeCanvasProject(await api.get(id));
                                                if (isCurrent()) set((state) => ({
                                                    summaries: [...state.summaries.filter((item) => item.id !== id), latest],
                                                    projectSync: project ? state.projectSync : { ...state.projectSync, [id]: cleanSyncState(latest.revision) },
                                                }));
                                            } catch (refreshError) {
                                                console.warn("画布删除冲突后无法刷新摘要", refreshError);
                                            }
                                            throw new Error(reason);
                                        }
                                        if (error instanceof ApiRequestError && error.status < 500) throw error;
                                        // A lost DELETE response can only be confirmed by a fresh server list.
                                        const listed = await api.list().catch((listError) => {
                                            console.warn("无法确认画布删除结果", listError);
                                            return null;
                                        });
                                        checkSession();
                                        if (!listed || listed.items.some((item) => item.id === id)) throw new Error("删除结果未知，请刷新画布列表确认");
                                    }
                                }
                            }
                            checkSession();
                            detailGenerations.set(id, (detailGenerations.get(id) || 0) + 1);
                            const beforeRemoval = get();
                            set((state) => {
                                const projectSync = { ...state.projectSync };
                                const blockedProjectSync = { ...state.blockedProjectSync };
                                delete projectSync[id];
                                delete blockedProjectSync[id];
                                return { projectSync, blockedProjectSync, projects: state.projects.filter((item) => item.id !== id), summaries: state.summaries.filter((item) => item.id !== id) };
                            });
                            try {
                                await persistence.waitForLatestWrite();
                            } catch (error) {
                                if (!serverCanvas && isCurrent()) {
                                    const local = beforeRemoval.projects.find((item) => item.id === id);
                                    const localSync = beforeRemoval.projectSync[id];
                                    set((state) => ({
                                        projects: local ? [...state.projects, local] : state.projects,
                                        projectSync: localSync ? { ...state.projectSync, [id]: localSync } : state.projectSync,
                                        blockedProjectSync: beforeRemoval.blockedProjectSync[id] ? { ...state.blockedProjectSync, [id]: true } : state.blockedProjectSync,
                                    }));
                                    throw new Error("本地画布删除失败，请重试", { cause: error });
                                }
                                console.warn("画布已删除，但本地记录清理失败", error);
                            }
                            removed = true;
                            try {
                                const snapshots = await readCanvasProjectRecoverySnapshots(new Set([id]));
                                await Promise.all(snapshots.map(({ key }) => removeCanvasProjectRecoverySnapshot(key)));
                            } catch (error) {
                                console.warn("画布已删除，但恢复快照清理失败", error);
                            }
                        });
                    } catch (error) {
                        if (!removed) throw error;
                    } finally {
                        deletingProjects.delete(id);
                        if (resumeSave && isCurrent()) {
                            const sync = get().projectSync[id];
                            if (sync && !sync.conflict && !sync.pauseReason && !sync.offline && !releasedEditors.has(id) && !isProjectSyncBlocked(id) && hasUnsyncedChanges(sync)) scheduleSave(id);
                        }
                    }
                };

                return {
                    hydrated: false,
                    bootstrapStatus: "loading",
                    bootstrapError: null,
                    bootstrapRetry: null,
                    readyForCanvasMutations: false,
                    canonicalGeneration: 0,
                    projects: [],
                    summaries: [],
                    summariesLoaded: false,
                    projectSync: {},
                    blockedProjectSync: {},
                    syncScope: null,
                    syncEnabled: false,
                    hydrate: async (scope = CANVAS_GUEST_SCOPE) => {
                        if (get().hydrated) return;
                        store.persist.setOptions({ name: `${CANVAS_STORE_KEY}:${scope}` });
                        try {
                            await store.persist.rehydrate();
                        } finally {
                            const guest = !scope || scope === CANVAS_GUEST_SCOPE;
                            const projectSync = restoredSync(get().projectSync);
                            const blockedProjectSync =
                                typeof window === "undefined"
                                    ? {}
                                    : Object.fromEntries(
                                          Object.entries(projectSync)
                                              .filter(([, sync]) => hasUnsyncedChanges(sync))
                                              .map(([id]) => [id, true as const]),
                                      );
                            set({ projectSync, blockedProjectSync, hydrated: true, syncScope: scope, syncEnabled: false, bootstrapStatus: guest ? "ready" : "loading", bootstrapError: null, readyForCanvasMutations: guest });
                            if (!guest) {
                                const snapshots = await readCanvasProjectRecoverySnapshots(new Set(get().projects.map((p) => p.id)));
                                for (const snapshot of snapshots) {
                                    if (get().syncScope !== scope) break;
                                    try {
                                        await get().preserveProjectDraft(snapshot.project.id, snapshot.project);
                                        await removeCanvasProjectRecoverySnapshot(snapshot.key);
                                    } catch (error) {
                                        get().reportProjectRecoveryError(snapshot.project.id, error);
                                    }
                                }
                            }
                        }
                    },
                    markBootstrapUnavailable: (scope, error) => {
                        if (!scope || scope === CANVAS_GUEST_SCOPE || get().syncScope !== scope) return;
                        const message = error instanceof Error ? error.message : typeof error === "string" ? error : "画布同步启动失败";
                        set({ bootstrapStatus: isOnline() ? "error" : "offline", bootstrapError: message, readyForCanvasMutations: true, syncEnabled: false });
                    },
                    setBootstrapRetry: (bootstrapRetry) => set({ bootstrapRetry }),
                    retryBootstrap: async () => {
                        const retry = get().bootstrapRetry;
                        if (!retry) return;
                        const previous = { status: get().bootstrapStatus, error: get().bootstrapError, scope: get().syncScope };
                        set({ bootstrapStatus: "loading", bootstrapError: null });
                        try {
                            await retry();
                        } finally {
                            set((state) => (state.bootstrapStatus === "loading" && state.syncScope === previous.scope ? { bootstrapStatus: previous.status, bootstrapError: previous.error } : state));
                        }
                    },
                    startSync: (scope) => {
                        const enabled = Boolean(scope) && scope !== CANVAS_GUEST_SCOPE;
                        if (get().syncScope !== scope) {
                            sessionGeneration++;
                            ownedEditors.clear();
                            draftReaders.clear();
                        }
                        set({ syncScope: scope || null, syncEnabled: enabled, bootstrapStatus: "ready", bootstrapError: null, readyForCanvasMutations: true });
                        if (!enabled) return;
                        if (!subscribedToOnline) {
                            subscribeToBrowserOnline(() => get().retryPendingSaves());
                            subscribedToOnline = true;
                        }
                        get().retryPendingSaves();
                    },
                    setProjectSyncBlocked: (id, blocked) => {
                        if (!blocked) releasedEditors.delete(id);
                        if (blocked && !get().blockedProjectSync[id]) writerGenerations.set(id, (writerGenerations.get(id) || 0) + 1);
                        const timer = saveTimers.get(id);
                        if (blocked && timer) clearTimeout(timer);
                        if (blocked) saveTimers.delete(id);
                        set((state) => {
                            const blockedProjectSync = { ...state.blockedProjectSync };
                            if (blocked) blockedProjectSync[id] = true;
                            else delete blockedProjectSync[id];
                            return { blockedProjectSync };
                        });
                        const sync = get().projectSync[id];
                        if (!blocked && get().syncEnabled && sync && !sync.conflict && (sync.dirty || sync.pending)) scheduleSave(id);
                    },
                    registerProjectDraftReader: (id, reader) => {
                        draftReaders.set(id, reader);
                        return () => {
                            if (draftReaders.get(id) === reader) draftReaders.delete(id);
                        };
                    },
                    reportProjectPersistenceError: (id, error) => {
                        updateSync(id, (sync) => (sync ? { ...sync, dirty: true, error: `本地保存失败：${error instanceof Error ? error.message : String(error)}` } : sync));
                    },
                    reportProjectRecoveryError: (id, error) => {
                        updateSync(id, (sync) => (sync ? { ...sync, error: `本地备份失败：${error instanceof Error ? error.message : String(error)}` } : sync));
                    },
                    preserveProjectDraft: (id, source) => {
                        const state = get(),
                            scope = state.syncScope;
                        const original = source || state.projects.find((p) => p.id === id);
                        if (!original || original.id !== id || !scope) return Promise.resolve(null);
                        const snapshot = structuredClone(original);
                        const key = JSON.stringify([scope, id, snapshot]);
                        const existing = backupWrites.get(key);
                        if (existing && state.projects.some((p) => p.id === existing.id))
                            return existing.write.then(async (copyId) => {
                                if (get().syncScope !== scope) throw new Error("画布账号已变更，请重新进入");
                                // Another tab may have deleted a completed backup. Its in-memory
                                // presence alone cannot authorize replacing the original draft.
                                const projects = await get().readPersistedProjects();
                                if (projects.some((p) => p.id === copyId)) return copyId;
                                if (backupWrites.get(key) === existing) backupWrites.delete(key);
                                return get().preserveProjectDraft(id, snapshot);
                            });
                        const copyId = nanoid();
                        const copy = createCanvasProjectCopy(snapshot, { id: copyId, title: `${Array.from(snapshot.title).slice(0, 122).join("")}（冲突副本）`, now: new Date().toISOString() });
                        const saving = (async () => {
                            set((state) => ({ projects: [...state.projects, copy], projectSync: { ...state.projectSync, [copyId]: { ...cleanSyncState(null), dirty: true, pending: true } } }));
                            await persistence.waitForLatestWrite();
                            if (get().syncScope !== scope) return copyId;
                            queueChange(copyId);
                            return copyId;
                        })();
                        backupWrites.set(key, { id: copyId, write: saving });
                        void saving.catch(() => {
                            backupWrites.delete(key);
                        });
                        return saving;
                    },
                    setProjectEditorOwned: (id, owned) => {
                        if (owned) ownedEditors.add(id);
                        else ownedEditors.delete(id);
                    },
                    withProjectMutation: async (ids, action) => {
                        const scope = get().syncScope;
                        const unlocked = ids.filter((id) => !ownedEditors.has(id));
                        return withCanvasProjectLocks(unlocked, writeTracer.next("retry").tabId, async () => {
                            try {
                                for (const id of unlocked) {
                                    get().setProjectSyncBlocked(id, true);
                                    await get().reloadProjectFromStorage(id);
                                    if (get().syncScope !== scope) throw new Error("画布账号已变更，请重新进入");
                                    get().setProjectSyncBlocked(id, false);
                                }
                                const result = await action();
                                await persistence.waitForLatestWrite();
                                for (const id of unlocked) await get().retryPendingSaves(id);
                                return result;
                            } finally {
                                for (const id of unlocked) get().releaseProjectEditor(id);
                                await persistence.waitForLatestWrite();
                            }
                        });
                    },
                    waitForLocalPersistence: () => persistence.waitForLatestWrite(),
                    readPersistedProjects: async (): Promise<CanvasProject[]> => {
                        await persistence.waitForLatestWrite();
                        const name = store.persist.getOptions().name!;
                        return localStorage.readProjects ? localStorage.readProjects(name) : get().projects;
                    },
                    reloadProjectFromStorage: async (id, isCurrent) => {
                        const scope = get().syncScope;
                        await persistence.waitForLatestWrite();
                        if (isCurrent && !isCurrent()) return;
                        const name = store.persist.getOptions().name!;
                        const record = localStorage.readProject ? await localStorage.readProject(name, id) : null;
                        if (isCurrent && !isCurrent()) return;
                        if (get().syncScope !== scope) throw new Error("画布账号已变更，请重新进入");
                        if (!record) return;
                        set((state) => {
                            const projectSync = { ...state.projectSync };
                            if (record.sync) projectSync[id] = record.sync;
                            else delete projectSync[id];
                            const current = state.projects.find((p) => p.id === id);
                            if (sameCanvasJSON(current, record.project) && sameCanvasJSON(state.projectSync[id], record.sync)) return state;
                            return { projects: [...state.projects.filter((p) => p.id !== id), ...(record.project ? [record.project] : [])], projectSync, canonicalGeneration: state.canonicalGeneration + 1 };
                        });
                    },
                    releaseProjectEditor: (id) => {
                        releasedEditors.add(id);
                        writerGenerations.set(id, (writerGenerations.get(id) || 0) + 1);
                        const timer = saveTimers.get(id);
                        if (timer) clearTimeout(timer);
                        saveTimers.delete(id);
                        set((state) => {
                            const blockedProjectSync = { ...state.blockedProjectSync };
                            delete blockedProjectSync[id];
                            const current = state.projectSync[id];
                            return { blockedProjectSync, projectSync: current?.saving ? { ...state.projectSync, [id]: { ...current, saving: false, dirty: true, pending: true } } : state.projectSync };
                        });
                    },
                    adoptImportedProjects: (records, snapshots) => {
                        set((state) => {
                            const projectSync = { ...state.projectSync };
                            for (const record of records) {
                                const snapshot = snapshots.get(record.id);
                                const currentProject = state.projects.find((project) => project.id === record.id);
                                if (snapshot && currentProject === snapshot) {
                                    projectSync[record.id] = cleanSyncState(record.revision);
                                    continue;
                                }
                                const current = projectSync[record.id];
                                if (!currentProject) continue;
                                const pending = pendingSyncState(current);
                                projectSync[record.id] = { ...pending, serverRevision: record.revision, dirty: true, pending: !pending.conflict, saving: false };
                            }
                            return { projectSync };
                        });
                        if (records.length) get().replaceProjectsFromServer(records);
                    },
                    applyLegacyImageNormalization: (id, capturedNodes, normalizedNodes) => {
                        if (isProjectSyncBlocked(id)) return false;
                        const state = get();
                        const project = state.projects.find((item) => item.id === id);
                        if (!project) return false;
                        const merged = mergeNormalizedLegacyNodes(project.nodes, capturedNodes, normalizedNodes);
                        const complete = merged.complete;
                        if (merged.nodes !== project.nodes) {
                            set({ projects: state.projects.map((item) => (item.id === id ? { ...item, nodes: merged.nodes, updatedAt: new Date().toISOString() } : item)), projectSync: changedSync(state, id) });
                            queueChange(id);
                        }
                        return complete;
                    },
                    recoverLegacyDeletes: async (records) => {
                        const ids = Object.keys(get().projectSync).filter((id) => get().projectSync[id]?.operation === "delete");
                        if (!ids.length) return 0;
                        await Promise.all(ids.map((id) => get().reloadProjectFromStorage(id)));
                        const legacyIds = ids.filter((id) => get().projectSync[id]?.operation === "delete");
                        const remote = new Map(records.map((record) => [record.id, record]));
                        const recovered = new Set(legacyIds);
                        set((state) => {
                            const projectSync = { ...state.projectSync };
                            const blockedProjectSync = { ...state.blockedProjectSync };
                            const summaries = state.summaries.filter((summary) => !recovered.has(summary.id));
                            for (const id of legacyIds) {
                                delete projectSync[id];
                                delete blockedProjectSync[id];
                                const summary = remote.get(id);
                                if (summary) summaries.push(summary);
                            }
                            return { projectSync, blockedProjectSync, summaries, projects: state.projects.filter((project) => !recovered.has(project.id)) };
                        });
                        await persistence.waitForLatestWrite();
                        const count = legacyIds.filter((id) => remote.has(id)).length;
                        if (legacyIds.length) console.info("已处理旧版画布待删除记录", { restored: count, cleared: legacyIds.length });
                        return count;
                    },
                    mergeProjectSummaries: (records) => {
                        catalogGeneration++;
                        set((state) => {
                            const projectSync = { ...state.projectSync };
                            const summaries = records.map(({ id, title, revision, createdAt, updatedAt, nodeCount, connectionCount }) => {
                                // A catalog revision is never the base of an existing local document.
                                if (!hasUnsyncedChanges(projectSync[id]) && !state.projects.some((project) => project.id === id)) projectSync[id] = cleanSyncState(revision);
                                return { id, title, revision, createdAt, updatedAt, nodeCount, connectionCount };
                            });
                            return { summaries, summariesLoaded: true, projectSync };
                        });
                    },
                    replaceProjectsFromServer: (records, notifyEditor = true) => {
                        set((state) => {
                            const projects = new Map(state.projects.map((project) => [project.id, project]));
                            const summaries = new Map(state.summaries.map((summary) => [summary.id, summary]));
                            const projectSync = { ...state.projectSync };
                            for (const record of records) {
                                const metadata = projectSync[record.id];
                                const local = projects.get(record.id);
                                summaries.set(record.id, summarizeCanvasProject(record));
                                if (hasUnsyncedChanges(metadata)) {
                                    if (metadata?.serverRevision === null && !metadata.conflict) projectSync[record.id] = { ...metadata, serverRevision: record.revision };
                                    continue;
                                }
                                projects.set(record.id, local ? preserveLocalImageUploads(localProject(record), local) : localProject(record));
                                projectSync[record.id] = cleanSyncState(record.revision);
                            }
                            return { projects: [...projects.values()], summaries: [...summaries.values()], projectSync, canonicalGeneration: state.canonicalGeneration + (notifyEditor ? 1 : 0) };
                        });
                    },
                    ensureProjectDetail: async (id, options = {}) => {
                        const initial = get();
                        const scope = initial.syncScope;
                        const local = initial.projects.find((project) => project.id === id);
                        const sync = initial.projectSync[id];
                        const summary = initial.summaries.find((item) => item.id === id);
                        if (sync?.operation === "delete") throw new Error("画布已删除或正在删除");
                        if (local && (hasUnsyncedChanges(sync) || sync?.serverRevision === null || !scope || scope === CANVAS_GUEST_SCOPE || !initial.syncEnabled)) return local;
                        if (local && !options.revalidate && sync?.serverRevision != null && (!summary || summary.revision <= sync.serverRevision)) return local;
                        const key = JSON.stringify([scope, id]);
                        const existing = detailLoads.get(key);
                        if (existing) return existing;
                        const generation = detailGenerations.get(id) || 0;
                        const catalog = catalogGeneration;
                        const load = (async () => {
                            const record = await api.get(id);
                            const state = get();
                            const latest = state.projects.find((project) => project.id === id);
                            const current = state.projectSync[id];
                            if (state.syncScope !== scope || (detailGenerations.get(id) || 0) !== generation || current?.operation === "delete") throw new Error("画布加载已失效，请重试");
                            if (catalogGeneration !== catalog && state.summariesLoaded && !state.summaries.some((item) => item.id === id)) throw new Error("画布加载已失效，请重试");
                            if (latest && (latest !== local || hasUnsyncedChanges(current))) return latest;
                            if (record.id !== id || !Array.isArray(record.document?.nodes) || !Array.isArray(record.document?.connections)) throw new Error("画布详情数据无效");
                            const knownRevision = state.summaries.find((item) => item.id === id)?.revision ?? 0;
                            if (record.revision < knownRevision || record.revision < (current?.serverRevision ?? 0)) throw new Error("画布版本已更新，请重新加载");
                            get().replaceProjectsFromServer([record], false);
                            return get().projects.find((project) => project.id === id)!;
                        })();
                        detailLoads.set(key, load);
                        try {
                            return await load;
                        } finally {
                            if (detailLoads.get(key) === load) detailLoads.delete(key);
                        }
                    },
                    refreshProjectFromServer: async (id) => {
                        if (!get().syncEnabled) return;
                        const scope = get().syncScope;
                        const generation = (detailGenerations.get(id) || 0) + 1;
                        detailGenerations.set(id, generation);
                        const isCurrent = () => get().syncScope === scope && detailGenerations.get(id) === generation;
                        const currentTimer = saveTimers.get(id);
                        if (currentTimer) clearTimeout(currentTimer);
                        saveTimers.delete(id);
                        refreshing.set(id, generation);
                        try {
                            await inFlightDone.get(id);
                            if (!isCurrent()) throw new Error("画布刷新已失效，请重试");
                            const record = await api.get(id);
                            if (!isCurrent()) throw new Error("画布刷新已失效，请重试");
                            const serverProject = localProject(record);
                            for (let attempt = 0; ; attempt++) {
                                const local = get().projects.find((p) => p.id === id);
                                if (!local) break;
                                const snapshot = { ...local, ...(draftReaders.get(id)?.() || {}) };
                                const differs = snapshot.title !== serverProject.title || !sameCanvasJSON(canvasDocument(snapshot), canvasDocument(serverProject)) || snapshot.nodes.some(isLocalImageUploadNode);
                                if (!differs) break;
                                if (attempt >= 4) throw new Error("画布仍在变化，请停止编辑后重试加载服务器版本");
                                await get().preserveProjectDraft(id, snapshot);
                                if (!isCurrent()) throw new Error("画布刷新已失效，请重试");
                                const latest = get().projects.find((p) => p.id === id);
                                if (latest && sameCanvasJSON(snapshot, { ...latest, ...(draftReaders.get(id)?.() || {}) })) break;
                            }
                            set((state) => {
                                const index = state.projects.findIndex((item) => item.id === id);
                                const project = index >= 0 ? preserveLocalImageUploads(serverProject, state.projects[index]!) : serverProject;
                                const projects = [...state.projects];
                                if (index >= 0) projects[index] = project;
                                else projects.unshift(project);
                                return {
                                    projects,
                                    summaries: [...state.summaries.filter((item) => item.id !== id), summarizeCanvasProject(record)],
                                    projectSync: { ...state.projectSync, [id]: cleanSyncState(record.revision) },
                                    canonicalGeneration: state.canonicalGeneration + 1,
                                };
                            });
                            await persistence.waitForLatestWrite();
                        } catch (error) {
                            if (isCurrent()) updateSync(id, (current) => (current ? { ...current, saving: false, error: error instanceof Error ? error.message : "画布刷新失败" } : current));
                            throw error;
                        } finally {
                            if (refreshing.get(id) === generation) refreshing.delete(id);
                        }
                    },
                    retryPendingSaves: async (projectId) => {
                        if (!get().syncEnabled || !isOnline()) return;
                        const scope = get().syncScope,
                            session = sessionGeneration;
                        const pending = Object.entries(get().projectSync).filter(([id]) => !projectId || id === projectId);
                        for (const [id] of pending) {
                            const metadata = get().projectSync[id];
                            if (!metadata || metadata.operation === "delete" || deletingProjects.has(id) || get().blockedProjectSync[id] || metadata.conflict || metadata.pauseReason === "recovery" || (metadata.pauseReason && !projectId) || (!metadata.dirty && !metadata.pending && !metadata.unknownRequest)) continue;
                            if (get().syncScope !== scope || sessionGeneration !== session) return;
                            updateSync(id, (current) => {
                                if (!current) return current;
                                const { pauseReason: _, ...next } = current;
                                return { ...next, offline: false, ...(!current.unknownRequest && current.offline && current.serverRevision !== null ? { needsRevalidation: true } : {}) };
                            });
                            await saveProject(id);
                        }
                    },
                    createProject: (title = "未命名画布") => {
                        const now = new Date().toISOString();
                        const id = nanoid();
                        const project: CanvasProject = {
                            id,
                            title,
                            createdAt: now,
                            updatedAt: now,
                            nodes: [],
                            maskResources: {},
                            connections: [],
                            backgroundMode: "lines",
                            showImageInfo: false,
                            viewport: initialViewport,
                        };
                        set((state) => ({ projects: [project, ...state.projects], projectSync: changedSync(state, id) }));
                        queueChange(id);
                        return id;
                    },
                    duplicateProject: (sourceId) => {
                        const source = get().projects.find((project) => project.id === sourceId);
                        if (!source) return null;
                        const now = new Date().toISOString();
                        const id = nanoid();
                        const project = createCanvasProjectCopy(source, {
                            id,
                            title: nextCanvasProjectCopyTitle(
                                source.title,
                                selectCanvasProjectSummaries(get()).map((item) => item.title),
                            ),
                            now,
                        });
                        set((state) => ({ projects: [project, ...state.projects], projectSync: changedSync(state, id) }));
                        queueChange(id);
                        return id;
                    },
                    openProject: (id) => get().projects.find((item) => item.id === id) || null,
                    renameProject: (id, title) => {
                        if (isProjectSyncBlocked(id)) return;
                        const current = get().projects.find((project) => project.id === id);
                        if (!current) return;
                        const nextTitle = title.trim() || current.title;
                        if (nextTitle === current.title) return;
                        set((state) => ({
                            projects: state.projects.map((project) => {
                                if (project.id !== id) return project;
                                return { ...project, title: nextTitle, updatedAt: new Date().toISOString() };
                            }),
                            projectSync: changedSync(state, id),
                        }));
                        queueChange(id);
                    },
                    deleteProjectsConfirmed: async (ids) => {
                        const result: CanvasDeleteResult = { deleted: [], failed: [] };
                        for (const id of new Set(ids)) {
                            try {
                                await deleteProject(id);
                                result.deleted.push(id);
                            } catch (error) {
                                result.failed.push({ id, reason: error instanceof Error ? error.message : "删除画布失败，请重试" });
                            }
                        }
                        return result;
                    },
                    updateProject: (id, patch) => {
                        if (isProjectSyncBlocked(id)) return;
                        const current = get().projects.find((project) => project.id === id);
                        if (!current || !canvasProjectPatchChanges(current, patch)) return;
                        const nextProject: CanvasProject = { ...current, ...patch, updatedAt: new Date().toISOString() };
                        const changesServerDocument = !sameCanvasJSON(canvasDocument(current), canvasDocument(nextProject));
                        set((state) => ({
                            projects: state.projects.map((project) => {
                                if (project.id !== id) return project;
                                return nextProject;
                            }),
                            projectSync: changesServerDocument ? changedSync(state, id) : state.projectSync,
                        }));
                        if (changesServerDocument) queueChange(id);
                    },
                };
            },
            {
                name: `${CANVAS_STORE_KEY}:${CANVAS_GUEST_SCOPE}`,
                storage: persistence.storage,
                skipHydration: true,
                partialize: (state) =>
                    ({
                        projects: state.projects,
                        summaries: state.summaries,
                        projectSync: state.projectSync,
                        blockedProjectSync: state.blockedProjectSync,
                    }) as StorageValue<CanvasStore>["state"],
            },
        ),
    );

    return store;
}

export const useCanvasStore = createCanvasStore();
