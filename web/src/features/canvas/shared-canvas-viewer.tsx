"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Dropdown, Spin } from "antd";
import { Download, Eye, Image, Images, Star, Video } from "lucide-react";
import Link from "next/link";
import { saveAs } from "file-saver";
import { CanvasReadyImage } from "@/components/canvas/canvas-ready-image";
import { canvasNodeSelectionColor } from "@/components/canvas/canvas-node-primitives";
import { appPath } from "@/lib/app-path";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { canvasGraphMediaRefreshDelay, canvasMaterialAccess, canvasRevisionKey, fetchCanvasGraphMedia, fetchCanvasRevision, fetchSharedCanvas, isCanvasAccessRevoked, type CanvasScope } from "@/services/api/shared-canvas";
import type { CanvasProjectDetail } from "@/services/api/canvas-projects";
import type { VideoMediaAccess } from "@/services/api/video-media";
import { readImageDownload } from "@/services/image-download";
import { issueVideoDownload } from "@/services/video-download";
import { ConnectionPath } from "./components/canvas-connections";
import { CanvasMaterialPanel } from "./components/canvas-material-panel";
import { CanvasCardFavoriteButton } from "./components/canvas-card-favorite-button";
import { Minimap } from "./components/canvas-mini-map";
import { CanvasVideoContent, ScopedVideoResourceProvider } from "./components/canvas-video-content";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { InfiniteCanvas, type InfiniteCanvasHandle } from "./components/infinite-canvas";
import { MaterialImagePreviewModal, type MaterialImagePreview } from "./components/material-image-preview";
import { useCanvasCardFavorites, useCanvasMaterialCacheSync } from "./hooks/use-canvas-material-favorite";
import { CanvasImageMaskOverlay } from "./image-mask/canvas-image-mask-overlay";
import { resolveCanvasNodeMask, type CanvasMaskResources } from "./image-mask/mask-resources";
import { getCanvasImageVariant, type CanvasImageVariant } from "./media/canvas-media-policy";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "./types";
import { locateCanvasMaterial, nodeMaterialID } from "./utils/canvas-materials";
import { getCanvasViewportBounds } from "./utils/canvas-viewport-bounds";

export function SharedCanvasViewer({ ownerUid, projectId }: CanvasScope) {
    const scope = useMemo(() => ({ ownerUid, projectId }), [ownerUid, projectId]);
    const [revoked, setRevoked] = useState(false);
    const [lastDocument, setLastDocument] = useState<CanvasProjectDetail>();
    const deny = useCallback(() => setRevoked(true), []);
    const revision = useQuery({
        queryKey: canvasRevisionKey(scope),
        queryFn: ({ signal }) => fetchCanvasRevision(scope, signal),
        enabled: !revoked,
        retry: false,
        refetchInterval: 4000,
        refetchOnWindowFocus: "always",
    });
    useCanvasMaterialCacheSync(scope, revision.data?.revision, revision.data?.materials, revision.data?.materialFavorites);
    const doc = useQuery({
        queryKey: ["shared-canvas-document", ownerUid, projectId, revision.data?.revision],
        queryFn: ({ signal }) => fetchSharedCanvas(scope, signal),
        enabled: !!revision.data && !revoked,
        placeholderData: (previous) => previous,
        staleTime: Infinity,
        retry: (count, error) => count < 1 && !isCanvasAccessRevoked(error),
    });
    useEffect(() => {
        if (doc.data) setLastDocument(doc.data);
    }, [doc.data]);
    const savedDocument = doc.data ?? lastDocument;
    const error = revision.error || doc.error;
    const retry = () => void (revision.error ? revision.refetch() : doc.refetch());
    const accessDenied = revoked || isCanvasAccessRevoked(revision.error) || isCanvasAccessRevoked(doc.error);
    useEffect(() => {
        if (accessDenied) deny();
    }, [accessDenied, deny]);

    if (accessDenied || (!savedDocument && error)) return (
        <div className="grid h-full place-items-center p-6">
            <Alert type="error" showIcon title={accessDenied ? "你已没有这张画布的访问权限" : error?.message}
                action={accessDenied ? <Link href={appPath("/shared-canvas")}>返回共享画布</Link>
                    : <Button onClick={retry}>重新加载</Button>} />
        </div>
    );
    if (!savedDocument) return <div className="grid h-full place-items-center"><Spin /></div>;
    return <ViewerScene scope={scope} project={savedDocument} ownerName={revision.data?.ownerName} favoritesVersion={revision.data?.materialFavorites}
        canAddFavorite={revision.data?.materialFavoritesEnabled} loadError={error?.message} onReload={retry} onAccessRevoked={deny} />;
}

