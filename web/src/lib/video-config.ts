import type { AiConfig } from "./ai-config";
import { resolveSelectedModel, type AIModelChoice, type VideoRequestSchema } from "./model-selection";

export type VideoModelStatus = { videoModels?: AIModelChoice[]; defaultVideoModelId?: string };

export function videoResolutionOptions(schema: VideoRequestSchema | undefined, mode?: AiConfig["videoMode"]) {
    const options = schema?.resolutions ?? [];
    if (mode === "draft") return options.filter(({ value }) => value === "480p");
    if (mode === "final") return options.filter(({ value }) => value === "1080p");
    return options.filter(({ value }) => value !== schema?.finalOnlyResolution);
}

export function videoDurationOptions(schema: VideoRequestSchema | undefined) {
    const minDuration = schema?.minDuration ?? 4;
    const maxDuration = schema?.maxDuration ?? 15;
    return Array.from({ length: Math.max(0, maxDuration - minDuration + 1) }, (_, index) => {
        const value = String(minDuration + index);
        return { value, label: `${value} 秒` };
    });
}

export function videoSupportsAudio(schema: VideoRequestSchema | undefined) {
    return schema?.supportsAudio !== false;
}

export function videoReferenceTotalError(schema: VideoRequestSchema | undefined, imageCount: number, videoCount: number): string {
    const limit = schema?.maxReferenceMedia;
    return limit && imageCount + videoCount > limit ? `参考图片和视频合计最多 ${limit} 个` : "";
}

export function estimateVideoAmount(pricePerSecond: string, outputSeconds: number, referenceDurations: (number | undefined)[]) {
    const rate = Number(pricePerSecond);
    if (!pricePerSecond.trim() || !Number.isFinite(rate) || rate < 0 || !Number.isInteger(outputSeconds) || outputSeconds <= 0) return;

    let referenceSeconds = 0;
    for (const duration of referenceDurations) {
        if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return;
        referenceSeconds += duration;
    }
    return { amount: rate * (outputSeconds + referenceSeconds), referenceSeconds };
}

export function reconcileVideoConfig(config: AiConfig, status: VideoModelStatus | null | undefined, reset = false): AiConfig {
    // Unknown/loading settings must not erase a saved selection.
    if (!status) return config;
    const model = resolveSelectedModel(status.videoModels, config.videoProviderId, status.defaultVideoModelId);
    const schema = model?.videoRequestSchema;
    const videoMode = schema?.supportsDraft ? config.videoMode : undefined;
    const sourceDraftTaskId = videoMode === "final" ? config.sourceDraftTaskId : undefined;
    const options = videoResolutionOptions(schema, videoMode);
    const aspectRatios = schema?.aspectRatios || [];
    const changedModel = Boolean(model && config.videoProviderId && model.id !== config.videoProviderId);
    const defaultResolution = options.find(option => option.value === schema?.defaultResolution)?.value ?? options[0]?.value ?? null;
    const defaultRatio = aspectRatios.find(value => value === schema?.defaultAspectRatio) ?? aspectRatios[0] ?? "";
    const vquality = !reset && !changedModel && options.some((option) => option.value === config.vquality) ? config.vquality : defaultResolution;
    const videoSize = !reset && !changedModel && aspectRatios.includes(config.videoSize || "") ? config.videoSize : defaultRatio;
    const seconds = Number(config.videoSeconds);
    const validSeconds = Number.isInteger(seconds) && Boolean(schema) && seconds >= schema!.minDuration && seconds <= schema!.maxDuration;
    const videoSeconds = !reset && !changedModel && validSeconds ? config.videoSeconds : String(schema?.defaultDuration || 5);
    const applyAudioDefault = reset || changedModel || !config.videoProviderId || config.generateAudio === undefined;
    const generateAudio = schema?.supportsAudio === false ? "false" : applyAudioDefault && schema?.defaultGenerateAudio ? "true" : config.generateAudio;
    const videoProviderId = model?.id || config.videoProviderId;
    return videoMode === config.videoMode && sourceDraftTaskId === config.sourceDraftTaskId && vquality === config.vquality && videoProviderId === config.videoProviderId && videoSize === (config.videoSize || "") && videoSeconds === config.videoSeconds && generateAudio === config.generateAudio
        ? config
        : { ...config, videoMode, sourceDraftTaskId, videoProviderId, vquality, videoSize, videoSeconds, generateAudio };
}
