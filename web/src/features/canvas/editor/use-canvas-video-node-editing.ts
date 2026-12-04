import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";

import { prepareVideoUpload, trimVideoMedia, type VideoTrimRange } from "@/services/api/video-media";
import type { UploadedFile } from "@/services/file-storage";
import type { VideoAsset } from "@/stores/use-asset-store";
import { videoAssetDimensions } from "../components/material-video-asset";
import type { createCanvasLocalVideoUploadController } from "../media/canvas-local-video-upload-controller";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "../types";
import { videoNodeSize } from "../utils/canvas-node-size";

type VideoNodeEditing = {
    videoCanEditRef: RefObject<boolean>;
    getVideoSessionScope: () => string;
    nodesRef: RefObject<CanvasNodeData[]>;
    createCanvasNode: (type: CanvasNodeType, position: Position, metadata: CanvasNodeMetadata) => CanvasNodeData;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: (ids: Set<string>) => void;
    setSelectedConnectionId: (id: string | null) => void;
    setDialogNodeId: (id: string | null) => void;
    setVideoTrimNodeId: (id: string | null) => void;
    localVideoUploadController: Pick<ReturnType<typeof createCanvasLocalVideoUploadController>, "start">;
    refreshPrivateAssetsAfterCanvasSave: () => void;
};

export function useCanvasVideoNodeEditing({
    videoCanEditRef, getVideoSessionScope, nodesRef, createCanvasNode, setNodes, setSelectedNodeIds, setSelectedConnectionId,
    setDialogNodeId, setVideoTrimNodeId, localVideoUploadController, refreshPrivateAssetsAfterCanvasSave,
}: VideoNodeEditing) {
    const createVideoAssetNode = useCallback(async (asset: VideoAsset, position: Position) => {
        if (!videoCanEditRef.current) return;
        const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
        if (!mediaId) throw new Error("视频素材尚未上传完成");
        const scope = getVideoSessionScope();
        const dimensions = await videoAssetDimensions(asset, mediaId);
        if (!videoCanEditRef.current || scope !== getVideoSessionScope()) return;
        const size = videoNodeSize(dimensions);
        const node: CanvasNodeData = { ...createCanvasNode(CanvasNodeType.Video, position, { mediaId, assetId: asset.id, status: "success", naturalWidth: dimensions.width, naturalHeight: dimensions.height, duration: asset.data.duration, mimeType: asset.data.mimeType, bytes: asset.data.bytes }), ...size, title: asset.title };
        node.position = { x: position.x - node.width / 2, y: position.y - node.height / 2 };
        setNodes(previous => [...previous, node]);
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
    }, [createCanvasNode, getVideoSessionScope, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, videoCanEditRef]);

    const createVideoFileNode = useCallback(async (file: File, position: Position) => {
        if (!videoCanEditRef.current) return;
        const scope = getVideoSessionScope();
        const metadata = await prepareVideoUpload(file);
        if (!videoCanEditRef.current || scope !== getVideoSessionScope()) return;
        const size = videoNodeSize(metadata);
        const node: CanvasNodeData = { ...createCanvasNode(CanvasNodeType.Video, position, { status: "success", naturalWidth: metadata.width, naturalHeight: metadata.height, duration: metadata.duration, mimeType: file.type, bytes: file.size }), ...size, title: file.name };
        node.position = { x: position.x - node.width / 2, y: position.y - node.height / 2 };
        setNodes((prev) => [...prev, node]);
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
        void localVideoUploadController.start(node, file, metadata);
    }, [createCanvasNode, getVideoSessionScope, localVideoUploadController, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, videoCanEditRef]);

    const trimVideoNode = useCallback(async (source: CanvasNodeData, range: VideoTrimRange, signal: AbortSignal) => {
        const mediaId = source.metadata?.mediaId;
        if (!mediaId || !videoCanEditRef.current) return;
        const scope = getVideoSessionScope();
        const result = await trimVideoMedia(mediaId, range, signal);
        signal.throwIfAborted();
        if (!videoCanEditRef.current || scope !== getVideoSessionScope()) return;

        const original = nodesRef.current.find(node => node.id === source.id);
        if (!original || original.metadata?.mediaId !== mediaId) throw new Error("原视频已更换，请重新打开截取");
        const position = { x: original.position.x + original.width + 96, y: original.position.y };
        const metadata = videoMetadata({
            mediaId: result.mediaId, url: "", storageKey: "", bytes: result.bytes, duration: result.duration,
            mimeType: result.contentType, width: result.width, height: result.height,
        });
        const title = source.title?.replace(/\.(?:mp4|mov|webm)$/i, "").trim() || "视频";
        const node = {
            ...createCanvasNode(CanvasNodeType.Video, position, metadata),
            ...videoNodeSize(result),
            position,
            title: `${title}（片段）`,
        };
        setNodes(previous => [...previous, node]);
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
        setVideoTrimNodeId(null);
        refreshPrivateAssetsAfterCanvasSave();
    }, [createCanvasNode, getVideoSessionScope, nodesRef, refreshPrivateAssetsAfterCanvasSave, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setVideoTrimNodeId, videoCanEditRef]);

    return { createVideoAssetNode, createVideoFileNode, trimVideoNode };
}

export function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
    return {
        content: video.mediaId ? undefined : video.url,
        mediaId: video.mediaId,
        duration: video.duration,
        storageKey: video.storageKey || undefined,
        status: "success",
        naturalWidth: video.width,
        naturalHeight: video.height,
        bytes: video.bytes,
        mimeType: video.mimeType || "video/mp4",
    };
}
