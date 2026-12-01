import type { GenerationTaskIssue, GenerationTaskStatus } from "@/lib/generation-task-state";
export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Text = "text",
    Config = "config",
    Video = "video",
}

export type CanvasNodeStatus = "idle" | "success" | "loading" | "error";
export type CanvasLocalImageUploadState = "uploading" | "verifying" | "failed";
export type CanvasLocalImageUploadIntent = "canvas" | "library";
export type CanvasGenerationMode = "image" | "video";
export type CanvasImageGenerationType = "generation" | "edit";

export type CanvasNodeMetadata = {
    content?: string;
    prompt?: string;
    status?: CanvasNodeStatus;
    errorDetails?: string;
    fontSize?: number;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
    size?: string;
    resolution?: string;
    outputFormat?: string;
    background?: string;
    imageProviderId?: string;
    imageProviderName?: string;
    videoProviderId?: string;
    videoProviderName?: string;
    imageProviderType?: string;
    imageRequestSchemaVersion?: string;
    providerOptions?: Record<string, unknown>;
    quality?: string;
    count?: number;
    seconds?: string;
    vquality?: string | null;
    videoMode?: "draft" | "final";
    sourceDraftTaskId?: string;
    videoTaskId?: string;
    videoTaskClientRequestId?: string;
    videoTaskStatus?: string;
    videoTaskProgress?: number;
    videoMuteRequestId?: string;
    videoOriginalMediaId?: string;
    videoMutedMediaId?: string;
    videoHasAudio?: boolean;
    duration?: number;
    videoSize?: string;
    generateAudio?: string;
    references?: string[];
    referenceMasks?: Array<import("@/types/image").ImageMask | undefined>;
    maskId?: string;
    sourceNodeId?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    isBatchRoot?: boolean;
    batchRootId?: string;
    batchChildIds?: string[];
    batchUsesReferenceImages?: boolean;
    primaryImageId?: string;
    imageBatchExpanded?: boolean;
    inputOrder?: string[];
    storageKey?: string;
    mediaId?: string;
    mediaExpiresAt?: string;
    publicImageId?: string;
    assetId?: string;
    mimeType?: string;
    bytes?: number;
    imageTaskStatus?: GenerationTaskStatus;
    imageTaskIssue?: GenerationTaskIssue;
    videoTaskIssue?: GenerationTaskIssue;
    imageTaskId?: string;
    imageTaskClientRequestId?: string;
    imageMask?: import("@/types/image").ImageMask;
    localUploadState?: CanvasLocalImageUploadState;
    localUploadProgress?: number;
    localUploadError?: string;
    localUploadIntent?: CanvasLocalImageUploadIntent;
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeType;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type ConnectionHandle = {
    sourceNodeIds?: string[];
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState = {
    type: "node";
    x: number;
    y: number;
    nodeId: string;
};