function ViewerScene({ scope, project, ownerName, favoritesVersion, canAddFavorite, loadError, onReload, onAccessRevoked }: { scope: CanvasScope; project: CanvasProjectDetail; ownerName?: string; favoritesVersion?: string; canAddFavorite?: boolean; loadError?: string; onReload: () => void; onAccessRevoked: () => void }) {
    const { message } = App.useApp();
    const { ownerUid, projectId } = scope;
    const [viewport, setViewport] = useState<ViewportTransform>(() => project.document.viewport);
    const [selected, setSelected] = useState<string>();
    const [contextNodeId, setContextNodeId] = useState<string>();
    const [open, setOpen] = useState(false);
    const [minimap, setMinimap] = useState(false);
    const [preview, setPreview] = useState<MaterialImagePreview>();
    const [size, setSize] = useState({ width: 0, height: 0 });
    const container = useRef<HTMLDivElement>(null);
    const canvas = useRef<InfiniteCanvasHandle>(null);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { nodes, connections, backgroundMode, maskResources } = project.document;
    const nodeMap = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const contextNode = contextNodeId ? nodeMap.get(contextNodeId) : undefined;
    const nodeIds = useMemo(() => nodes.map((node) => node.id), [nodes]);
    const materialIDs = useMemo(() => new Set(nodes.flatMap((node) => nodeMaterialID(node) || [])), [nodes]);
    const favoriteFor = useCanvasCardFavorites(scope, materialIDs.size > 0, canAddFavorite, favoritesVersion);
    const contextFavorite = favoriteFor(contextNode ? nodeMaterialID(contextNode) : undefined);
    const bounds = getCanvasViewportBounds(viewport, size, 300);
    const graphMedia = useQuery({
        queryKey: ["shared-canvas-graph-media", ownerUid, projectId, project.revision],
        queryFn: ({ signal }) => fetchCanvasGraphMedia(scope, signal),
        enabled: materialIDs.size > 0,
        placeholderData: (previous) => previous,
        staleTime: ({ state }) => canvasGraphMediaRefreshDelay(state.data, state.dataUpdatedAt, state.dataUpdatedAt) || Infinity,
        retry: (count, error) => count < 1 && !isCanvasAccessRevoked(error),
        refetchInterval: ({ state }) => canvasGraphMediaRefreshDelay(state.data, state.dataUpdatedAt),
    });
    // Keep the video resource manager stable across graph updates so playing
    // videos stay mounted. Recovery still obtains a fresh URL for that file.
    const graphMediaRef = useRef(graphMedia.data);
    graphMediaRef.current = graphMedia.data;
    const loadAccess = useCallback(async (id: string, signal?: AbortSignal, refresh?: boolean) => {
        signal?.throwIfAborted();
        const cached = graphMediaRef.current?.get(id);
        // A zero expiry represents a local URL that authorizes each read.
        const expiry = Date.parse(cached?.expiresAt || "");
        if (!refresh && cached && (!(expiry > 0) || expiry > Date.now())) return cached;
        return canvasMaterialAccess({ ownerUid, projectId }, id, false, signal);
    }, [ownerUid, projectId]);
    const { error: graphMediaError, refetch: refetchGraphMedia } = graphMedia;
    const retryGraphMedia = useCallback(() => { void refetchGraphMedia({ cancelRefetch: false }); }, [refetchGraphMedia]);
    useEffect(() => {
        if (isCanvasAccessRevoked(graphMediaError)) onAccessRevoked();
    }, [graphMediaError, onAccessRevoked]);
    useEffect(() => {
        if (!container.current) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
        });
        observer.observe(container.current);
        return () => observer.disconnect();
    }, []);
    const deselect = useCallback(() => setSelected(undefined), []);
    const selectedNode = selected ? nodeMap.get(selected) : undefined;
    const selectedMaterial = selectedNode ? nodeMaterialID(selectedNode) : undefined;
    const selectedIsImage = selectedNode?.type === CanvasNodeType.Image;
    const locate = (id: string) => {
        const panelWidth = Math.min(416, window.innerWidth - 32);
        const remaining = size.width - panelWidth;
        if (remaining < 300) setOpen(false);
        const target = locateCanvasMaterial(id, nodes, canvas.current?.getViewport() ?? viewport, size, remaining < 300 ? size.width : remaining);
        if (!target) return;
        setSelected(target.id);
        setViewport(target.viewport);
    };
    const previewImage = async (node: CanvasNodeData, id?: string) => {
        try {
            const url = id ? (await loadAccess(id, undefined, true)).url : node.metadata?.content;
            if (url) setPreview({ title: node.title, url });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "预览失败");
        }
    };
    const downloadNode = async (node: CanvasNodeData, id: string) => {
        const controller = new AbortController();
        try {
            const access = await canvasMaterialAccess(scope, id, true, controller.signal, node.title);
            if (node.type === CanvasNodeType.Video) {
                issueVideoDownload(access.url);
            } else {
                const blob = await readImageDownload({ filename: node.title, url: access.url }, controller.signal);
                const type = blob.type.split("/")[1]?.replace("jpeg", "jpg");
                saveAs(blob, type ? `${node.title || "图片"}.${type}` : node.title);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "下载失败");
        }
    };
    return (
        <ScopedVideoResourceProvider scope={JSON.stringify([ownerUid, projectId])} nodeIds={nodeIds} loadAccess={loadAccess}>
            <main className="relative h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
                <header className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-start justify-between gap-3 p-4">
                    <div className="min-w-0 rounded-lg bg-background/90 px-3 py-2 shadow-sm">
                        <h1 className="truncate text-sm font-semibold">{project.title}</h1>
                        <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-stone-600 dark:text-stone-400">
                            {ownerName ? <span className="truncate">{ownerName} 的画布</span> : null}
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-stone-300 px-2 leading-[18px] text-stone-700 dark:border-white/20 dark:text-stone-200"><Eye className="size-3" />只读</span>
                        </div>
                    </div>
                    <Button className="pointer-events-auto" icon={<Images className="size-4" />} aria-expanded={open} onClick={() => setOpen((value) => !value)}>素材</Button>
                </header>
                {loadError ? <div role="status" className="absolute left-4 top-24 z-30 flex items-center gap-2 rounded bg-background px-3 py-2 text-xs">
                    {loadError}<Button size="small" onClick={onReload}>重新加载</Button>
                </div> : null}
                <InfiniteCanvas ref={canvas} containerRef={container} viewport={viewport} onViewportChange={setViewport} onCanvasDeselect={deselect} panOnBackground backgroundMode={backgroundMode}
                    onContextMenu={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}>
                    <svg className="pointer-events-none absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible">
                        {connections.map((edge) => {
                            const from = nodeMap.get(edge.fromNodeId);
                            const to = nodeMap.get(edge.toNodeId);
                            return from && to ? <ConnectionPath key={edge.id} connection={edge} from={from} to={to} active={selected === from.id || selected === to.id} onSelect={deselect} /> : null;
                        })}
                    </svg>
                    {nodes.map((node) => {
                        const { x, y } = node.position;
                        const visible = x + node.width >= bounds.left && x <= bounds.right && y + node.height >= bounds.top && y <= bounds.bottom;
                        const id = nodeMaterialID(node);
                        const favorite = visible ? favoriteFor(id) : undefined;
                        const isImage = node.type === CanvasNodeType.Image;
                        const menu = [
                            ...(isImage && (id || node.metadata?.content) ? [{ key: "preview", label: "查看大图", icon: <Eye className="size-4" />, onClick: () => void previewImage(node, id) }] : []),
                            ...(id ? [{ key: "download", label: "下载", icon: <Download className="size-4" />, onClick: () => void downloadNode(node, id) }] : []),
                            ...(contextNodeId === node.id && contextFavorite ? [{
                                key: "favorite", label: contextFavorite.label,
                                icon: <Star className={contextFavorite.favorited ? "size-4 fill-current text-amber-300" : "size-4"} />,
                                disabled: !contextFavorite.onClick,
                                onClick: contextFavorite.onClick,
                            }] : []),
                        ];
                        const card = (
                            <div key={node.id} data-node-id={node.id} data-viewer-node
                                className="absolute cursor-pointer overflow-hidden rounded-xl border"
                                style={{ left: x, top: y, width: node.width, height: node.height, background: theme.node.fill,
                                    borderColor: selected === node.id ? canvasNodeSelectionColor : theme.node.stroke,
                                    boxShadow: selected === node.id ? `0 0 0 2px ${canvasNodeSelectionColor}` : undefined }}
                                role="group" aria-label={node.title} tabIndex={0}
                                onClick={() => setSelected(node.id)}
                                onKeyDown={(event) => { if (event.key === "Enter" && event.currentTarget === event.target) setSelected(node.id); }}
                                onDoubleClick={isImage ? () => void previewImage(node, id) : undefined}
                                onContextMenu={() => setSelected(node.id)}>
                                {visible ? <ViewerNodeContent node={node} materialID={id} access={id ? graphMedia.data?.get(id) : undefined}
                                    loadingMedia={graphMedia.isPending || graphMedia.isPlaceholderData} retryMedia={retryGraphMedia}
                                    scale={viewport.k} selected={selected === node.id} maskResources={maskResources} /> : null}
                                {favorite ? <CanvasCardFavoriteButton action={favorite} /> : null}
                            </div>
                        );
                        return menu.length ? <Dropdown key={node.id} trigger={["contextMenu"]} open={contextNodeId === node.id}
                            onOpenChange={(visible) => setContextNodeId((current) => visible ? node.id : current === node.id ? undefined : current)}
                            menu={{ items: menu }}>{card}</Dropdown> : card;
                    })}
                </InfiniteCanvas>
                {selectedNode && (selectedMaterial || (selectedIsImage && selectedNode.metadata?.content)) ? (
                    // Screen position of the selected card's top-left corner; the canvas fills this element.
                    <div className="absolute z-30 flex -translate-y-full gap-1 rounded-lg border border-stone-200 bg-background p-1 shadow-sm dark:border-stone-700"
                        style={{ left: selectedNode.position.x * viewport.k + viewport.x, top: selectedNode.position.y * viewport.k + viewport.y - 8 }}>
                        {selectedIsImage ? <Button type="text" size="small" icon={<Eye className="size-4" />} onClick={() => void previewImage(selectedNode, selectedMaterial)}>查看大图</Button> : null}
                        {selectedMaterial ? <Button type="text" size="small" icon={<Download className="size-4" />} onClick={() => void downloadNode(selectedNode, selectedMaterial)}>下载</Button> : null}
                    </div>
                ) : null}
                {minimap ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}
                <CanvasZoomControls viewing scale={viewport.k} onScaleChange={(scale) => setViewport((prev) => ({
                    k: scale, x: size.width / 2 - (size.width / 2 - prev.x) * scale / prev.k, y: size.height / 2 - (size.height / 2 - prev.y) * scale / prev.k,
                }))} onReset={() => setViewport(project.document.viewport)} isMiniMapOpen={minimap} onToggleMiniMap={() => setMinimap((value) => !value)} />
                <CanvasMaterialPanel scope={scope} open={open} onClose={() => setOpen(false)} favoritesVersion={favoritesVersion}
                    canAddFavorite={canAddFavorite} referencedIDs={materialIDs} onLocate={locate} onAccessRevoked={onAccessRevoked} />
                <MaterialImagePreviewModal preview={preview} onClose={() => setPreview(undefined)} />
            </main>
        </ScopedVideoResourceProvider>
    );
}

