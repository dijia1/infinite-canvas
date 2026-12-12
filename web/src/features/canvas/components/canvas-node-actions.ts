import type { CanvasAction } from "@/components/canvas/canvas-actions";
import type { CanvasCardFavoriteAction } from "../hooks/use-canvas-material-favorite";
import { Brush, CopyPlus, Download, Eye, Image as ImageIcon, Maximize2, Minus, Pencil, Plus, RefreshCw, Scissors, Star, Trash2, Upload, Video, Volume2, VolumeX } from "lucide-react";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "../types";

export type CanvasImageNodeWithReference = CanvasNodeData & {
    type: CanvasNodeType.Image;
    metadata: CanvasNodeMetadata;
};

export function hasCanvasImage(node: CanvasNodeData | null | undefined): node is CanvasImageNodeWithReference {
    return node?.type === CanvasNodeType.Image && [node.metadata?.mediaId, node.metadata?.publicImageId, node.metadata?.storageKey, node.metadata?.content].some((value) => Boolean(value?.trim()));
}

export function favoriteAction(favorite: CanvasCardFavoriteAction): CanvasAction {
    return {
        id: "favorite", label: favorite.label, active: Boolean(favorite.favorited), icon: Star, places: ["card", "menu"],
        disabledReason: favorite.onClick ? undefined : favorite.label, run: () => favorite.onClick?.(),
    };
}

// Shared viewers only receive these capabilities. No editor callbacks are available here.
export function viewerNodeActions(node: CanvasNodeData, materialId: string | undefined, favorite: CanvasCardFavoriteAction | undefined,
    preview: () => void, download: (id: string) => void): CanvasAction[] {
    const actions: CanvasAction[] = [];
    if (node.type === CanvasNodeType.Image && (materialId || node.metadata?.content)) {
        actions.push({ id: "preview", label: "查看大图", icon: Eye, places: ["toolbar", "menu", "card"], run: preview });
    }
    if (materialId) actions.push({ id: "download", label: "下载", icon: Download, places: ["toolbar", "menu"], run: () => download(materialId) });
    if (favorite) actions.push(favoriteAction(favorite));
    return actions;
}

