import { saveAs } from "file-saver";
import { getVideoDownloadAccess } from "./api/video-media";
import { createDownloadQueue } from "./download-queue";
import { appApiPath } from "@/lib/app-path";

export type VideoDownloadTarget = { mediaId?: string; localURL?: string; filename: string };

export async function prepareVideoDownload({ mediaId, localURL, filename }: VideoDownloadTarget, signal?: AbortSignal) {
    if (!mediaId) {
        if (!localURL?.startsWith("blob:")) throw new Error("视频尚未就绪");
        return () => saveAs(localURL, filename);
    }
    const { url } = await getVideoDownloadAccess(mediaId, filename, signal);
    return () => issueVideoDownload(url);
}

export function issueVideoDownload(url: string) {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "视频下载";
    // Local media URLs are relative to the application's gateway mount.
    frame.src = url.startsWith("/api/") ? appApiPath(url) : url;
    document.body.appendChild(frame);
    // Attachment responses do not reliably emit a load event.
    setTimeout(() => frame.remove(), 120_000);
}

export async function downloadVideo(mediaId: string | undefined, localURL: string | undefined, filename: string) {
    const issue = await prepareVideoDownload({ mediaId, localURL, filename });
    issue();
}

export function createVideoDownloadQueue() {
    return createDownloadQueue(prepareVideoDownload, "视频下载失败");
}