function ViewerNodeContent({ node, materialID, access, loadingMedia, retryMedia, scale, selected, maskResources }: {
    node: CanvasNodeData;
    materialID?: string;
    access?: VideoMediaAccess;
    loadingMedia: boolean;
    retryMedia: () => void;
    scale: number;
    selected: boolean;
    maskResources?: CanvasMaskResources;
}) {
    const metadata = node.metadata;
    if (node.type === CanvasNodeType.Video && (materialID || metadata?.content)) {
        if (materialID && !access) return <ViewerMediaStatus loading={loadingMedia} retry={retryMedia} />;
        return <CanvasVideoContent nodeId={node.id} mediaId={materialID} legacyURL={materialID ? undefined : metadata?.content} inlineControls showGenerationFooter={false} />;
    }
    if (node.type === CanvasNodeType.Image && (materialID || metadata?.content)) {
        const mask = metadata?.sourceNodeId ? undefined : resolveCanvasNodeMask(node, maskResources);
        return <>
            <ViewerImage node={node} access={access} legacyURL={materialID ? undefined : metadata?.content}
                loading={loadingMedia} retry={retryMedia} scale={scale} selected={selected} />
            {mask?.strokes.length ? <CanvasImageMaskOverlay mask={mask} /> : null}
        </>;
    }
    if (node.type === CanvasNodeType.Text || node.type === CanvasNodeType.Config) {
        const config = node.type === CanvasNodeType.Config;
        return <div className="flex size-full flex-col gap-2 overflow-hidden whitespace-pre-wrap break-words p-4" style={{ fontSize: metadata?.fontSize || 14 }}>
            {config ? <><strong>{node.title}</strong><span>{metadata?.videoProviderName || metadata?.imageProviderName}</span></> : metadata?.content || metadata?.prompt || node.title}
        </div>;
    }
    return <div className="grid size-full place-items-center text-sm opacity-65">
        {metadata?.status === "loading" ? <div role="status" className="flex flex-col items-center gap-2"><Spin size="small" />生成中</div>
            : metadata?.status === "error" ? <span>生成失败</span> : node.type === CanvasNodeType.Video ? <Video className="size-6" /> : <Image className="size-6" />}
    </div>;
}

