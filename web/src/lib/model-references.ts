import type { ImageRequestSchema } from "./image-request-schema";
import type { AIModelChoice, VideoRequestSchema } from "./model-selection";

type Counts = { image: number; video: number };
type Limits = Pick<VideoRequestSchema, "maxReferenceImages" | "maxReferenceVideos" | "maxReferenceMedia">;

export const maxImageEditReferences = 10;

export function imageReferenceLimit(schema?: ImageRequestSchema) {
    return Math.min(maxImageEditReferences, schema?.maxReferenceImages ?? maxImageEditReferences);
}

export function referenceCountError(counts: Counts, limits: Limits) {
    if (counts.image > limits.maxReferenceImages) return `当前模型最多支持 ${limits.maxReferenceImages} 个图片输入，已连接 ${counts.image} 个`;
    if (counts.video > limits.maxReferenceVideos) return `当前模型最多支持 ${limits.maxReferenceVideos} 个视频输入，已连接 ${counts.video} 个`;
    if (limits.maxReferenceMedia && counts.image + counts.video > limits.maxReferenceMedia) return `参考图片和视频合计最多 ${limits.maxReferenceMedia} 个`;
    return "";
}

export function modelInputError(mode: "image" | "video", counts: Counts, model?: AIModelChoice) {
    if (!model) return "";
    if (mode === "image") {
        if (counts.video) return "生图模型不支持视频输入";
        if (counts.image && model.capabilities && !model.capabilities.includes("image_edit")) return "当前模型不支持参考图改图";
        return referenceCountError(counts, { maxReferenceImages: imageReferenceLimit(model.imageRequestSchema), maxReferenceVideos: 0 });
    }
    return model.videoRequestSchema ? referenceCountError(counts, model.videoRequestSchema) : "";
}

export function videoDurationError(schema: VideoRequestSchema | undefined, durations: (number | undefined)[]) {
    if (!durations.length) return "";
    const min = schema?.minReferenceVideoDuration ?? 0;
    let total = 0;
    for (const duration of durations) {
        // An unresolved media ID can still be checked by the server. Never assume
        // it contributes zero to a strict lower bound.
        if (duration === undefined) continue;
        if (!Number.isFinite(duration) || duration <= 0) return "参考视频缺少时长信息，请重新上传";
        if (duration < min) return `每段参考视频至少需要 ${min} 秒`;
        total += duration;
    }
    const max = schema?.maxReferenceVideoDuration ?? 15;
    if (max > 0 && total > max + 1e-6) return `参考视频总时长不能超过 ${max} 秒`;
    const range = schema?.referenceVideoTotalDuration;
    if (range && (total >= range.maxExclusive - 1e-9 || (!durations.includes(undefined) && total <= range.minExclusive + 1e-9))) {
        return `参考视频总时长须大于 ${range.minExclusive} 秒且小于 ${range.maxExclusive} 秒`;
    }
    return "";
}
