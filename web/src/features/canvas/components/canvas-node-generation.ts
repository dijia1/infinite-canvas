import { imageToDataUrl, type UploadedImage } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import { normalizeImageMask } from "@/lib/image-mask/mask-utils";
import { resolveCanvasNodeMask, type CanvasMaskResources } from "../image-mask/mask-resources";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../types";

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos?: { nodeId?: string; mediaId?: string; duration?: number; storageKey?: string; url?: string }[];
    textCount: number;
    imageCount: number;
};

export type NodeGenerationInput = {
    nodeId: string;
    type: "text" | "image" | "video";
    title: string;
    text?: string;
    image?: ReferenceImage;
    video?: { nodeId?: string; mediaId?: string; duration?: number; storageKey?: string; url?: string };
};

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string, maskResources?: CanvasMaskResources): NodeGenerationContext {
    const inputs = buildNodeGenerationInputs(nodeId, nodes, connections, maskResources);
    const upstreamText = inputs
        .map((input) => input.text)
        .filter(Boolean)
        .join("\n\n");
    const referenceImages = inputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));

    return {
        prompt: upstreamText ? `${prompt}\n\n${upstreamText}` : prompt,
        referenceImages,
        referenceVideos: inputs.flatMap((input) => (input.video ? [input.video] : [])),
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
    };
}

export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], maskResources?: CanvasMaskResources): NodeGenerationInput[] {
    const nodeById = new Map(nodes.map(node => [node.id, node]));
    return generationInputsFromSources(orderedSources(nodeId, nodeById, indexCanvasConnections(connections)), maskResources);
}

export function generationInputsFromSources(sources: CanvasNodeData[], maskResources?: CanvasMaskResources): NodeGenerationInput[] {
    return sources.flatMap((node): NodeGenerationInput[] => {
        if (node.type === CanvasNodeType.Video)
            return [{ nodeId: node.id, type: "video", title: node.title, video: { nodeId: node.id, mediaId: node.metadata?.mediaId, duration: node.metadata?.duration, storageKey: node.metadata?.storageKey, url: node.metadata?.content } }];
        const image = readReferenceImage(node, maskResources);
        if (image) return [{ nodeId: node.id, type: "image" as const, title: node.title, image }];
        const text = readNodeTextInput(node);
        if (text) return [{ nodeId: node.id, type: "text" as const, title: node.title, text }];
        return [];
    });
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext, loadOriginalMedia?: (mediaId: string) => Promise<UploadedImage>) {
    if (context.referenceImages.length > 0 && context.referenceImages.every((image) => image.mediaId)) return context;
    return {
        ...context,
        referenceImages: await Promise.all(
            context.referenceImages.map(async (image) => {
                const loaded = !image.dataUrl && image.mediaId && loadOriginalMedia ? await loadOriginalMedia(image.mediaId) : undefined;
                const reference = loaded ? { ...image, storageKey: loaded.storageKey, url: loaded.url } : image;
                const dataUrl = await imageToDataUrl(reference);
                if (!dataUrl) throw new Error("参考图片无法恢复");
                return { ...reference, dataUrl };
            }),
        ),
    };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function readReferenceImage(node: CanvasNodeData, maskResources?: CanvasMaskResources): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image || (!node.metadata?.content && !node.metadata?.mediaId)) return null;
    const mask = node.metadata?.sourceNodeId ? undefined : resolveCanvasNodeMask(node, maskResources) || normalizeImageMask(node.metadata.imageMask);
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: node.metadata.mimeType || "image/png",
        dataUrl: node.metadata.content || "",
        storageKey: node.metadata.storageKey,
        ...(node.metadata.mediaId ? { mediaId: node.metadata.mediaId } : {}),
        ...(node.metadata.naturalWidth && node.metadata.naturalHeight ? { width: node.metadata.naturalWidth, height: node.metadata.naturalHeight } : {}),
        ...(mask ? { mask } : {}),
        ...(mask && node.metadata?.maskId ? { maskId: node.metadata.maskId, sourceNodeId: node.id } : {}),
    };
}

export function indexCanvasConnections(connections: readonly CanvasConnection[]) {
    const incident = new Map<string, CanvasConnection[]>();
    for (const edge of connections) {
        for (const id of [edge.fromNodeId, edge.toNodeId]) {
            const edges = incident.get(id);
            if (edges) edges.push(edge);
            else incident.set(id, [edge]);
            if (edge.fromNodeId === edge.toNodeId) break;
        }
    }
    return incident;
}

export function orderedSources(id: string, nodes: ReadonlyMap<string, CanvasNodeData>, incident: ReadonlyMap<string, CanvasConnection[]>) {
    const sources: CanvasNodeData[] = [];
    for (const edge of incident.get(id) ?? []) {
        const source = edge.toNodeId === id && nodes.get(edge.fromNodeId);
        if (source) sources.push(source);
    }
    const order = nodes.get(id)?.metadata?.inputOrder;
    if (!order?.length) return sources;
    const remaining = new Map(sources.map(node => [node.id, node]));
    const ordered: CanvasNodeData[] = [];
    for (const key of order) {
        const source = remaining.get(key);
        if (source) ordered.push(source);
    }
    for (const key of order) remaining.delete(key);
    return [...ordered, ...sources.filter(node => remaining.has(node.id))];
}
