"use client";

import { GenerationTaskFeedback } from "@/components/generation-task-feedback";
import type { GenerationRecoveryAction } from "@/lib/generation-task-state";

import { resizeCanvasNode } from "@/lib/canvas-resize";
import { CanvasVideoUploadContent } from "./canvas-video-upload-content";
import { CanvasMediaUploadStatus } from "./canvas-media-upload-status";
import type { LocalVideoUploadView } from "../media/canvas-local-video-upload-controller";
import { CanvasVideoContent } from "./canvas-video-content";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronRight, Image as ImageIcon, RefreshCw, Star } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ImageMask } from "@/types/image";
import { CanvasNodeType, type CanvasNodeData, type Position } from "../types";
import { CanvasImageMaskOverlay } from "../image-mask/canvas-image-mask-overlay";
import type { CanvasRenderDetail } from "../media/canvas-media-policy";
import { useCanvasPerfRender } from "../utils/canvas-performance-debug";
import { CONFIG_NODE_MIN_SIZE, type ConfigCardView } from "@/lib/canvas-config-card";

import { CanvasInputBadge, CanvasNodeFrame, CanvasResizeHandle as ResizeHandle, CanvasConnectionHandle as ConnectionHandleDot, canvasNodeSelectionColor as selectionBlue, type CanvasResizeCorner as ResizeCorner } from "@/components/canvas/canvas-node-primitives";
import { CanvasOverviewNode } from "@/components/canvas-overview-node";
import { CanvasReadyImage } from "@/components/canvas-ready-image";
import { CanvasCardFavoriteButton } from "./canvas-card-favorite-button";
import type { CanvasCardFavoriteAction } from "../hooks/use-canvas-material-favorite";

