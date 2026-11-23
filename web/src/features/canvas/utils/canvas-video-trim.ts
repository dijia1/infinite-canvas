import { appApiPath } from "@/lib/app-path";

class VideoTrimError extends Error {}

export async function trimCanvasVideo(
    source: string,
    range: { start: number; end: number },
    signal: AbortSignal,
    onProgress: (progress: number) => void,
): Promise<Blob> {
    const { ALL_FORMATS, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, UrlSource } = await import("mediabunny");
    signal.throwIfAborted();
    const input = new Input({
        formats: ALL_FORMATS,
        source: new UrlSource(new URL(appApiPath(source), window.location.href), {
            // A cached playback response can lack the CORS headers required to read OSS video bytes.
            requestInit: { cache: "no-store" },
            getRetryDelay: (attempts) => attempts < 2 ? 0.5 : null,
            handleUnhandledError: (cause) => {
                if (!signal.aborted) console.warn("读取原视频失败", cause instanceof Error ? cause.name : undefined);
            },
        }),
    });
    const target = new BufferTarget();
    let conversion: Awaited<ReturnType<typeof Conversion.init>> | undefined;
    const abort = () => {
        if (!conversion) input.dispose();
        else void conversion.cancel().finally(() => input.dispose()).catch(() => console.warn("取消视频截取失败"));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
        const video = await input.getPrimaryVideoTrack();
        if (!video) throw new VideoTrimError("无法读取原视频的画面");
        const audio = await input.getPrimaryAudioTrack();
        conversion = await Conversion.init({
            input,
            output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }),
            tracks: "primary",
            // Copying a video GOP can extend the clip past the selected end.
            video: { codec: "avc", forceTranscode: true },
            audio: { codec: "aac" },
            copy: { boundaryPolicy: "shrink" },
            trim: range,
            showWarnings: false,
        });
        signal.throwIfAborted();
        if (!conversion.isValid || !conversion.utilizedTracks.includes(video)) throw new VideoTrimError("当前浏览器无法导出此视频");
        if (audio && !conversion.utilizedTracks.includes(audio)) throw new VideoTrimError("当前浏览器无法导出此视频的音轨");
        conversion.onProgress = onProgress;
        await conversion.execute();
        signal.throwIfAborted();
        if (!target.buffer?.byteLength) throw new VideoTrimError("截取片段为空，请调整起止时间");
        return new Blob([target.buffer], { type: "video/mp4" });
    } catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof VideoTrimError) throw cause;
        // The media reader's raw errors can include a signed URL.
        console.warn("视频截取失败", { stage: conversion ? "export" : "read", error: cause instanceof Error ? cause.name : undefined });
        throw new VideoTrimError(conversion ? "无法导出此片段，请调整起止时间后重试" : "无法读取原视频，请关闭后重试");
    } finally {
        signal.removeEventListener("abort", abort);
        input.dispose();
    }
}
