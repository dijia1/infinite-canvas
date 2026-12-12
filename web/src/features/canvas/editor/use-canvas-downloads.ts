import { useCallback, useRef, useState, type RefObject } from "react";
import { App } from "antd";
import { useImageDownloads, useVideoDownloads } from "@/components/image-download-progress";
import { downloadVideo } from "@/services/video-download";
import { canvasImageDownloadTargets, canvasVideoDownloadSelection } from "../utils/canvas-download-utils";
import { CanvasNodeType, type CanvasNodeData } from "../types";

export function useCanvasDownloads(scope: string, nodesRef: RefObject<CanvasNodeData[]>, isSwitching: (id: string) => boolean, isPending: (id: string) => boolean) {
    const { message } = App.useApp();
    const imageDownloads = useImageDownloads(scope);
    const videoBatchDownloads = useVideoDownloads(scope);
    const videoDownloads = useRef(new Set<string>());
    const [videoDownloadIds, setVideoDownloadIds] = useState<ReadonlySet<string>>(new Set());
    const downloadNodeImage = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Video) {
                const current = nodesRef.current.find((item) => item.id === node.id);
                if (!current) return;
                if (current.metadata?.videoMuteRequestId || isSwitching(node.id)) throw new Error("请等待视频声音处理完成后再下载");
                if (videoDownloads.current.has(node.id)) return;
                videoDownloads.current.add(node.id);
                setVideoDownloadIds(new Set(videoDownloads.current));
                try {
                    await downloadVideo(current.metadata?.mediaId, current.metadata?.content, `canvas-video-${node.id}.mp4`);
                    message.success("已发起下载");
                } finally {
                    videoDownloads.current.delete(node.id);
                    setVideoDownloadIds(new Set(videoDownloads.current));
                }
                return;
            }
            if (node.type !== CanvasNodeType.Image || !node.metadata) throw new Error("没有可下载的图片");
            await imageDownloads.queue.start(canvasImageDownloadTargets([node]));
        },
        [imageDownloads.queue, message, isSwitching, nodesRef],
    );

    const downloadSelectedImages = useCallback(
        (selectedImages: CanvasNodeData[]) => imageDownloads.queue.start(canvasImageDownloadTargets(selectedImages)),
        [imageDownloads.queue],
    );

    const downloadSelectedVideos = useCallback((ids: ReadonlySet<string>) => {
        const { targets, skipped } = canvasVideoDownloadSelection(nodesRef.current, ids,
            (id) => isSwitching(id) || isPending(id));
        if (!targets.length) {
            void message.warning("没有可下载的视频，请等待视频就绪后重试");
            return;
        }
        return videoBatchDownloads.queue.start(targets, skipped);
    }, [isPending, message, videoBatchDownloads.queue, isSwitching, nodesRef]);

    return { downloadNodeImage, downloadSelectedImages, downloadSelectedVideos, videoDownloadIds, imageDownloads, videoBatchDownloads };
}