type CanvasNodeProps = {
    data: CanvasNodeData;
    favorite?: CanvasCardFavoriteAction;
    videoVisible?: boolean;
    preloadVideoMetadata?: boolean;
    onVideoDimensions?: (nodeId: string, mediaId: string | undefined, dimensions: { width: number; height: number }) => void;
    videoUpload?: LocalVideoUploadView;
    onRetryVideoUpload?: (nodeId: string) => void;
    onCancelVideoUpload?: (nodeId: string) => void;
    getScale: () => number;
    imageSource?: string;
    imageStorageKey?: string;
    imageSourceManaged?: boolean;
    imageError?: string;
    imageResultState?: "loading" | "error";
    taskConnectionError?: string;
    onRetryImage?: (nodeId: string) => void;
    imageMask?: ImageMask;
    renderDetail?: CanvasRenderDetail;
    inputBadgeLabel?: string;
    panelVersion?: string;
    contentVersion?: string;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    editRequestNonce?: number;
    showPanel: boolean;
    showImageInfo: boolean;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    batchCount?: number;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeStart?: () => void;
    onResizeEnd?: () => void;
    onContentChange: (nodeId: string, content: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData, action?: GenerationRecoveryAction) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onImageLoaded?: (nodeId: string, storageKey: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
    configCard?: ConfigCardView;
};

type NodeContentRendererProps = {
    videoVisible?: boolean;
    preloadVideoMetadata?: boolean;
    onVideoDimensions?: (nodeId: string, mediaId: string | undefined, dimensions: { width: number; height: number }) => void;
    videoUpload?: LocalVideoUploadView;
    onRetryVideoUpload?: (nodeId: string) => void;
    onCancelVideoUpload?: (nodeId: string) => void;
    node: CanvasNodeData;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    imageSource?: string;
    imageStorageKey?: string;
    imageSourceManaged?: boolean;
    imageError?: string;
    imageResultState?: "loading" | "error";
    taskConnectionError?: string;
    onRetryImage?: (nodeId: string) => void;
    imageMask?: ImageMask;
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    onRetry?: (node: CanvasNodeData, action?: GenerationRecoveryAction) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onImageLoaded?: (nodeId: string, storageKey: string) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    favorite,
    videoVisible,
    preloadVideoMetadata,
    onVideoDimensions,
    videoUpload,
    onRetryVideoUpload,
    onCancelVideoUpload,
    getScale,
    imageSource,
    imageStorageKey,
    imageSourceManaged = false,
    imageError,
    imageResultState,
    taskConnectionError,
    onRetryImage,
    imageMask,
    renderDetail = "full",
    inputBadgeLabel,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    editRequestNonce = 0,
    showPanel,
    showImageInfo,
    renderPanel,
    renderNodeContent,
    batchCount = 0,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchMotion,
    onMouseDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResize,
    onResizeStart,
    onResizeEnd,
    onContentChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onGenerateImage,
    onImageLoaded,
    onContextMenu,
    configCard,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useCanvasPerfRender("CanvasNode", () => ({
        id: data.id,
        type: data.type,
        selected: isSelected,
        related: isRelated,
        status: data.metadata?.status || "idle",
    }));
    const [hovered, setHovered] = useState(false);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const resolvedImageSource = imageSourceManaged ? imageSource : data.metadata?.content;
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(resolvedImageSource);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.mediaId || data.metadata?.content);
    const isBatchRoot = data.type === CanvasNodeType.Image && Boolean(data.metadata?.isBatchRoot) && batchCount > 1;
    const isBatchChild = data.type === CanvasNodeType.Image && Boolean(data.metadata?.batchRootId);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const imageBorderColor = isActive ? selectionBlue : isRelated && !isBatchChild ? theme.node.muted : "transparent";
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
        minimum: undefined as { width: number; height: number } | undefined,
    });
    const resizeFrameRef = useRef<number | null>(null);
    const pendingResizeRef = useRef<{ width: number; height: number; position: Position } | null>(null);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!editRequestNonce || data.type !== CanvasNodeType.Text) return;
        setIsEditingContent(true);
    }, [data.type, editRequestNonce]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const flushPendingResize = useCallback(() => {
        if (resizeFrameRef.current) cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
        const pending = pendingResizeRef.current;
        pendingResizeRef.current = null;
        if (pending) onResize(data.id, pending.width, pending.height, pending.position);
    }, [data.id, onResize]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const scale = getScale();
            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const start = resizeRef.current;
            pendingResizeRef.current = resizeCanvasNode({ x: start.startLeft, y: start.startTop, width: start.startWidth, height: start.startHeight, corner: start.corner, keepRatio: start.keepRatio, ratio: start.ratio }, { x: dx, y: dy }, start.minimum);
            if (resizeFrameRef.current) return;
            resizeFrameRef.current = requestAnimationFrame(flushPendingResize);
        },
        [flushPendingResize, getScale],
    );

    const handleResizeUp = useCallback(() => {
        resizeRef.current.isResizing = false;
        flushPendingResize();
        onResizeEnd?.();
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
    }, [flushPendingResize, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: data.type === CanvasNodeType.Config || (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video,
            ratio: data.type === CanvasNodeType.Config ? data.width / data.height : (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
            minimum: data.type === CanvasNodeType.Config ? CONFIG_NODE_MIN_SIZE : undefined,
        };
        onResizeStart?.();
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
            if (resizeFrameRef.current) cancelAnimationFrame(resizeFrameRef.current);
            if (resizeRef.current.isResizing) onResizeEnd?.();
        };
    }, [handleResizeMove, handleResizeUp, onResizeEnd]);

    const handleMouseEnter = () => {
        setHovered(true);
        onHoverStart(data.id);
    };
    const handleMouseLeave = () => {
        setHovered(false);
        onHoverEnd(data.id);
    };
    const handlesVisible = data.type === CanvasNodeType.Image ? hovered : hovered || isSelected || isConnecting;
    const connectionHandles = <>
        <ConnectionHandleDot nodeWidth={data.width} nodeHeight={data.height} side="left" visible={handlesVisible} onMouseDown={(event) => onConnectStart(event, data.id, "target")} />
        <ConnectionHandleDot nodeWidth={data.width} nodeHeight={data.height} side="right" visible={data.type !== CanvasNodeType.Config && handlesVisible} onMouseDown={(event) => onConnectStart(event, data.id, "source")} />
    </>;

    if (renderDetail === "overview") {
        return (
            <CanvasOverviewNode
                nodeId={data.id}
                title={data.title}
                position={data.position}
                width={data.width}
                height={data.height}
                selected={isSelected}
                media={hasImageContent || hasVideoContent}
                imageSource={hasImageContent ? resolvedImageSource : undefined}
                imageStorageKey={imageStorageKey}
                imageIdentity={data.metadata?.mediaId}
                fill={theme.node.fill}
                placeholderFill={theme.toolbar.activeBg}
                stroke={theme.node.stroke}
                selectionStroke={selectionBlue}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                onMouseDown={(event) => onMouseDown(event, data.id)}
                onContextMenu={(event) => onContextMenu(event, data.id)}
                onImageLoaded={(storageKey) => onImageLoaded?.(data.id, storageKey)}
            >
                {connectionHandles}
                {favorite ? <CanvasCardFavoriteButton action={favorite} /> : null}
                {inputBadgeLabel ? <CanvasInputBadge label={inputBadgeLabel} kind={data.type === CanvasNodeType.Text ? "text" : "image"} /> : null}
            </CanvasOverviewNode>
        );
    }

    return (
        <div
            data-node-id={data.id}
            data-config-form={data.type === CanvasNodeType.Config ? (configCard ? "controls" : "full") : undefined}
            className={`node-element absolute flex select-none flex-col transition-shadow duration-200 ${isSelected ? "z-50" : "z-10"}`}
            style={{
                ...(configCard ? { "--config-card-design-scale": configCard.designScale } : undefined),
                transform: `translate(${data.position.x}px, ${data.position.y}px)`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onContextMenu={(event) => onContextMenu(event, data.id)}
        >
            <CanvasNodeFrame
                selected={isSelected}
                style={{
                    background: hasImageContent || hasVideoContent ? "transparent" : theme.node.fill,
                    borderColor: hasImageContent ? imageBorderColor : isActive ? selectionBlue : isRelated ? theme.node.muted : theme.node.stroke,
                    boxShadow: isActive ? `0 0 0 1px ${selectionBlue}55` : isRelated && !isBatchChild ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)` : undefined,
                }}
                onMouseDown={(event) => onMouseDown(event, data.id)}
                onDoubleClick={(event) => {
                    if (isBatchRoot) {
                        event.stopPropagation();
                        onToggleBatch?.(data.id);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: hasImageContent || hasVideoContent ? "transparent" : theme.node.fill,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: data.metadata?.batchRootId ? (batchClosing ? "canvas-batch-child-out 260ms cubic-bezier(.4,0,.2,1) both" : "canvas-batch-child-in 340ms cubic-bezier(.2,.85,.18,1) both") : undefined,
                            animationDelay: data.metadata?.batchRootId ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    <NodeContent
                        videoVisible={videoVisible}
                        preloadVideoMetadata={preloadVideoMetadata}
                        onVideoDimensions={onVideoDimensions}
                        videoUpload={videoUpload}
                        onRetryVideoUpload={onRetryVideoUpload}
                        onCancelVideoUpload={onCancelVideoUpload}
                        node={data}
                        theme={theme}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        batchOpening={batchOpening}
                        batchRecovering={batchRecovering}
                        renderNodeContent={renderNodeContent}
                        onContentChange={onContentChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onGenerateImage={onGenerateImage}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={() => onSetBatchPrimary?.(data)}
                        imageSource={resolvedImageSource}
                        imageStorageKey={imageStorageKey}
                        imageSourceManaged={imageSourceManaged}
                        imageError={imageError}
                        imageResultState={imageResultState}
                        taskConnectionError={taskConnectionError}
                        onRetryImage={onRetryImage}
                        imageMask={imageMask}
                        onImageLoaded={onImageLoaded}
                    />
                </div>

                {inputBadgeLabel ? <CanvasInputBadge label={inputBadgeLabel} kind={data.type === CanvasNodeType.Text ? "text" : "image"} /> : null}

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}
                {favorite ? <CanvasCardFavoriteButton action={favorite} /> : null}

                {data.type !== CanvasNodeType.Config && !hasImageContent && !hasVideoContent ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} /> : null}

                <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} />
            </CanvasNodeFrame>

            {connectionHandles}

            {showPanel && renderPanel && data.type !== CanvasNodeType.Config ? <div className="absolute left-1/2 top-full z-[70] w-[500px] -translate-x-1/2 pt-4">{renderPanel(data)}</div> : null}
        </div>
    );
}, areCanvasNodePropsEqual);

function areCanvasNodePropsEqual(prev: CanvasNodeProps, next: CanvasNodeProps) {
    return (
        prev.data === next.data &&
        prev.favorite === next.favorite &&
        prev.videoVisible === next.videoVisible &&
        prev.preloadVideoMetadata === next.preloadVideoMetadata &&
        prev.onVideoDimensions === next.onVideoDimensions &&
        prev.videoUpload === next.videoUpload &&
        prev.onRetryVideoUpload === next.onRetryVideoUpload &&
        prev.onCancelVideoUpload === next.onCancelVideoUpload &&
        prev.imageSource === next.imageSource &&
        prev.imageStorageKey === next.imageStorageKey &&
        prev.imageSourceManaged === next.imageSourceManaged &&
        prev.imageError === next.imageError &&
        prev.imageResultState === next.imageResultState &&
        prev.taskConnectionError === next.taskConnectionError &&
        prev.onRetryImage === next.onRetryImage &&
        prev.imageMask === next.imageMask &&
        prev.renderDetail === next.renderDetail &&
        prev.inputBadgeLabel === next.inputBadgeLabel &&
        prev.panelVersion === next.panelVersion &&
        prev.contentVersion === next.contentVersion &&
        prev.isSelected === next.isSelected &&
        prev.isRelated === next.isRelated &&
        prev.isFocusRelated === next.isFocusRelated &&
        prev.isConnectionTarget === next.isConnectionTarget &&
        prev.isConnecting === next.isConnecting &&
        prev.editRequestNonce === next.editRequestNonce &&
        prev.showPanel === next.showPanel &&
        prev.showImageInfo === next.showImageInfo &&
        prev.batchCount === next.batchCount &&
        prev.batchExpanded === next.batchExpanded &&
        prev.batchClosing === next.batchClosing &&
        prev.batchOpening === next.batchOpening &&
        prev.batchRecovering === next.batchRecovering &&
        prev.batchMotion?.x === next.batchMotion?.x &&
        prev.batchMotion?.y === next.batchMotion?.y &&
        prev.batchMotion?.index === next.batchMotion?.index &&
        prev.configCard?.designScale === next.configCard?.designScale
    );
}

function NodeContent(props: NodeContentRendererProps) {
    if (props.videoUpload) return <CanvasVideoUploadContent nodeId={props.node.id} upload={props.videoUpload} visible={props.videoVisible} preloadMetadata={props.preloadVideoMetadata} onRetry={() => props.onRetryVideoUpload?.(props.node.id)} onCancel={() => props.onCancelVideoUpload?.(props.node.id)} />;
    if (props.node.type === CanvasNodeType.Config && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.isBatchRoot) return <ImageNodeContent {...props} />;
    if (hasTaskFeedback(props)) return <CanvasTaskFeedback {...props} />;
    if (props.node.metadata?.status === "loading") return <LoadingContent theme={props.theme} label={props.imageResultState === "loading" ? "图片加载中" : "生成中"} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />;

    const Renderer = nodeContentRenderers[props.node.type];
    return <Renderer {...props} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function LoadingContent({ theme, label = "生成中" }: Pick<NodeContentRendererProps, "theme"> & { label?: string }) {
    return (
        <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span className="text-[10px] tracking-[0.2em]">{label}</span>
        </div>
    );
}

function hasTaskFeedback(props: NodeContentRendererProps) {
    const status = props.node.metadata?.[props.node.type === CanvasNodeType.Video ? "videoTaskStatus" : "imageTaskStatus"];
    return Boolean(props.taskConnectionError || (status && status !== "succeeded"));
}

function CanvasTaskFeedback(props: NodeContentRendererProps) {
    const kind = props.node.type === CanvasNodeType.Video ? "video" : "image";
    return <GenerationTaskFeedback status={props.node.metadata?.[`${kind}TaskStatus`]} issue={props.node.metadata?.[`${kind}TaskIssue`]} error={props.node.metadata?.errorDetails} connectionError={props.taskConnectionError}
        onResume={props.onRetry ? () => props.onRetry!(props.node, "resume") : undefined}
        onRegenerate={props.onRetry ? () => props.onRetry!(props.node, "regenerate") : undefined}
        onReconnect={props.onRetry ? () => props.onRetry!(props.node, "reconnect") : undefined} />;
}

function ErrorContent({ node, theme, onRetry }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{node.metadata?.errorDetails || "生成失败"}</div>
            <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onRetry?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {node.metadata?.errorDetails?.startsWith("图片加载失败") ? "重新加载" : "重试"}
            </button>
        </div>
    );
}

function TextContent({ node, theme, isEditingContent, textareaRef, onContentChange, onStopEditing, onGenerateImage }: NodeContentRendererProps) {
    const textClassName = "thin-scrollbar block h-full w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-4 pt-14 pb-4 m-0 font-mono leading-relaxed";
    const textStyle: React.CSSProperties = {
        fontSize: `${node.metadata?.fontSize || 14}px`,
        lineHeight: 1.625,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
        letterSpacing: 0,
        tabSize: 4,
        textAlign: "left",
        color: theme.node.text,
    };

    return (
        <div className="flex h-full w-full flex-col overflow-hidden">
            <button
                type="button"
                className="absolute right-3 top-3 z-20 inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium opacity-85 backdrop-blur-md transition hover:scale-[1.02] hover:opacity-100"
                style={{ background: `${theme.toolbar.panel}dd`, borderColor: theme.node.stroke, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onGenerateImage?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                title="用文本生图"
                aria-label="用文本生图"
            >
                <ImageIcon className="size-3.5" />
                生图
            </button>
            {isEditingContent ? (
                <textarea
                    ref={textareaRef}
                    className={`${textClassName} resize-none border-none outline-none select-text appearance-none`}
                    style={textStyle}
                    value={node.metadata?.content || ""}
                    onChange={(event) => onContentChange(node.id, event.target.value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : (
                <div className={textClassName} style={textStyle}>
                    {node.metadata?.content || <span style={{ color: theme.node.placeholder }}>双击编辑文字</span>}
                </div>
            )}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    const content = props.imageSourceManaged ? props.imageSource : props.node.metadata?.content;
    if (!content && props.isBatchRoot && !props.imageSourceManaged) {
        const content = hasTaskFeedback(props) ? <CanvasTaskFeedback {...props} /> :
            props.node.metadata?.status === "loading" ? (
                <LoadingContent theme={props.theme} label={props.imageResultState === "loading" ? "图片加载中" : "生成中"} />
            ) : props.node.metadata?.status === "error" ? (
                <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />
            ) : (
                <EmptyImageContent {...props} isBatchRoot={false} />
            );
        return (
            <BatchFrame batchCount={props.batchCount} batchExpanded={props.batchExpanded} batchOpening={props.batchOpening} batchRecovering={props.batchRecovering} onToggleBatch={props.onToggleBatch}>
                {content}
            </BatchFrame>
        );
    }
    if (!content && !props.imageSourceManaged) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            isBatchRoot={props.isBatchRoot}
            batchCount={props.batchCount}
            batchExpanded={props.batchExpanded}
            batchOpening={props.batchOpening}
            batchRecovering={props.batchRecovering}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            imageSource={content}
            imageStorageKey={props.imageStorageKey}
            imageError={props.imageError}
            onRetryImage={props.onRetryImage}
            imageMask={props.imageMask}
            onImageLoaded={props.onImageLoaded}
            onRetry={props.onRetry}
        />
    );
}

function EmptyImageContent({ theme, isBatchRoot, batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch }: NodeContentRendererProps) {
    const content = (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: theme.toolbar.activeBg }}>
                <ImageIcon className="size-6 opacity-30" />
            </div>
            <span className="text-[10px] tracking-[0.18em] opacity-50">空图片节点</span>
        </div>
    );
    if (isBatchRoot)
        return (
            <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
                {content}
            </BatchFrame>
        );
    return content;
}

function VideoNodeContent({ node, videoVisible, preloadVideoMetadata, onVideoDimensions }: NodeContentRendererProps) {
    return <CanvasVideoContent nodeId={node.id} mediaId={node.metadata?.mediaId} legacyURL={node.metadata?.content} visible={videoVisible} draggable preloadMetadata={preloadVideoMetadata} showGenerationFooter={false} onDimensions={onVideoDimensions ? (dimensions) => onVideoDimensions(node.id, node.metadata?.mediaId, dimensions) : undefined} />;
}

function ImageContent({
    node,
    imageSource,
    imageStorageKey,
    imageError,
    onRetryImage,
    imageMask,
    isBatchRoot,
    batchCount,
    batchExpanded,
    batchOpening,
    batchRecovering,
    onToggleBatch,
    onSetBatchPrimary,
    onImageLoaded,
    onRetry,
}: {
    node: CanvasNodeData;
    imageSource?: string;
    imageStorageKey?: string;
    imageError?: string;
    onRetryImage?: (nodeId: string) => void;
    imageMask?: ImageMask;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
    onImageLoaded?: (nodeId: string, storageKey: string) => void;
    onRetry?: (node: CanvasNodeData, action?: GenerationRecoveryAction) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchChild = Boolean(node.metadata?.batchRootId);

    return (
        <BatchFrame batchCount={isBatchRoot ? batchCount : 0} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
            <div className="relative h-full w-full overflow-hidden rounded-3xl">
                <CanvasReadyImage
                    key={node.metadata?.mediaId || node.id}
                    src={imageSource}
                    alt={node.title}
                    error={imageError}
                    loading={<div className="h-full w-full" style={{ background: theme.node.fill }}><LoadingContent theme={theme} label="图片加载中" /></div>}
                    onRetry={() => onRetryImage?.(node.id)}
                    onReady={() => {
                        if (imageStorageKey) onImageLoaded?.(node.id, imageStorageKey);
                    }}
                    className={node.metadata?.freeResize ? "object-fill" : "object-contain"}
                />
                {imageMask?.strokes.length ? <CanvasImageMaskOverlay mask={imageMask} /> : null}
                {node.metadata?.localUploadState && <CanvasMediaUploadStatus stage={node.metadata.localUploadState} progress={node.metadata.localUploadProgress} error={node.metadata.localUploadError} onRetry={onRetry ? () => onRetry(node) : undefined} />}
            </div>
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1 rounded-full border px-2.5 text-xs font-semibold shadow-[0_6px_18px_rgba(15,23,42,.10)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: `${theme.toolbar.panel}d9`, borderColor: `${theme.toolbar.border}cc`, color: theme.node.text }}
                    aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none text-[#2f80ff]">{batchCount}</span>
                    <ChevronRight className={`size-3.5 opacity-55 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
            {isBatchChild ? (
                <button
                    type="button"
                    className="absolute right-3 top-3 z-30 flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium opacity-0 shadow-[0_8px_20px_rgba(68,64,60,.13)] backdrop-blur-md transition group-hover/batch:opacity-100 hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onSetBatchPrimary?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <Star className="size-3.5 text-[#2f80ff]" />
                    设为主图
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function BatchFrame({ batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch, children }: { batchCount: number; batchExpanded: boolean; batchOpening: boolean; batchRecovering: boolean; onToggleBatch?: () => void; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div
            className="group/batch relative h-full w-full overflow-visible"
            onDoubleClick={
                isBatchRoot
                    ? (event) => {
                          event.stopPropagation();
                          onToggleBatch?.();
                      }
                    : undefined
            }
        >
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 5) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_14px_34px_rgba(68,64,60,.16)] transition-all duration-300 group-hover/batch:translate-x-2"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded && !batchOpening ? 0.34 : 1,
                                transform:
                                    batchOpening || batchRecovering ? `translate(${54 + index * 22}px, ${20 + index * 12}px) rotate(${8 + index * 5}deg) scale(.98)` : `translate(${34 + index * 18}px, ${14 + index * 10}px) rotate(${6 + index * 4}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
