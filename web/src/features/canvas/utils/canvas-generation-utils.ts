import { reconcileVideoConfig, type VideoModelStatus } from "@/lib/video-config";
import { imageOutputSettings, normalizeImageBackground, normalizeImageOutputFormat } from "@/lib/image-output-config.ts";
import { normalizePersistedAiConfig, type AiConfig } from "@/lib/ai-config";
import type { ReferenceImage } from "@/types/image";
import { resolveCanvasNodeMask, type CanvasMaskResources } from "../image-mask/mask-resources";
import { CanvasNodeType, type CanvasConnection, type CanvasImageGenerationType, type CanvasNodeData, type CanvasNodeMetadata } from "../types.ts";

type NodeGenerationInput = {
    nodeId: string;
    type: "text" | "image" | "video";
    title: string;
    text?: string;
    image?: ReferenceImage;
};

export type CanvasAngleParameters = {
    horizontalAngle: number;
    pitchAngle: number;
    cameraDistance: number;
    wideAngle: boolean;
};

export function withoutLegacyModel(metadata: CanvasNodeMetadata | undefined): CanvasNodeMetadata {
    const current = { ...metadata } as Record<string, unknown>;
    delete current.model;
    return current as CanvasNodeMetadata;
}

export function replaceNodeWithUploadedVideo(node: CanvasNodeData, title: string, metadata: CanvasNodeMetadata, size?: { width: number; height: number }): CanvasNodeData {
    const inputMetadata = withoutLegacyModel(node.metadata);
    // Uploaded replacements are inputs and must detach from both task observers.
    for (const key of ["generationMode", "generationType", "imageProviderName", "imageTaskId", "imageTaskClientRequestId", "videoProviderName", "videoTaskId", "videoTaskClientRequestId", "videoTaskStatus", "videoTaskProgress"] as const) delete inputMetadata[key];
    for (const key of ["videoMuteRequestId", "videoOriginalMediaId", "videoMutedMediaId", "videoHasAudio"] as const) delete inputMetadata[key];
    return {
        ...node,
        type: CanvasNodeType.Video,
        title,
        position: size ? { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } : node.position,
        ...size,
        metadata: { ...inputMetadata, ...metadata, errorDetails: undefined },
    };
}

export function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[], imageProviderName?: string): CanvasNodeMetadata {
    const persistedReferences = references.flatMap((reference) => {
        const url = referenceUrl(reference);
        return url ? [{ url, maskId: reference.maskId, sourceNodeId: reference.sourceNodeId || reference.id }] : [];
    });
    const maskReference = persistedReferences.find((reference) => Boolean(reference.maskId));
    const output = imageOutputSettings(config.outputFormat, config.background);
    return {
        generationType: type,
        size: config.size,
        resolution: generationResolution(config),
        outputFormat: output.outputFormat,
        background: output.background,
        quality: config.quality,
        ...(config.imageProviderType
            ? {
                  imageProviderId: config.imageProviderId,
                  ...(imageProviderName ? { imageProviderName } : {}),
                  imageProviderType: config.imageProviderType,
                  imageRequestSchemaVersion: config.imageRequestSchemaVersion,
                  providerOptions: config.providerOptions === undefined ? undefined : structuredClone(config.providerOptions),
              }
            : {}),
        ...(config.videoProviderId ? { videoProviderId: config.videoProviderId } : {}),
        count,
        references: persistedReferences.map((reference) => reference.url),
        ...(maskReference?.maskId ? { maskId: maskReference.maskId, sourceNodeId: maskReference.sourceNodeId } : {}),
    };
}

export function referenceUrl(image: ReferenceImage): string | undefined {
    return image.storageKey || image.url || (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined);
}