type NodeOptions = {
    node: CanvasNodeData;
    favorite?: CanvasCardFavoriteAction;
    videoUploading?: boolean;
    recovery?: boolean;
    batch?: {
        images: number;
        imageBusy: boolean;
        videos: number;
        skipped: number;
        videoBusy: boolean;
        downloadImages: () => void;
        downloadVideos: () => void;
    };
    onDuplicate: (node: CanvasNodeData) => void;
    imageReady: boolean;
    imageError?: string;
    downloadBusy?: boolean;
    videoMuteBusy?: boolean;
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

export function canvasNodeActions(options: NodeOptions): CanvasAction[] {
    const { node, favorite, batch, videoUploading, recovery, imageReady, imageError, downloadBusy, videoMuteBusy } = options;
    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const hasImage = hasCanvasImage(node);
    const hasVideo = isVideo && Boolean(node.metadata?.content || node.metadata?.mediaId || node.metadata?.storageKey);
    const canTrimVideo = isVideo && node.metadata?.status !== "loading" && Boolean(node.metadata?.mediaId);
    const pendingVideoMute = isVideo && (videoMuteBusy || Boolean(node.metadata?.videoMuteRequestId));
    const videoSilent = node.metadata?.videoHasAudio === false ||
        (Boolean(node.metadata?.videoMutedMediaId) && node.metadata?.mediaId === node.metadata?.videoMutedMediaId);
    const canRestoreSound = videoSilent && Boolean(node.metadata?.videoOriginalMediaId);
    const videoSoundLabel = pendingVideoMute
        ? (videoMuteBusy ? "切换中" : "静音中")
        : videoSilent ? (canRestoreSound ? "恢复声音" : "已静音") : "静音";
    const isText = node.type === CanvasNodeType.Text;
    const retryingLocalUpload = node.metadata?.localUploadState === "failed";
    const canRetry = node.metadata?.status === "error" || retryingLocalUpload;
    const canDeleteLocalUpload = Boolean(node.metadata?.localUploadState);

    const imageBlocked = imageReady ? undefined : imageError ? "图片加载失败，请重新打开画布" : "图片加载中";
    const videoBlocked = pendingVideoMute ? "正在处理音轨" : videoUploading ? "视频上传中" : undefined;
    const upload = isImage ? (hasImage ? "替换图片" : "上传图片") : (hasVideo ? "替换视频" : "上传视频");
    const both = ["toolbar", "menu"] as const;
    const actions: CanvasAction[] = [];
    const multipleImages = batch && batch.images > 1;
    const multipleVideos = batch && batch.videos + batch.skipped > 1;
    if (multipleImages) {
        actions.push({ id: "downloadImages", label: batch.imageBusy ? "正在下载图片…" : "下载选中图片（" + batch.images + "）",
            icon: Download, places: ["menu"], loading: batch.imageBusy, run: batch.downloadImages });
    }
    if (multipleVideos) {
        actions.push({ id: "downloadVideos", label: batch.videoBusy ? "正在下载视频…" : batch.videos ? "下载选中视频（" + batch.videos + "）" : "没有可下载的视频",
            icon: Download, places: ["menu"], loading: batch.videoBusy, disabledReason: batch.videos ? undefined : "请等待视频就绪后重试", run: batch.downloadVideos });
    }
    actions.push(
        { id: "retry", label: "重试", title: retryingLocalUpload ? "重新上传" : "重新生成", icon: RefreshCw,
            places: recovery ? ["card"] : ["toolbar", "menu", "card"], visible: canRetry || !!recovery, run: () => options.onRetry(node) },
        { id: "download", label: "下载", title: hasVideo ? "下载视频" : "下载图片", icon: Download,
            places: (isImage ? multipleImages : multipleVideos) ? ["toolbar"] : both, visible: hasImage || hasVideo,
            loading: downloadBusy, disabledReason: isVideo ? videoBlocked : undefined, run: () => options.onDownload(node) },
        { id: "edit", label: "编辑文字", title: "编辑文本", icon: Pencil, places: both, visible: isText, run: () => options.onEditText(node) },
        { id: "generate", label: "生图", title: "用文本生图", icon: ImageIcon, places: ["toolbar", "menu", "card"], visible: isText, run: () => options.onGenerateImage(node) },
        { id: "smaller", label: "缩小", title: "减小字号", icon: Minus, places: ["toolbar"], visible: isText, run: () => options.onDecreaseFont(node) },
        { id: "larger", label: "放大", title: "增大字号", icon: Plus, places: ["toolbar"], visible: isText, run: () => options.onIncreaseFont(node) },
        { id: "upload", label: upload, icon: isImage ? Upload : Video, places: ["toolbar"], visible: isImage || isVideo, run: () => options.onUpload(node) },
        { id: "trim", label: "截取", title: "截取视频", icon: Scissors, places: ["toolbar"], visible: canTrimVideo, disabledReason: videoBlocked, run: () => options.onTrimVideo(node) },
        { id: "sound", label: videoSoundLabel, title: videoSoundLabel === "静音" ? "移除视频音轨" : videoSoundLabel,
            icon: canRestoreSound ? Volume2 : VolumeX, places: both, visible: canTrimVideo && node.metadata?.status !== "error", loading: pendingVideoMute,
            disabledReason: videoBlocked || (videoSilent && !canRestoreSound ? "没有可恢复的音轨" : undefined), run: () => options.onToggleVideoSound(node) },
        { id: "mask", label: "遮罩", title: "编辑遮罩", icon: Brush, places: ["toolbar"], visible: hasImage, disabledReason: imageBlocked, run: () => options.onMask(node) },
        { id: "crop", label: "裁剪", title: "裁剪并生成新节点", icon: Scissors, places: ["toolbar"], visible: hasImage, disabledReason: imageBlocked, run: () => options.onCrop(node) },
        { id: "preview", label: "查看大图", title: "查看图片详情", icon: Maximize2, places: both, visible: hasImage, disabledReason: imageBlocked, run: () => options.onViewImage(node) },
        { id: "duplicate", label: "复制", icon: CopyPlus, places: ["menu"], run: () => options.onDuplicate(node) },
    );
    if (favorite) actions.push(favoriteAction(favorite));
    actions.push({ id: "delete", label: "删除", title: canDeleteLocalUpload ? "删除本地图片" : "删除", icon: Trash2,
        places: canDeleteLocalUpload ? both : ["menu"], danger: true, run: () => options.onDelete(node) });
    return actions;
}
