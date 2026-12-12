import { useCallback, useMemo, useState } from "react";
import { getRemoteImageAccess } from "@/services/image-storage";
import { fetchPublicImageAccess } from "@/services/api/public-images";
import { buildCanvasMediaTargets, useCanvasImageResources } from "../media/use-canvas-image-resources";
import type { CanvasNodeData } from "../types";

export function useCanvasSceneMedia({ nodes, nodeById, onScreenNodes, mediaPrefetchNodes, pinnedImageNodeIds, scale }: {
    nodes: CanvasNodeData[];
    nodeById: ReadonlyMap<string, CanvasNodeData>;
    onScreenNodes: CanvasNodeData[];
    mediaPrefetchNodes: CanvasNodeData[];
    pinnedImageNodeIds: ReadonlySet<string>;
    scale: number;
}) {
    const [configPreviewImageIds, setConfigPreviewImageIds] = useState<Record<string, string[]>>({});
    const handleConfigPreviewImagesChange = useCallback((configId: string, imageIds: string[]) => {
        setConfigPreviewImageIds((current) => {
            if (JSON.stringify(current[configId] || []) === JSON.stringify(imageIds)) return current;
            const next = { ...current };
            if (imageIds.length) next[configId] = imageIds;
            else delete next[configId];
            return next;
        });
    }, []);
    const configPreviewNodes = useMemo(() => {
        const ids = new Set(Object.entries(configPreviewImageIds).flatMap(([configId, imageIds]) => nodeById.has(configId) ? imageIds : []));
        return nodes.filter((node) => ids.has(node.id));
    }, [configPreviewImageIds, nodeById, nodes]);
    const canvasMediaTargets = useMemo(
        () => buildCanvasMediaTargets({ previewNodes: configPreviewNodes, onScreenNodes, prefetchNodes: mediaPrefetchNodes, pinnedNodes: nodes.filter((node) => pinnedImageNodeIds.has(node.id)) }),
        [configPreviewNodes, mediaPrefetchNodes, nodes, onScreenNodes, pinnedImageNodeIds],
    );
    const resolveCanvasMediaAccess = useCallback(async (node: CanvasNodeData) => {
        const mediaId = node.metadata?.mediaId;
        if (!mediaId) throw new Error("图片缺少媒体标识");
        return node.metadata?.publicImageId ? fetchPublicImageAccess(node.metadata.publicImageId) : getRemoteImageAccess(mediaId);
    }, []);
    const {
        resources: canvasImageResources,
        retry: retryCanvasImage,
        errors: canvasImageErrors,
        acknowledgeRendered: acknowledgeCanvasImageRendered,
    } = useCanvasImageResources({
        targets: canvasMediaTargets,
        scale,
        resolveAccess: resolveCanvasMediaAccess,
    });
    const canvasImageSource = useCallback(
        (node: CanvasNodeData) => {
            if (!node.metadata?.mediaId) return node.metadata?.content;
            const resource = canvasImageResources.get(node.id);
            return resource?.mediaId === node.metadata.mediaId ? resource.url : undefined;
        },
        [canvasImageResources],
    );
    return { configPreviewImageIds, handleConfigPreviewImagesChange, canvasImageSource, canvasImageResources, canvasImageErrors, retryCanvasImage, acknowledgeCanvasImageRendered };
}
