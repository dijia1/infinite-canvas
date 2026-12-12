"use client";

import { hasCanvasImage } from "./canvas-node-actions";

import { CanvasNodeToolbarShell, CanvasNodeToolbarAction as ToolbarAction } from "@/components/canvas/canvas-node-toolbar-shell";
import { Brush, Download, Image as ImageIcon, Maximize2, Minus, Pencil, Plus, RefreshCw, Scissors, Trash2, Upload, Video, Volume2, VolumeX } from "lucide-react";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "../types";

type CanvasNodeHoverToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    imageReady: boolean;
    imageError?: string;
    downloadBusy?: boolean;
    videoMuteBusy?: boolean;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onEditText: (node: CanvasNodeData) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onTrimVideo: (node: CanvasNodeData) => void;
    onToggleVideoSound: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onMask: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
};

export function CanvasNodeHoverToolbar({
    node,
    viewport,
    imageReady,
    imageError,
    downloadBusy = false,
    videoMuteBusy = false,
    onKeep,
    onLeave,
    onEditText,
    onDecreaseFont,
    onIncreaseFont,
    onGenerateImage,
    onUpload,
    onDownload,
    onCrop,
    onTrimVideo,
    onToggleVideoSound,
    onViewImage,
    onMask,
    onRetry,
    onDelete,
}: CanvasNodeHoverToolbarProps) {
    if (!node) return null;

    const left = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const top = viewport.y + node.position.y * viewport.k - 14;
    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const hasImage = hasCanvasImage(node);
    const hasVideo = isVideo && Boolean(node.metadata?.content || node.metadata?.mediaId || node.metadata?.storageKey);
    const canTrimVideo = isVideo && node.metadata?.status !== "loading" && Boolean(node.metadata?.mediaId);
    const pendingVideoMute = isVideo && (videoMuteBusy || Boolean(node.metadata?.videoMuteRequestId));
    const videoSilent = node.metadata?.videoHasAudio === false || (Boolean(node.metadata?.videoMutedMediaId) && node.metadata?.mediaId === node.metadata?.videoMutedMediaId);
    const canRestoreSound = videoSilent && Boolean(node.metadata?.videoOriginalMediaId);
    const videoSoundLabel = pendingVideoMute
        ? (videoMuteBusy ? "切换中" : "静音中")
        : videoSilent ? (canRestoreSound ? "恢复声音" : "已静音") : "静音";
    const isText = node.type === CanvasNodeType.Text;
    const retryingLocalUpload = node.metadata?.localUploadState === "failed";
    const canRetry = node.metadata?.status === "error" || retryingLocalUpload;
    const canDeleteLocalUpload = Boolean(node.metadata?.localUploadState);
    const hasSpecificTools = canRetry || isText || isImage || isVideo;

    if (!hasSpecificTools) return null;

    return (
        <CanvasNodeToolbarShell
            key={node.id}
            style={{ left, top }}
            onMouseEnter={() => onKeep(node.id)}
            onMouseLeave={onLeave}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {canRetry ? <ToolbarAction title={retryingLocalUpload ? "重新上传" : "重新生成"} label="重试" icon={<RefreshCw className="size-4" />} onClick={() => onRetry(node)} /> : null}
            {canDeleteLocalUpload ? <ToolbarAction title="删除本地图片" label="删除" icon={<Trash2 className="size-4" />} danger onClick={() => onDelete(node)} /> : null}
            {hasImage || hasVideo ? <ToolbarAction loading={isImage && downloadBusy} disabled={pendingVideoMute} hint={pendingVideoMute ? "正在处理音轨" : undefined} title={hasVideo ? "下载视频" : "下载图片"} label="下载" icon={<Download className="size-4" />} onClick={() => onDownload(node)} /> : null}
            {isText ? <ToolbarAction title="编辑文本" label="编辑文字" icon={<Pencil className="size-4" />} onClick={() => onEditText(node)} /> : null}
            {isText ? <ToolbarAction title="用文本生图" label="生图" icon={<ImageIcon className="size-4" />} onClick={() => onGenerateImage(node)} /> : null}
            {isText ? <ToolbarAction title="减小字号" label="缩小" icon={<Minus className="size-4" />} onClick={() => onDecreaseFont(node)} /> : null}
            {isText ? <ToolbarAction title="增大字号" label="放大" icon={<Plus className="size-4" />} onClick={() => onIncreaseFont(node)} /> : null}
            {isImage ? <ToolbarAction title={hasImage ? "替换图片" : "上传图片"} label={hasImage ? "替换图片" : "上传图片"} icon={<Upload className="size-4" />} onClick={() => onUpload(node)} /> : null}
            {isVideo ? <ToolbarAction title={hasVideo ? "替换视频" : "上传视频"} label={hasVideo ? "替换视频" : "上传视频"} icon={<Video className="size-4" />} onClick={() => onUpload(node)} /> : null}
            {canTrimVideo ? <ToolbarAction disabled={pendingVideoMute} hint={pendingVideoMute ? "正在处理音轨" : undefined} title="截取视频" label="截取" icon={<Scissors className="size-4" />} onClick={() => onTrimVideo(node)} /> : null}
            {canTrimVideo && node.metadata?.status !== "error" ? <ToolbarAction
                loading={pendingVideoMute}
                disabled={videoSilent && !canRestoreSound}
                hint={videoSilent && !canRestoreSound ? "没有可恢复的音轨" : undefined}
                title={videoSoundLabel === "静音" ? "移除视频音轨" : videoSoundLabel} label={videoSoundLabel}
                icon={canRestoreSound ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
                onClick={() => onToggleVideoSound(node)}
            /> : null}
            {hasImage ? <ToolbarAction disabled={!imageReady} hint={!imageReady ? (imageError ? "图片加载失败，请重新打开画布" : "图片加载中") : undefined} title="编辑遮罩" label="遮罩" icon={<Brush className="size-4" />} onClick={() => onMask(node)} /> : null}
            {hasImage ? <ToolbarAction disabled={!imageReady} hint={!imageReady ? (imageError ? "图片加载失败，请重新打开画布" : "图片加载中") : undefined} title="裁剪并生成新节点" label="裁剪" icon={<Scissors className="size-4" />} onClick={() => onCrop(node)} /> : null}
            {hasImage ? <ToolbarAction disabled={!imageReady} hint={!imageReady ? (imageError ? "图片加载失败，请重新打开画布" : "图片加载中") : undefined} title="查看图片详情" label="查看大图" icon={<Maximize2 className="size-4" />} onClick={() => onViewImage(node)} /> : null}
        </CanvasNodeToolbarShell>
    );
}
