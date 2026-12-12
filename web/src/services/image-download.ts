import { saveAs } from "file-saver";
import { appApiPath } from "@/lib/app-path";
import { fetchPublicImageAccess } from "./api/public-images";
import { createDownloadQueue, type DownloadQueueTiming } from "./download-queue";
import { imageBlobFromResponse } from "./image-blob";
import { getImageBlob, imageStorageKeyForMedia, loadMediaImage, mediaIdFromImageStorageKey, resolveRemoteImage } from "./image-storage";

export type ImageDownloadTarget = { filename: string; mediaId?: string; storageKey?: string; url?: string; publicImageId?: string; mimeType?: string };
export type { DownloadState as ImageDownloadState } from "./download-queue";

export async function readImageDownload(target: ImageDownloadTarget, signal: AbortSignal): Promise<Blob> {
    if (target.storageKey) {
        const cachedMediaId = mediaIdFromImageStorageKey(target.storageKey);
        const cached = await getImageBlob(cachedMediaId ? imageStorageKeyForMedia(cachedMediaId) : target.storageKey);
        if (cached) return cached;
    }
    if (target.url) return imageBlobFromResponse(await fetch(appApiPath(target.url), { signal }));
    const mediaId = target.mediaId || mediaIdFromImageStorageKey(target.storageKey);
    if (mediaId) {
        const image = await loadMediaImage(mediaId, () => resolveRemoteImage(mediaId), { signal });
        const blob = await getImageBlob(image.storageKey);
        if (blob) return blob;
    } else if (target.publicImageId) {
        const id = target.publicImageId;
        const access = await fetchPublicImageAccess(id, signal);
        signal.throwIfAborted();
        const image = await loadMediaImage(access.mediaId, access.url, { signal });
        const blob = await getImageBlob(image.storageKey);
        if (blob) return blob;
    }
    throw new Error("图片原图不可用");
}

export function imageDownloadFilename(target: ImageDownloadTarget, blob: Blob) {
    const mime = (blob.type || target.mimeType || "").toLowerCase().split(";")[0]!.trim();
    const extension = mime === "image/jpeg" ? "jpg" : mime.replace(/^image\//, "").replace(/\+xml$/, "");
    if (!mime.startsWith("image/") || !/^[a-z0-9]+$/.test(extension)) throw new Error("无法识别图片格式");
    return `${target.filename}.${extension}`;
}

export function createImageDownloadQueue({ read = readImageDownload, save = saveAs, ...timing }: DownloadQueueTiming & {
    read?: (target: ImageDownloadTarget, signal: AbortSignal) => Promise<Blob>;
    save?: (blob: Blob, filename: string) => void;
} = {}) {
    return createDownloadQueue(async (target: ImageDownloadTarget, signal) => {
        const blob = await read(target, signal);
        signal.throwIfAborted();
        const filename = imageDownloadFilename(target, blob);
        return () => save(blob, filename);
    }, "图片读取失败", timing);
}

export type ImageDownloadQueue = ReturnType<typeof createImageDownloadQueue>;