function ViewerImage({ node, access, legacyURL, loading, retry, scale, selected }: {
    node: CanvasNodeData;
    access?: VideoMediaAccess;
    legacyURL?: string;
    loading: boolean;
    retry: () => void;
    scale: number;
    selected: boolean;
}) {
    const previous = useRef<Exclude<CanvasImageVariant, "none">>(undefined);
    const variant = getCanvasImageVariant({ visible: true, width: node.width, height: node.height, scale, pinned: selected, currentVariant: previous.current });
    useEffect(() => {
        if (variant !== "none") previous.current = variant;
    }, [variant]);
    const src = access ? (variant === "thumbnail" && access.previewUrl ? access.previewUrl : access.url) : legacyURL;
    if (!src) return <ViewerMediaStatus loading={loading} retry={retry} />;
    return <CanvasReadyImage src={src} alt={node.title} className={node.metadata?.freeResize ? "object-fill" : "object-contain"} onRetry={retry} />;
}

function ViewerMediaStatus({ loading, retry }: { loading: boolean; retry: () => void }) {
    return <div className="grid size-full place-items-center text-xs opacity-65">
        {loading ? <Spin size="small" /> : <Button size="small" type="text" onClick={(event) => { event.stopPropagation(); retry(); }}>重新加载素材</Button>}
    </div>;
}
