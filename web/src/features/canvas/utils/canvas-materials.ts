import type { CanvasMaterial } from "@/services/api/shared-canvas";
import { mediaIdFromImageStorageKey } from "@/services/image-storage";
import type { MediaAsset } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "../types";

export function nodeMaterialID(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return;
    const meta = node.metadata;
    if (meta?.publicImageId) return `public:${meta.publicImageId}`;
    return meta?.mediaId || mediaIdFromImageStorageKey(meta?.storageKey);
}

export function locateCanvasMaterial(id: string, nodes: CanvasNodeData[], viewport: ViewportTransform, screen: { width: number; height: number }, visibleWidth = screen.width) {
    // The library covers the left edge, so the visible area ends at the screen's right edge.
    const centerX = screen.width - visibleWidth / 2;
    const x = (centerX - viewport.x) / viewport.k;
    const y = (screen.height / 2 - viewport.y) / viewport.k;
    let match: CanvasNodeData | undefined;
    let bestDistance = Infinity;
    for (const node of nodes) {
        if (nodeMaterialID(node) !== id) continue;
        const distance = (node.position.x + node.width / 2 - x) ** 2 + (node.position.y + node.height / 2 - y) ** 2;
        if (distance < bestDistance) {
            bestDistance = distance;
            match = node;
        }
    }
    if (!match) return;
    return { id: match.id, viewport: {
        k: viewport.k,
        x: centerX - (match.position.x + match.width / 2) * viewport.k,
        y: screen.height / 2 - (match.position.y + match.height / 2) * viewport.k,
    } };
}

export function canvasMaterialAsAsset(item: CanvasMaterial): MediaAsset {
    const shared = {
        id: item.id, title: item.title || item.filename, coverUrl: "", tags: [],
        createdAt: item.createdAt, updatedAt: item.createdAt, metadata: { mediaId: item.mediaId },
    };
    const dimensions = { width: item.width, height: item.height, bytes: item.bytes, mimeType: item.contentType };
    return item.contentType.startsWith("video/")
        ? { ...shared, kind: "video", data: { ...dimensions, duration: item.duration, url: "" } }
        : { ...shared, kind: "image", data: { ...dimensions, dataUrl: "" } };
}
