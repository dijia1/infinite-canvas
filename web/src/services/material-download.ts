import { saveAs } from "file-saver";
import type { PublicImage } from "./api/public-images";
import type { MediaAsset } from "@/stores/use-asset-store";
import { createDownloadQueue } from "./download-queue";
import { imageDownloadFilename, readImageDownload, type ImageDownloadTarget } from "./image-download";
import { prepareVideoDownload, type VideoDownloadTarget } from "./video-download";

type MaterialDownload = ({ kind: "image" } & ImageDownloadTarget) | ({ kind: "video" } & VideoDownloadTarget);

export function materialDownloadTarget(item: MediaAsset | PublicImage): MaterialDownload {
    const filename = item.title.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/\.(jpe?g|png|webp|gif|avif|bmp|mp4)$/i, "") || "素材";
    if (!("kind" in item)) return { kind: "image", filename, publicImageId: item.id };
    const mediaId = typeof item.metadata?.mediaId === "string" ? item.metadata.mediaId : undefined;
    if (item.kind === "video") return { kind: "video", filename: filename + ".mp4", mediaId, localURL: item.data.url };
    const publicImageId = typeof item.metadata?.publicImageId === "string" ? item.metadata.publicImageId : undefined;
    return { kind: "image", filename, mediaId: publicImageId ? undefined : mediaId, publicImageId, storageKey: item.data.storageKey, mimeType: item.data.mimeType };
}

export function createMaterialDownloadQueue() {
    return createDownloadQueue(async (target: MaterialDownload, signal) => {
        if (target.kind === "video") return prepareVideoDownload(target, signal);
        const blob = await readImageDownload(target, signal);
        const filename = imageDownloadFilename(target, blob);
        return () => saveAs(blob, filename);
    }, "素材下载失败");
}
