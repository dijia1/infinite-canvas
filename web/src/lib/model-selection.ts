export type ModelCapability = "image_generate" | "image_edit" | "video_generate";

export type AIModelChoice = {
    id: string;
    name: string;
    type: string;
    capabilities?: ModelCapability[];
    videoRequestSchema?: VideoRequestSchema;
    imageRequestSchema?: import("./image-request-schema").ImageRequestSchema;
};

export function resolveSelectedModel<T extends AIModelChoice>(models: T[] | undefined, selectedID: string | undefined, defaultID: string | undefined): T | undefined {
    const available = models || [];
    return available.find((model) => model.id === selectedID) || available.find((model) => model.id === defaultID) || available[0];
}

export type VideoRequestSchema = {
    supportsDraft?: boolean;
    finalOnlyResolution?: string;
    resolutions: { value: string; label: string; price: string }[];
    aspectRatios: string[];
    defaultResolution?: string;
    defaultAspectRatio?: string;
    minDuration: number;
    maxDuration: number;
    defaultDuration: number;
    maxReferenceImages: number;
    maxReferenceVideos: number;
    maxReferenceMedia?: number;
    minReferenceVideoDuration?: number;
    maxReferenceVideoDuration: number;
    referenceVideoTotalDuration?: { minExclusive: number; maxExclusive: number };
    billReferenceVideoDuration?: boolean;
    supportsAudio?: boolean;
    defaultGenerateAudio?: boolean;
};