export function getGenerationCount(count: string): number {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getInputSummary(inputs: NodeGenerationInput[]): { textCount: number; imageCount: number } {
    return {
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: inputs.filter((input) => input.type === "image").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, fallbackConfig: AiConfig): AiConfig {
    const currentConfig = normalizePersistedAiConfig(config);
    const defaults = normalizePersistedAiConfig(fallbackConfig);
    const imageProviderId = node?.metadata?.imageProviderId || currentConfig.imageProviderId;
    const useNodeProviderOptions = Boolean(node?.metadata?.imageProviderId && node.metadata.imageProviderId === imageProviderId);
    const imageProviderType = useNodeProviderOptions ? node?.metadata?.imageProviderType || currentConfig.imageProviderType : currentConfig.imageProviderType;
    const useNodeResolution = useNodeProviderOptions || !imageProviderType;
    return {
        ...currentConfig,
        quality: node?.metadata?.quality || currentConfig.quality || defaults.quality,
        size: node?.metadata?.size || currentConfig.size || defaults.size,
        resolution: generationResolution({ ...currentConfig, resolution: useNodeResolution ? node?.metadata?.resolution || currentConfig.resolution || defaults.resolution : currentConfig.resolution || defaults.resolution, imageProviderType }),
        outputFormat: normalizeImageOutputFormat(node?.metadata?.outputFormat || currentConfig.outputFormat || defaults.outputFormat),
        background: normalizeImageBackground(node?.metadata?.background || currentConfig.background || defaults.background),
        ...(imageProviderType
            ? {
                  imageProviderType,
                  imageProviderId,
                  imageRequestSchemaVersion: useNodeProviderOptions ? node?.metadata?.imageRequestSchemaVersion || currentConfig.imageRequestSchemaVersion : currentConfig.imageRequestSchemaVersion,
                  providerOptions: useNodeProviderOptions ? node?.metadata?.providerOptions || currentConfig.providerOptions : currentConfig.providerOptions,
              }
            : {}),
        ...(node?.metadata?.videoProviderId || currentConfig.videoProviderId ? { videoProviderId: node?.metadata?.videoProviderId || currentConfig.videoProviderId } : {}),
        ...(node?.metadata?.videoMode || currentConfig.videoMode ? { videoMode: node?.metadata?.videoMode || currentConfig.videoMode, sourceDraftTaskId: node?.metadata?.sourceDraftTaskId } : {}),
        videoSeconds: node?.metadata?.seconds || currentConfig.videoSeconds || defaults.videoSeconds,
        videoSize: node?.metadata?.videoSize ?? (node?.type === CanvasNodeType.Config ? "" : currentConfig.videoSize ?? ""),
        generateAudio: node?.metadata?.generateAudio ?? currentConfig.generateAudio ?? "false",
        vquality: node?.metadata?.vquality !== undefined ? node.metadata.vquality : node?.type === CanvasNodeType.Config ? null : currentConfig.vquality,
        count: String(node?.metadata?.count || currentConfig.count || defaults.count),
    };
}

// Config nodes own their selected provider. This migrates nodes created before
// provider selection existed, so a later global preference change cannot alter
// an existing workflow.
export function snapshotConfigNodeProviderSelection(nodes: CanvasNodeData[], config: AiConfig, status?: VideoModelStatus | null): CanvasNodeData[] {
    let changed = false;
    const next = nodes.map((node) => {
        if (node.type !== CanvasNodeType.Config) return node;
        const metadata = node.metadata || {};
        const needsImageSnapshot = !metadata.imageProviderId && Boolean(config.imageProviderId);
        const needsVideoSnapshot = !metadata.videoProviderId && Boolean(config.videoProviderId);
        const video = reconcileVideoConfig({ ...config, videoProviderId: metadata.videoProviderId || config.videoProviderId, vquality: metadata.vquality ?? null }, status);
        const needsVideoResolution = Boolean(status) && (metadata.vquality !== video.vquality || metadata.videoProviderId !== video.videoProviderId);
        if (!needsImageSnapshot && !needsVideoSnapshot && !needsVideoResolution) return node;
        changed = true;
        return {
            ...node,
            metadata: {
                ...metadata,
                ...(needsImageSnapshot
                    ? {
                          imageProviderId: config.imageProviderId,
                          imageProviderType: config.imageProviderType,
                          imageRequestSchemaVersion: config.imageRequestSchemaVersion,
                          providerOptions: { ...config.providerOptions },
                      }
                    : {}),
                ...(needsVideoSnapshot ? { videoProviderId: config.videoProviderId } : {}),
                ...(needsVideoResolution ? { videoProviderId: video.videoProviderId, vquality: video.vquality } : {}),
            },
        };
    });
    return changed ? next : nodes;
}

function generationResolution(config: Pick<AiConfig, "resolution" | "imageProviderType">): string {
    return config.resolution;
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]): CanvasNodeData[] {
    return nodes.map((node) => {
        if (node.metadata?.status !== "loading") return node;
        if (node.metadata.videoTaskId || node.metadata.videoTaskClientRequestId || node.metadata.imageTaskId || node.metadata.imageTaskClientRequestId) return node;
        return { ...node, metadata: { ...node.metadata, status: "error" as const, errorDetails: "页面刷新后生成已中断，请重新生成。" } };
    });
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasNodeData | null {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null, maskResources?: CanvasMaskResources): ReferenceImage[] {
    if (!node || node.type !== CanvasNodeType.Image || (!node.metadata?.content && !node.metadata?.mediaId)) return [];
    const mask = node.metadata?.sourceNodeId ? undefined : resolveCanvasNodeMask(node, maskResources);
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content || "",
            storageKey: node.metadata.storageKey,
            ...(node.metadata.mediaId ? { mediaId: node.metadata.mediaId } : {}),
            ...(node.metadata.naturalWidth && node.metadata.naturalHeight ? { width: node.metadata.naturalWidth, height: node.metadata.naturalHeight } : {}),
            ...(mask ? { mask } : {}),
            ...(mask && node.metadata.maskId ? { maskId: node.metadata.maskId, sourceNodeId: node.id } : {}),
        },
    ];
}

export function buildAngleLabel(params: CanvasAngleParameters): string {
    const horizontal = params.horizontalAngle === 0 ? "正面视角" : params.horizontalAngle > 0 ? `向右旋转 ${params.horizontalAngle} 度` : `向左旋转 ${Math.abs(params.horizontalAngle)} 度`;
    const pitch = params.pitchAngle === 0 ? "水平视角" : params.pitchAngle > 0 ? `俯视 ${params.pitchAngle} 度` : `仰视 ${Math.abs(params.pitchAngle)} 度`;
    return `AI 多角度：${horizontal}，${pitch}，镜头距离 ${params.cameraDistance.toFixed(1)}，${params.wideAngle ? "广角" : "标准"}镜头`;
}

export function buildAnglePrompt(params: CanvasAngleParameters): string {
    return `基于参考图重新生成同一主体的新视角，保持主体、颜色、材质和画面风格一致，不要只做透视变形。${buildAngleLabel(params)}。`;
}
