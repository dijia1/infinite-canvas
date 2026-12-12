import { appApiPath } from "@/lib/app-path";
import type { CanvasProjectDetail, CanvasSummary } from "./canvas-projects";
import type { CanvasShareRecipient } from "./canvas-share";
import { uploadDirectlyToOSS } from "./direct-upload";
import { ApiRequestError, apiDelete, apiGet, apiPost, apiPut } from "./request";
import { prepareVideoUpload, type VideoMediaAccess } from "./video-media";

export type CanvasScope = { ownerUid: string; projectId: string };
export type SharedCanvasSummary = CanvasSummary & { ownerUid: string; ownerName: string; mine: boolean; viewerCount: number };
export type CanvasMaterial = {
    id: string;
    mediaId: string;
    publicImageId?: string;
    source: "upload" | "generated";
    filename: string;
    title: string;
    createdAt: string;
    contentType: string;
    duration: number;
    width: number;
    height: number;
    bytes: number;
    previewUrl?: string;
    uploader?: string;
    uploadedByMe?: boolean;
    referenced: boolean;
    canRemove: boolean;
    registrationMediaId?: string;
    favorited?: boolean;
};

const root = "/api/v1/canvas/shared";
function canvasPath(scope: CanvasScope) {
    return `${root}/${encodeURIComponent(scope.ownerUid)}/${encodeURIComponent(scope.projectId)}`;
}

export const sharedCanvasListKey = ["shared-canvas-list"] as const;
export const canvasRevisionKey = (scope: CanvasScope) => ["shared-canvas-revision", scope.ownerUid, scope.projectId] as const;
export const canvasMembersKey = (scope: CanvasScope) => ["shared-canvas-members", scope.ownerUid, scope.projectId] as const;
export const canvasMaterialsKey = (scope: CanvasScope, favorites = false) => ["canvas-materials", scope.ownerUid, scope.projectId, ...(favorites ? ["favorites"] : [])] as const;
export const fetchSharedCanvases = () => apiGet<SharedCanvasSummary[]>(root, undefined, { timeout: 10_000 });
export const fetchSharedCanvas = (scope: CanvasScope, signal?: AbortSignal) => apiGet<CanvasProjectDetail>(canvasPath(scope), undefined, { timeout: 15_000, signal });
export const fetchCanvasRevision = (scope: CanvasScope, signal?: AbortSignal) => apiGet<{ revision: number; shared: boolean; ownerName: string; materials: string; materialFavorites: string; materialFavoritesEnabled: boolean }>(`${canvasPath(scope)}/revision`, undefined, { timeout: 10_000, signal });
export const publishSharedCanvas = (scope: CanvasScope) => apiPost(`${canvasPath(scope)}/sharing`);
export const unpublishSharedCanvas = (scope: CanvasScope) => apiDelete(`${canvasPath(scope)}/sharing`);
export const fetchCanvasViewers = (scope: CanvasScope) => apiGet<CanvasShareRecipient[]>(`${canvasPath(scope)}/members`);
export const inviteCanvasViewers = (scope: CanvasScope, recipientUserUids: string[]) => apiPost(`${canvasPath(scope)}/members`, { recipientUserUids });
export const removeCanvasViewer = (scope: CanvasScope, uid: string) => apiDelete(`${canvasPath(scope)}/members/${encodeURIComponent(uid)}`);
export const fetchCanvasMaterials = (scope: CanvasScope, signal?: AbortSignal, favorites = false) => apiGet<CanvasMaterial[]>(`${canvasPath(scope)}/materials`, favorites ? { view: "favorites" } : undefined, { timeout: 20_000, signal });
export const removeCanvasMaterial = (scope: CanvasScope, id: string) => apiDelete(`${canvasPath(scope)}/materials/${encodeURIComponent(id)}`);
export function setCanvasMaterialFavorite(scope: CanvasScope, id: string, favorite: boolean) {
    const path = `${canvasPath(scope)}/materials/${encodeURIComponent(id)}/favorite`;
    return favorite ? apiPut(path, {}) : apiDelete(path);
}
export const isCanvasAccessRevoked = (error: unknown) => error instanceof ApiRequestError && (error.status === 403 || error.status === 404);

export function canvasMaterialURL(url: string) {
    return url.startsWith("/api/") ? appApiPath(url) : url;
}

function normalizeCanvasMediaAccess(access: VideoMediaAccess): VideoMediaAccess {
    return { ...access, url: canvasMaterialURL(access.url), previewUrl: access.previewUrl ? canvasMaterialURL(access.previewUrl) : undefined };
}

export const fetchCanvasFavoriteIDs = (scope: CanvasScope, signal: AbortSignal) =>
    apiGet<string[]>(canvasPath(scope) + "/favorite-ids", undefined, { signal });

export async function fetchCanvasGraphMedia(scope: CanvasScope, ids: string[], signal: AbortSignal) {
    const items = await apiPost<Record<string, VideoMediaAccess>>(`${canvasPath(scope)}/media-access`, { ids }, 20_000, signal);
    return new Map(Object.entries(items).map(([id, access]) => [id, normalizeCanvasMediaAccess(access)]));
}

// Local storage has no signed expiry. Compute each deadline once so
// adding an image cannot postpone renewal for an older one.
export function canvasMediaRefreshAt(access: VideoMediaAccess, updatedAt: number) {
    const expires = Date.parse(access.expiresAt || "");
    if (!(expires > 0)) return Infinity;
    const advance = Math.min(60_000, Math.max(0, expires - updatedAt) / 2);
    return Math.max(updatedAt + 5000, expires - advance);
}

export async function canvasMaterialAccess(scope: CanvasScope, id: string, download = false, signal?: AbortSignal, filename?: string) {
    const path = `${canvasPath(scope)}/materials/${encodeURIComponent(id)}/access`;
    const access = await apiGet<VideoMediaAccess>(path, download ? { download: "1", filename } : undefined, { timeout: 20_000, signal });
    return normalizeCanvasMediaAccess(access);
}

export async function uploadCanvasMaterial(scope: CanvasScope, file: File, onProgress: (percent: number) => void) {
    const isVideo = file.type.startsWith("video/");
    const metadata = isVideo ? await prepareVideoUpload(file) : undefined;
    const path = `${canvasPath(scope)}/material-uploads`;
    const intent = await apiPost<{ mode: "direct" | "proxy"; id: string; uploadUrl: string }>(path, {
        filename: file.name, contentType: file.type, bytes: file.size,
    });
    if (intent.mode === "proxy") {
        if (isVideo) throw new Error("视频上传需要 OSS 存储");
        const form = new FormData();
        form.append("image", file);
        return apiPost<{ mediaId: string }>(`${path}/image`, form, 60_000);
    }
    await uploadDirectlyToOSS(intent.uploadUrl, file, { onProgress });
    return apiPost<{ mediaId: string }>(`${path}/${encodeURIComponent(intent.id)}/complete`, metadata, 80_000);
}
