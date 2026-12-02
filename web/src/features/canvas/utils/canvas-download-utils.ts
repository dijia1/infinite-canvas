import { CanvasNodeType, type CanvasNodeData } from "../types.ts";
import type { ImageDownloadTarget } from "@/services/image-download";
import type { VideoDownloadTarget } from "@/services/video-download";

export function selectedDownloadableImageNodes(nodes: CanvasNodeData[], selectedNodeIds: Set<string>) {
    return nodes.filter((node) => node.type === CanvasNodeType.Image && selectedNodeIds.has(node.id) && Boolean(node.metadata?.content || node.metadata?.storageKey || node.metadata?.mediaId || node.metadata?.publicImageId));
}

export function canvasImageDownloadTargets(nodes: readonly CanvasNodeData[]): ImageDownloadTarget[] {
    return nodes.filter(node => node.type === CanvasNodeType.Image && node.metadata).map(node => ({
        filename: `canvas-image-${node.id}`,
        mediaId: node.metadata!.mediaId,
        storageKey: node.metadata!.storageKey,
        url: node.metadata!.content,
        publicImageId: node.metadata!.publicImageId,
        mimeType: node.metadata!.mimeType,
    }));
}

export function canvasVideoDownloadSelection(nodes: readonly CanvasNodeData[], selectedNodeIds: ReadonlySet<string>, isBusy: (nodeId: string) => boolean) {
    const targets: VideoDownloadTarget[] = [];
    let skipped = 0;
    for (const node of nodes) {
        if (node.type !== CanvasNodeType.Video || !selectedNodeIds.has(node.id)) continue;
        const metadata = node.metadata;
        if (!metadata || metadata.status === "loading" || metadata.status === "error" || metadata.localUploadState ||
            metadata.videoMuteRequestId || isBusy(node.id) || (!metadata.mediaId && !metadata.content?.startsWith("blob:"))) {
            skipped++;
            continue;
        }
        targets.push({
            filename: `canvas-video-${node.id}.mp4`,
            mediaId: metadata.mediaId,
            localURL: metadata.mediaId ? undefined : metadata.content,
        });
    }
    return { targets, skipped };
}
