"use client";

import { useQuery } from "@tanstack/react-query";
import { portalSessionQuery } from "@/services/api/session";
import { canvasRevisionKey, fetchCanvasRevision } from "@/services/api/shared-canvas";
import type { MediaAsset } from "@/stores/use-asset-store";
import { CanvasInviteDialog, CanvasInvitedAvatars } from "../components/canvas-invite-dialog";
import { CanvasMaterialPanel } from "../components/canvas-material-panel";
import { useCanvasCardFavorite, useCanvasMaterialCacheSync } from "../hooks/use-canvas-material-favorite";
import { locateCanvasMaterial, nodeMaterialID } from "../utils/canvas-materials";

import { regenerationNeedsConfirmation, type GenerationRecoveryAction } from "@/lib/generation-task-state";
import { prepareVideoUpload, trimVideoMedia, uploadVideoMedia, type VideoTrimRange } from "@/services/api/video-media";
import { createCanvasLocalVideoUploadController, videoUploadSourceIdentity, type LocalVideoUploadView } from "../media/canvas-local-video-upload-controller";

import { CanvasConnectionCreateMenu } from "@/components/canvas-connection-create-menu";
import { CanvasEditorTopBar } from "@/components/canvas/canvas-editor-top-bar";
import { useEditorNavigation } from "@/components/layout/editor-navigation";
import { useNavigationRoute } from "@/components/layout/use-navigation-route";

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent as ReactChangeEvent, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from "react";
import { useParams, useRouter } from "next/navigation";
import { ImageIcon, Images, List, Plus, Redo2, Settings2, Trash2, Undo2, Upload, UserPlus, Video } from "lucide-react";
import { DownloadProgress, useImageDownloads, useVideoDownloads } from "@/components/image-download-progress";

import { getImageGenerationTask, getImageGenerationTaskByClientRequest, resumeImageGenerationTask, requestEdit, requestGeneration, uploadUserImage } from "@/services/api/image";
import { importCanvasPublicImages } from "@/services/api/canvas-projects";
import { canApplyPublicImageMigration, hasPublicImageMigrationCandidates, normalizePublicImageReferences } from "../utils/canvas-public-image-migration";
import { fetchPublicImageAccess, importPublicImage } from "@/services/api/public-images";
import { downloadVideo } from "@/services/video-download";
import { requestVideoGeneration } from "@/services/api/video";
import { resolveSelectedModel } from "@/lib/model-selection";
import { defaultConfig, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import {
    deleteStoredImages,
    getImageBlob,
    getRemoteImageAccess,
    imageStorageKeyForMedia,
    imageToDataUrl,
    loadMediaImage,
    mediaIdFromImageStorageKey,
    promoteImageStorageKey,
    releaseImageObjectURL,
    resolveImageUrl,
    resolveRemoteImage,
    uploadImage,
    type UploadedImage,
} from "@/services/image-storage";
import { hydrateCanvasImages, imageMetadata } from "@/services/canvas-image-hydration";
import { resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { nanoid } from "nanoid";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { appPath } from "@/lib/app-path";
import { clipboardImageFile } from "@/lib/clipboard-image";
import { type ImageAsset, type VideoAsset, useAssetStore } from "@/stores/use-asset-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl } from "../utils/canvas-image-data";
import { buildGenerationConfig, getInputSummary, replaceNodeWithUploadedVideo, resetInterruptedGeneration, snapshotConfigNodeProviderSelection, withoutLegacyModel } from "../utils/canvas-generation-utils";
import { hiddenBatchNodeIds } from "../utils/canvas-graph-utils";
import { buildConnectionPathData, getConnectionCurve } from "../utils/canvas-connection-geometry";
import { isCanvasConnectionNearViewport, shouldRenderCanvasConnection } from "../utils/canvas-connection-visibility";
import { canvasImageDownloadTargets, canvasVideoDownloadSelection, selectedDownloadableImageNodes } from "../utils/canvas-download-utils";
import { collectDroppedImageFiles, collectDroppedMediaFiles, importDroppedImageFiles, layoutDroppedImageGrid } from "../utils/canvas-file-drop";
import { createPublicImageImportController } from "../utils/canvas-public-image-import";
import { fitNodeSize, nodeSizeFromRatio, videoNodeSize, fitVideoNode } from "../utils/canvas-node-size";
import { isCanvasNodeNearViewport } from "../utils/canvas-node-visibility";
import { getCanvasViewportSize } from "../utils/canvas-viewport-size";
import { App, Button, Modal } from "antd";
import { flushSync } from "react-dom";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "../constants";
import { ActiveConnectionPath, ConnectionPath } from "../components/canvas-connections";
import { imageInputLabel } from "@/lib/generation-input-order";
import { CONFIG_COMPACT_MAX_SCALE, getConfigCardView } from "@/lib/canvas-config-card";
import { CanvasConfigNodePanel } from "../components/canvas-config-node-panel";
import { CanvasNodeContextMenu } from "../components/canvas-context-menu";
import { CanvasNodeAngleDialog } from "../components/canvas-node-angle-dialog";
import { CanvasNodeCropDialog } from "../components/canvas-node-crop-dialog";
import { CanvasNodeVideoTrimDialog } from "../components/canvas-node-video-trim-dialog";
import type { ImageCropRect } from "../utils/canvas-image-crop";
import { buildNodeGenerationContext, buildNodeGenerationInputs, hydrateNodeGenerationContext, type NodeGenerationInput } from "../components/canvas-node-generation";
import { CanvasNodeHoverToolbar } from "../components/canvas-node-hover-toolbar";
import { InfiniteCanvas, type InfiniteCanvasHandle } from "../components/infinite-canvas";
import { Minimap } from "../components/canvas-mini-map";
import { CanvasNode } from "../components/canvas-node";
import { VideoResourceProvider, useExternalVideoNodes } from "../components/canvas-video-content";
import { CanvasNodePromptPanel } from "../components/canvas-node-prompt-panel";
import { CanvasNodeResultPanel } from "../components/canvas-node-result-panel";
import { CanvasVideoResultPanel } from "../components/canvas-video-result-panel";
import { isGeneratedImageResult, generatedImageDetails, isGeneratedVideoResult, clearGeneratedImageIdentity } from "../utils/canvas-generated-result";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { CanvasBootstrapFeedback, CanvasSyncFeedback } from "../components/canvas-sync-feedback";
import { createCanvasCanonicalRestore } from "./canvas-canonical-restore";
import { CanvasImageMaskDialog } from "../image-mask/canvas-image-mask-dialog";
import { resolveCanvasNodeMask, type CanvasMaskResources } from "../image-mask/mask-resources";
import { videoAssetDimensions } from "../components/material-video-asset";
import { PRIVATE_IMAGE_DRAG_TYPE, PRIVATE_VIDEO_DRAG_TYPE, PUBLIC_IMAGE_DRAG_TYPE, readImageDropPayload, type PrivateImageDropPayload, type PublicImageDropPayload } from "../components/material-image-drag";
import { useCanvasStore, selectCanvasProjectSummaries } from "../stores/use-canvas-store";
import { useCanvasProjectOpen } from "../sync/use-canvas-project-open";
import { useCanvasDocumentSync, type CanvasEditorDocument } from "../hooks/use-canvas-document-sync";
import { useCanvasKeyboard } from "../hooks/use-canvas-keyboard";
import { useCanvasHistory } from "../hooks/use-canvas-history";
import { restoreCanvasVideoMuteMarkers, sameCanvasHistoryNodes, useCanvasVideoMute } from "../hooks/use-canvas-video-mute";
import { useCanvasInteractions } from "../hooks/use-canvas-interactions";
import { useCanvasGeneration } from "../hooks/use-canvas-generation";
import { getCanvasRenderDetail } from "../media/canvas-media-policy";
import { buildCanvasMediaTargets, useCanvasImageResources } from "../media/use-canvas-image-resources";
import { createCanvasLocalImageUploadController, type LocalImageUploadIntent } from "../media/canvas-local-image-upload-controller";
import { isLocalImageUploadNode } from "../utils/canvas-local-image-upload";
import { CANVAS_NODE_CLIPBOARD_TYPE, captureCanvasClipboard, decodeCanvasClipboard, encodeCanvasClipboard, placeCanvasClipboard, type CanvasClipboardGraph } from "../utils/canvas-node-clipboard";
import { logCanvasPerf, useCanvasPerfDebugRegistration, useCanvasPerfRender } from "../utils/canvas-performance-debug";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type ContextMenuState, type Position, type ViewportTransform } from "../types";

type CanvasHistoryEntry = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    maskResources: CanvasMaskResources;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

type ConfigInputBadge = {
    kind: "image" | "text";
    index: number;
    configNodeId: string;
    label: string;
};

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const CANVAS_MEDIA_PREFETCH_PADDING = 384;

function canHydrateCanvasImage(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image) return false;
    const metadata = node.metadata;
    return Boolean(metadata?.mediaId || metadata?.publicImageId || metadata?.storageKey || metadata?.content?.startsWith("data:image/"));
}

export function createCanvasImageHydrationPlan(nodes: CanvasNodeData[], viewport: ViewportTransform, viewportSize: { width: number; height: number }, { deferRemoteMedia = false }: { deferRemoteMedia?: boolean } = {}) {
    const shouldDeferToRuntime = (node: CanvasNodeData) => deferRemoteMedia && Boolean(node.metadata?.mediaId);
    const shouldHydrate = (node: CanvasNodeData) => canHydrateCanvasImage(node) && !shouldDeferToRuntime(node) && isCanvasNodeNearViewport(node, viewport, viewportSize);
    const initialNodes = nodes.filter(shouldHydrate);
    const pendingImageIds = new Set(nodes.filter((node) => canHydrateCanvasImage(node) && !shouldDeferToRuntime(node)).map((node) => node.id));
    initialNodes.forEach((node) => pendingImageIds.delete(node.id));
    return { initialNodes, pendingImageIds, shouldHydrate };
}

function createCanvasNode(type: CanvasNodeType, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getNodeSpec(type);
    const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    return {
        id,
        type,
        title: spec.title,
        position: {
            x: position.x - spec.width / 2,
            y: position.y - spec.height / 2,
        },
        width: spec.width,
        height: spec.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function CanvasRefreshShell() {
    return (
        <main className="relative h-full min-h-0 overflow-hidden bg-background text-foreground">
            <div
                className="absolute inset-0 opacity-60"
                style={{
                    backgroundImage: "radial-gradient(circle, var(--border) 1px, transparent 1px)",
                    backgroundSize: "28px 28px",
                }}
            />

            <div className="absolute bottom-5 left-1/2 z-50 flex h-14 -translate-x-1/2 items-center gap-1 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                {Array.from({ length: 7 }).map((_, index) => (
                    <div key={index} className="size-8 rounded-md bg-current opacity-10" />
                ))}
            </div>

            <div className="absolute bottom-24 left-6 z-50 h-40 w-[240px] rounded-lg border shadow-2xl backdrop-blur-sm" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                <div className="absolute left-7 top-7 h-5 w-12 rounded-sm bg-current opacity-10" />
                <div className="absolute left-28 top-16 h-6 w-16 rounded-sm bg-current opacity-10" />
                <div className="absolute bottom-7 left-16 h-8 w-20 rounded-sm bg-current opacity-10" />
                <div className="absolute inset-5 rounded border border-current opacity-15" />
            </div>

            <div className="absolute bottom-5 left-5 z-50 flex h-14 w-[260px] items-center gap-2 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="h-1 flex-1 rounded-full bg-current opacity-10" />
                <div className="h-4 w-10 rounded bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
            </div>
        </main>
    );
}

function InfiniteCanvasPage() {
    const { message, modal } = App.useApp();
    const params = useParams<{ id: string }>();
    const router = useRouter();
    const editorNavigation = useEditorNavigation();
    const { home } = useNavigationRoute();
    const projectId = params.id;
    const videoSessionRef = useRef(0);
    const videoProjectRef = useRef(projectId);
    if (videoProjectRef.current !== projectId) {
        videoSessionRef.current += 1;
        videoProjectRef.current = projectId;
    }
    useEffect(() => {
        const unsubscribe = useCanvasStore.subscribe((state, previous) => {
            if (state.syncScope !== previous.syncScope) videoSessionRef.current += 1;
        });
        return () => {
            videoSessionRef.current += 1;
            unsubscribe();
        };
    }, []);
    const getVideoSessionScope = useCallback(() => `${videoProjectRef.current}:${videoSessionRef.current}:${useCanvasStore.getState().canonicalGeneration}`, []);
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<InfiniteCanvasHandle>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    const didInitialCenterRef = useRef(false);
    const toolbarHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingCanvasImageHydrationIdsRef = useRef<Set<string>>(new Set());
    const renderedLegacyCanvasImageStorageByIdRef = useRef<Map<string, string>>(new Map());
    const resumedLocalUploadKeysRef = useRef<Set<string>>(new Set());
    const privateAssetRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const effectiveConfig = useEffectiveConfig();
    const aiStatus = useConfigStore((state) => state.status);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const readyForCanvasMutations = useCanvasStore((state) => state.readyForCanvasMutations);
    const canonicalGeneration = useCanvasStore((state) => state.canonicalGeneration);
    const syncScope = useCanvasStore((state) => state.syncScope);
    const downloadScope = JSON.stringify([syncScope, projectId]);
    const imageDownloads = useImageDownloads(downloadScope);
    const videoBatchDownloads = useVideoDownloads(downloadScope);
    const createProject = useCanvasStore((state) => state.createProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const projectSync = useCanvasStore((state) => state.projectSync[projectId]);
    const isProjectBlocked = useCanvasStore((state) => Boolean(state.blockedProjectSync[projectId]));
    const [publicMigrationRunning, setPublicMigrationRunning] = useState(false);
    const publicMigrationRunningRef = useRef(false);
    const publicMigrationAttemptsRef = useRef(new Set<string>());
    const publicMigrationScannedRef = useRef<string | null>(null);
    const publicMigrationEpochRef = useRef(0);
    const [publicMigrationRetry, setPublicMigrationRetry] = useState(0);
    const isProjectReadonly = isProjectBlocked || publicMigrationRunning;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [maskResources, setMaskResources] = useState<CanvasMaskResources>({});
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [viewport, setVisibleViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const viewportBeforeLocate = useRef<ViewportTransform | null>(null);
    const setViewport = useCallback((next: SetStateAction<ViewportTransform>) => {
        viewportBeforeLocate.current = null;
        setVisibleViewport(next);
    }, []);
    const [canvasMaterialsOpen, setCanvasMaterialsOpen] = useState(false);
    const [canvasInviteOpen, setCanvasInviteOpen] = useState(false);
    const canvasMaterialDrag = useRef<MediaAsset | null>(null);
    const onCanvasMaterialDrag = useCallback((asset: MediaAsset | null) => { canvasMaterialDrag.current = asset; }, []);
    const ownerSession = useQuery(portalSessionQuery);
    const ownerUid = ownerSession.data?.user.uid || "";
    const canvasScope = useMemo(() => ({ ownerUid, projectId }), [ownerUid, projectId]);
    const canvasSharing = useQuery({
        queryKey: canvasRevisionKey(canvasScope), queryFn: ({ signal }) => fetchCanvasRevision(canvasScope, signal),
        enabled: Boolean(ownerUid && projectId), retry: false,
        // Only a shared canvas has other people changing sidebar materials, and only
        // an open sidebar shows them.
        refetchInterval: (query) => query.state.data?.shared && canvasMaterialsOpen ? 5_000 : false,
    });
    useCanvasMaterialCacheSync(canvasScope, projectSync?.serverRevision ?? undefined, canvasSharing.data?.materials, canvasSharing.data?.materialFavorites);
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    useCanvasPerfDebugRegistration();
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(false);
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>("lines");
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [loadedCanonicalGeneration, setLoadedCanonicalGeneration] = useState<number | null>(null);
    const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
    const [loadedSyncScope, setLoadedSyncScope] = useState<string | null>(null);
    const [documentBaseline, setDocumentBaseline] = useState<CanvasEditorDocument | null>(null);
    const documentReady = projectLoaded && loadedProjectId === projectId && loadedSyncScope === syncScope && loadedCanonicalGeneration === canonicalGeneration;
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
    const [editRequestNonce, setEditRequestNonce] = useState(0);
    const [maskNodeId, setMaskNodeId] = useState<string | null>(null);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [videoTrimNodeId, setVideoTrimNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());

    const nodesRef = useRef(nodes);
    const maskResourcesRef = useRef(maskResources);
    const connectionsRef = useRef(connections);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const viewportRef = useRef(viewport);
    const deferredMiniMapNodes = useDeferredValue(nodes);
    const canvasImageHydrationDependencies = useMemo(
        () => ({
            resolveMediaUrl,
            readCachedImage: (storageKey: string) => resolveImageUrl(storageKey, ""),
            resolveRemoteImage,
            fetchPublicImageAccess,
            loadMediaImage,
            uploadImage,
        }),
        [],
    );
    const [localVideoUploads, setLocalVideoUploads] = useState<Map<string, LocalVideoUploadView>>(() => new Map());
    const videoCanEditRef = useRef(false);
    useLayoutEffect(() => {
        videoCanEditRef.current = documentReady && !isProjectReadonly;
    }, [documentReady, isProjectReadonly]);
    const localVideoUploadController = useMemo(
        () => createCanvasLocalVideoUploadController({
            upload: uploadVideoMedia,
            canEdit: () => videoCanEditRef.current,
            getNode: (id) => nodesRef.current.find((node) => node.id === id),
            onChange: setLocalVideoUploads,
            onCompleted: (id, file, remote, source, preparedMetadata) => {
                const metadata = videoMetadata({ url: remote.url, storageKey: "", mediaId: remote.mediaId, duration: remote.duration, bytes: remote.bytes, mimeType: remote.contentType, width: remote.width, height: remote.height });
                setNodes((current) => current.map((node) => {
                    if (node.id !== id || videoUploadSourceIdentity(node) !== videoUploadSourceIdentity(source)) return node;
                    return replaceNodeWithUploadedVideo(node, file.name, metadata, preparedMetadata ? undefined : videoNodeSize(remote));
                }));
            },
        }),
        [canonicalGeneration, projectId, syncScope],
    );
    useLayoutEffect(() => () => localVideoUploadController.dispose(), [localVideoUploadController]);
    useEffect(() => {
        localVideoUploadController.reconcile(nodes);
    }, [nodes, isProjectReadonly, localVideoUploadController]);
    const retryVideoUpload = useCallback((id: string) => {
        void localVideoUploadController.retry(id);
    }, [localVideoUploadController]);
    const cancelVideoUpload = useCallback((id: string) => localVideoUploadController.cancel(id), [localVideoUploadController]);
    const canonicalRestore = useMemo(() => createCanvasCanonicalRestore(), []);
    const readCanonicalIdentity = useCallback(() => {
        const state = useCanvasStore.getState();
        return state.syncScope === syncScope && state.projects.some((project) => project.id === projectId) ? { projectId, generation: state.canonicalGeneration } : null;
    }, [projectId, syncScope]);

    const refreshPrivateAssetsAfterCanvasSave = useCallback(() => {
        if (privateAssetRefreshTimerRef.current) clearTimeout(privateAssetRefreshTimerRef.current);
        const waitForConfirmedSave = () => {
            const sync = useCanvasStore.getState().projectSync[projectId];
            if (!sync || sync.conflict || sync.offline) return;
            if (sync.dirty || sync.pending || sync.saving) {
                privateAssetRefreshTimerRef.current = setTimeout(waitForConfirmedSave, 100);
                return;
            }
            privateAssetRefreshTimerRef.current = null;
            void useAssetStore
                .getState()
                .refreshFromServer()
                .catch(error => console.warn("刷新画布素材失败", { projectId, error: error instanceof Error ? error.message : String(error) }));
        };
        privateAssetRefreshTimerRef.current = setTimeout(waitForConfirmedSave, 350);
    }, [projectId]);

    useEffect(
        () => () => {
            if (privateAssetRefreshTimerRef.current) clearTimeout(privateAssetRefreshTimerRef.current);
        },
        [],
    );

    const resolveStoredImageReference = useCallback(async (storageKey: string) => {
        const cached = await resolveImageUrl(storageKey, "");
        if (cached) return cached;
        const mediaId = mediaIdFromImageStorageKey(storageKey);
        if (!mediaId) return "";
        return (await loadMediaImage(mediaId, async () => resolveRemoteImage(mediaId))).url;
    }, []);

    const localImageUploadController = useMemo(
        () =>
            createCanvasLocalImageUploadController({
                upload: uploadUserImage,
                promote: (image, mediaId) => promoteImageStorageKey(image, mediaId, { retainSource: true }),
                onProgress: (nodeId, progress, source) => {
                    setNodes((current) =>
                        current.map((node) =>
                            source.scope === getVideoSessionScope() && isLocalImageUploadNode(node) && node.id === nodeId && node.metadata?.storageKey === source.image.storageKey && node.metadata?.localUploadState === "uploading" ? { ...node, metadata: { ...node.metadata, localUploadProgress: Math.max(0, Math.min(100, Math.round(progress))) } } : node,
                        ),
                    );
                },
                onStage: (nodeId, stage, source) => {
                    setNodes((current) => current.map((node) => source.scope === getVideoSessionScope() && isLocalImageUploadNode(node) && node.id === nodeId && node.metadata?.storageKey === source.image.storageKey ? { ...node, metadata: { ...node.metadata, localUploadState: stage, localUploadProgress: stage === "verifying" ? 100 : 0 } } : node));
                },
                onCompleted: (nodeId, image, remote, source) => {
                    setNodes((current) =>
                        current.map((node) =>
                            source.scope === getVideoSessionScope() && isLocalImageUploadNode(node) && node.id === nodeId && node.metadata?.storageKey === source.image.storageKey
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          ...imageMetadata({ ...image, mediaExpiresAt: remote.mediaExpiresAt }),
                                          localUploadState: undefined,
                                          localUploadProgress: undefined,
                                          localUploadError: undefined,
                                          localUploadIntent: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                    if (source.scope !== getVideoSessionScope()) return;
                    void useAssetStore
                        .getState()
                        .refreshFromServer()
                        .catch(() => undefined);
                },
                onFailed: (nodeId, error, source) => {
                    setNodes((current) =>
                        current.map((node) =>
                            source.scope === getVideoSessionScope() && isLocalImageUploadNode(node) && node.id === nodeId && node.metadata?.storageKey === source.image.storageKey
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          status: NODE_STATUS_SUCCESS,
                                          errorDetails: undefined,
                                          localUploadState: "failed",
                                          localUploadProgress: undefined,
                                          localUploadError: error,
                                      },
                                  }
                                : node,
                        ),
                    );
                },
            }),
        [canonicalGeneration, getVideoSessionScope, projectId, syncScope],
    );

    useEffect(() => () => localImageUploadController.dispose(), [localImageUploadController]);

    const startLocalImageUpload = useCallback(
        (nodeId: string, file: File, image: UploadedImage, intent: LocalImageUploadIntent, scope = getVideoSessionScope()) => {
            if (scope !== getVideoSessionScope()) return;
            void localImageUploadController.start({ nodeId, file, image, intent, scope });
        },
        [getVideoSessionScope, localImageUploadController],
    );

    const markLocalImageUploadFailed = useCallback((nodeId: string, error: string, storageKey: string, scope: string) => {
        setNodes((current) =>
            current.map((node) =>
                scope === getVideoSessionScope() && isLocalImageUploadNode(node) && node.id === nodeId && node.metadata?.storageKey === storageKey
                    ? {
                          ...node,
                          metadata: {
                              ...node.metadata,
                              status: NODE_STATUS_SUCCESS,
                              errorDetails: undefined,
                              localUploadState: "failed",
                              localUploadProgress: undefined,
                              localUploadError: error,
                          },
                      }
                    : node,
            ),
        );
    }, [getVideoSessionScope]);

    const resumeLocalImageUpload = useCallback(
        async (node: CanvasNodeData, scope = getVideoSessionScope()) => {
            if (!isLocalImageUploadNode(node) || !node.metadata?.storageKey) return;
            const storageKey = node.metadata.storageKey;
            const current = () => scope === getVideoSessionScope() && nodesRef.current.some((item) => item.id === node.id && isLocalImageUploadNode(item) && item.metadata?.storageKey === storageKey);
            if (!current()) return;
            const blob = await getImageBlob(storageKey);
            if (!current()) return;
            if (!blob) {
                markLocalImageUploadFailed(node.id, "本地图片缓存已丢失，无法继续上传", storageKey, scope);
                return;
            }
            const content = await resolveImageUrl(node.metadata.storageKey, node.metadata.content || "");
            if (!current()) return;
            if (!content) {
                markLocalImageUploadFailed(node.id, "本地图片预览无法恢复，请重新选择图片", storageKey, scope);
                return;
            }
            const image: UploadedImage = {
                url: content,
                storageKey: node.metadata.storageKey,
                width: node.metadata.naturalWidth || node.width,
                height: node.metadata.naturalHeight || node.height,
                bytes: node.metadata.bytes || blob.size,
                mimeType: node.metadata.mimeType || blob.type || "image/png",
            };
            const file = new File([blob], node.title || "canvas-image", { type: image.mimeType });
            startLocalImageUpload(node.id, file, image, node.metadata.localUploadIntent || "library", scope);
        },
        [getVideoSessionScope, markLocalImageUploadFailed, startLocalImageUpload],
    );

    const historySnapshot = useMemo<CanvasHistoryEntry>(() => ({ nodes, maskResources, connections, backgroundMode, showImageInfo }), [backgroundMode, connections, maskResources, nodes, showImageInfo]);

    const applyHistorySnapshot = useCallback((entry: CanvasHistoryEntry) => {
        const restoredNodes = restoreCanvasVideoMuteMarkers(entry.nodes, nodesRef.current);
        setNodes(restoredNodes);
        setMaskResources(entry.maskResources);
        setConnections(entry.connections);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        return restoredNodes === entry.nodes ? entry : { ...entry, nodes: restoredNodes };
    }, []);

    const { canUndo, canRedo, undo, redo, pause, resume, replaceBaseline, rebase, getRetainedHistory } = useCanvasHistory({
        snapshot: historySnapshot,
        applySnapshot: applyHistorySnapshot,
        isReady: documentReady,
        isSameSnapshot: (left, right) => sameCanvasHistoryNodes(left.nodes, right.nodes) && left.maskResources === right.maskResources && left.connections === right.connections && left.backgroundMode === right.backgroundMode && left.showImageInfo === right.showImageInfo,
    });

    const documentViewport = viewportBeforeLocate.current || viewport;
    const editorDocument = useMemo<CanvasEditorDocument>(() => ({ nodes, connections, maskResources, backgroundMode, showImageInfo, viewport: documentViewport }), [nodes, connections, maskResources, backgroundMode, showImageInfo, documentViewport]);
    const getLiveViewport = useCallback(() => canvasRef.current?.getViewport(), []);
    const getDocumentViewport = useCallback(() => viewportBeforeLocate.current || getLiveViewport(), [getLiveViewport]);
    const { pendingDocument, flushDocument, readPendingDocument, acceptDocumentBaseline } = useCanvasDocumentSync({
        projectId, syncScope, canonicalGeneration, isReady: documentReady && !isProjectReadonly,
        document: editorDocument, baseline: documentBaseline, getViewport: getDocumentViewport,
    });
    const reportVideoMuteError = useCallback((error: string) => { void message.error(error); }, [message]);
    const videoMute = useCanvasVideoMute({
        nodes, setNodes, projectId, sessionScope: getVideoSessionScope(), isReady: documentReady && !isProjectReadonly,
        getScope: getVideoSessionScope, flushDocument, onError: reportVideoMuteError,
    });
    const { state: projectOpen, retry: retryProjectOpen } = useCanvasProjectOpen(projectId, syncScope, hydrated && readyForCanvasMutations, readPendingDocument);
    const projectOccupied = projectOpen.status === "occupied";
    const canRestoreDocument = projectOpen.status === "editable" || (projectOccupied && projectOpen.preview);

    const restoreProject = useCallback(
        (project: NonNullable<typeof currentProject>) =>
            canonicalRestore.run(
                { projectId, generation: canonicalGeneration },
                async () => {
                    const initialNodes = resetInterruptedGeneration(project.nodes);
                    const rect = containerRef.current?.getBoundingClientRect();
                    const initialViewportSize = { width: rect?.width || 1200, height: rect?.height || 720 };
                    const hydrationPlan = createCanvasImageHydrationPlan(initialNodes, project.viewport, initialViewportSize, { deferRemoteMedia: true });
                    const restoredNodes = await hydrateCanvasImages(initialNodes, canvasImageHydrationDependencies, { shouldHydrate: hydrationPlan.shouldHydrate, deferRemoteMedia: true });
                    const pendingImageIds = hydrationPlan.pendingImageIds;
                    return { project, nodes: restoredNodes, pendingImageIds };
                },
                ({ project: restoredProject, nodes: restoredNodes, pendingImageIds }) => {
                    pendingCanvasImageHydrationIdsRef.current = pendingImageIds;
                    setDocumentBaseline({ nodes: restoredNodes, maskResources: restoredProject.maskResources, connections: restoredProject.connections, backgroundMode: restoredProject.backgroundMode, showImageInfo: restoredProject.showImageInfo || false, viewport: restoredProject.viewport });
                    setNodes(restoredNodes);
                    setMaskResources(restoredProject.maskResources);
                    setConnections(restoredProject.connections);
                    setBackgroundMode(restoredProject.backgroundMode);
                    setShowImageInfo(restoredProject.showImageInfo || false);
                    setViewport(restoredProject.viewport);
                    replaceBaseline({ nodes: restoredNodes, maskResources: restoredProject.maskResources, connections: restoredProject.connections, backgroundMode: restoredProject.backgroundMode, showImageInfo: restoredProject.showImageInfo || false });
                    setLoadedCanonicalGeneration(canonicalGeneration);
                    setLoadedProjectId(projectId);
                    setLoadedSyncScope(syncScope);
                    setProjectLoaded(true);
                },
                readCanonicalIdentity,
            ),
        [canonicalGeneration, canonicalRestore, canvasImageHydrationDependencies, projectId, readCanonicalIdentity, replaceBaseline, syncScope],
    );

    useEffect(() => {
        publicMigrationRunningRef.current = false;
        setPublicMigrationRunning(false);
        return () => {
            publicMigrationEpochRef.current += 1;
            publicMigrationRunningRef.current = false;
            message.destroy(`public-migration:${projectId}`);
        };
    }, [canonicalGeneration, message, projectId, syncScope]);

    useEffect(() => {
        if (!documentReady || isProjectBlocked || pendingDocument || readPendingDocument() || publicMigrationRunningRef.current) return;
        const state = useCanvasStore.getState();
        const sync = state.projectSync[projectId];
        if (!state.syncEnabled || !sync?.serverRevision || sync.dirty || sync.pending || sync.saving || sync.conflict || sync.offline) return;
        const initialMediaScan = publicMigrationScannedRef.current !== JSON.stringify([syncScope, projectId, canonicalGeneration]);
        if (!hasPublicImageMigrationCandidates(nodes, documentBaseline?.nodes || [], initialMediaScan)) return;
        const key = JSON.stringify([syncScope, projectId, canonicalGeneration, sync.serverRevision, publicMigrationRetry]);
        if (publicMigrationAttemptsRef.current.has(key)) return;
        publicMigrationAttemptsRef.current.add(key);
        const migrationEpoch = ++publicMigrationEpochRef.current;
        publicMigrationRunningRef.current = true;
        setPublicMigrationRunning(true);
        const captured = { scope: syncScope, projectId, generation: canonicalGeneration, revision: sync.serverRevision, nodes };
        const scope = getVideoSessionScope();
        const feedbackKey = `public-migration:${projectId}`;
        message.loading({ key: feedbackKey, content: "正在转换公共图片引用…", duration: 0 });
        const warnRetry = (detail: string) => message.warning({ key: feedbackKey, duration: 0, content: <span className="inline-flex items-center gap-2"><span>{detail}</span><Button type="link" size="small" onClick={() => { message.destroy(feedbackKey); setPublicMigrationRetry((value) => value + 1); }}>重试</Button></span> });
        void importCanvasPublicImages(projectId, sync.serverRevision).then(async (result) => {
            if (scope !== getVideoSessionScope() || migrationEpoch !== publicMigrationEpochRef.current) return;
            const cachedMedia = new Set<string>();
            for (const replacement of result.replacements) {
                if (cachedMedia.has(replacement.mediaId)) continue;
                cachedMedia.add(replacement.mediaId);
                const sourceNode = captured.nodes.find((node) => node.id === replacement.nodeId);
                const storageKey = imageStorageKeyForMedia(replacement.sourceMediaId);
                try {
                    if (await getImageBlob(storageKey)) await promoteImageStorageKey({ url: "", storageKey, width: sourceNode?.metadata?.naturalWidth || sourceNode?.width || 1, height: sourceNode?.metadata?.naturalHeight || sourceNode?.height || 1, bytes: sourceNode?.metadata?.bytes || 0, mimeType: sourceNode?.metadata?.mimeType || "image/png" }, replacement.mediaId, { retainSource: true });
                } catch {
                    message.warning("本地缓存复用失败，将读取个人图片副本");
                }
            }
            const latest = useCanvasStore.getState();
            const latestSync = latest.projectSync[projectId];
            const valid = scope === getVideoSessionScope() && migrationEpoch === publicMigrationEpochRef.current && canApplyPublicImageMigration(captured, {
                scope: latest.syncScope, projectId: videoProjectRef.current, generation: latest.canonicalGeneration,
                revision: latestSync?.serverRevision || 0, nodes: nodesRef.current, blocked: Boolean(latest.blockedProjectSync[projectId]),
                dirty: Boolean(latestSync?.dirty || latestSync?.pending || latestSync?.saving), pending: Boolean(readPendingDocument()),
            });
            if (!valid) {
                if (scope === getVideoSessionScope() && migrationEpoch === publicMigrationEpochRef.current) warnRetry("本地画板状态已变化，转换结果未覆盖本地编辑；请保存或刷新后重试");
                return;
            }
            if (!result.pendingNodeIds.length) publicMigrationScannedRef.current = JSON.stringify([syncScope, projectId, canonicalGeneration]);
            // Adoption is a normalization, not a user edit or another PUT. Rebase
            // retained history too, so undo cannot resurrect the public dependency.
            const normalized = normalizePublicImageReferences(nodesRef.current, result.replacements, result.missingNodeIds);
            if (result.replacements.length || result.missingNodeIds.length) {
                const baseline = { ...editorDocument, nodes: normalized };
                useCanvasStore.getState().replaceProjectsFromServer([result.project], false);
                acceptDocumentBaseline(baseline);
                rebase((entry) => ({ ...entry, nodes: normalizePublicImageReferences(entry.nodes, result.replacements, result.missingNodeIds) }), { ...historySnapshot, nodes: normalized });
                setDocumentBaseline(baseline);
                setNodes(normalized);
            }
            if (result.pendingNodeIds.length) warnRetry(`${result.pendingNodeIds.length} 张公共图片尚未完成转换，原引用继续保留`);
            else message.destroy(feedbackKey);
        }).catch((error) => {
            if (scope === getVideoSessionScope() && migrationEpoch === publicMigrationEpochRef.current) warnRetry(error instanceof Error ? error.message : "公共图片转换失败");
        }).finally(() => {
            if (migrationEpoch !== publicMigrationEpochRef.current) return;
            publicMigrationRunningRef.current = false;
            setPublicMigrationRunning(false);
            if (scope !== getVideoSessionScope()) message.destroy(feedbackKey);
        });
    }, [acceptDocumentBaseline, canonicalGeneration, documentBaseline, documentReady, editorDocument, getVideoSessionScope, historySnapshot, isProjectBlocked, message, nodes, pendingDocument, projectId, publicMigrationRetry, rebase, readPendingDocument, syncScope, projectSync]);

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            const { history, lastHistory } = getRetainedHistory();
            cleanupAssetImages({ extra, history, lastHistory });
        },
        [cleanupAssetImages, getRetainedHistory],
    );

    useEffect(() => {
        setProjectLoaded(false);
        if (!canRestoreDocument) return;
        const project = useCanvasStore.getState().openProject(projectId);
        if (!project) return;
        void restoreProject(project);
        return () => canonicalRestore.invalidate();
    }, [canRestoreDocument, canonicalRestore, projectId, projectOpen.status, restoreProject]);

    useEffect(() => {
        if (!documentReady || isProjectReadonly) return;
        for (const node of nodes) {
            if (!isLocalImageUploadNode(node) || node.metadata?.localUploadState === "failed" || !node.metadata?.storageKey) continue;
            if (localImageUploadController.isActive(node.id)) continue;
            const scope = getVideoSessionScope();
            const storageKey = node.metadata.storageKey;
            const resumeKey = `${scope}:${node.id}:${storageKey}`;
            if (resumedLocalUploadKeysRef.current.has(resumeKey)) continue;
            resumedLocalUploadKeysRef.current.add(resumeKey);
            void resumeLocalImageUpload(node, scope)
                .catch((error) => markLocalImageUploadFailed(node.id, error instanceof Error ? error.message : "本地图片续传失败", storageKey, scope))
                .finally(() => resumedLocalUploadKeysRef.current.delete(resumeKey));
        }
    }, [documentReady, getVideoSessionScope, isProjectReadonly, localImageUploadController, markLocalImageUploadFailed, nodes, projectId, resumeLocalImageUpload]);

    useEffect(() => {
        if (!projectLoaded || !aiStatus) return;
        setNodes((current) => snapshotConfigNodeProviderSelection(current, effectiveConfig, aiStatus));
    }, [aiStatus, effectiveConfig, projectLoaded, nodes]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        maskResourcesRef.current = maskResources;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
    }, [nodes, connections, maskResources, selectedNodeIds, viewport]);

    const navigateAway = useCallback((href: string) => {
        flushDocument(getDocumentViewport());
        router.push(href);
    }, [flushDocument, getDocumentViewport, router]);
    useEffect(() => editorNavigation?.register(navigateAway), [editorNavigation, navigateAway]);
    const returnHome = () => navigateAway(home.href);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
            if (!didInitialCenterRef.current) {
                didInitialCenterRef.current = true;
                setViewport({ x: rect.width / 2, y: rect.height / 2, k: 1 });
            }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, []);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const createInteractionNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video, position: Position) => {
            const metadata =
                type === CanvasNodeType.Config
                    ? {
                          size: effectiveConfig.size,
                          resolution: effectiveConfig.resolution,
                          outputFormat: effectiveConfig.outputFormat,
                          background: effectiveConfig.background,
                          imageProviderId: effectiveConfig.imageProviderId,
                          videoProviderId: effectiveConfig.videoProviderId,
                          imageProviderType: effectiveConfig.imageProviderType,
                          imageRequestSchemaVersion: effectiveConfig.imageRequestSchemaVersion,
                          providerOptions: effectiveConfig.providerOptions,
                          count: Number(effectiveConfig.count) || 1,
                      }
                    : undefined;
            return createCanvasNode(type, position, metadata);
        },
        [
            effectiveConfig.background,
            effectiveConfig.count,
            effectiveConfig.imageProviderId,
            effectiveConfig.imageProviderType,
            effectiveConfig.imageRequestSchemaVersion,
            effectiveConfig.outputFormat,
            effectiveConfig.providerOptions,
            effectiveConfig.resolution,
            effectiveConfig.size,
            effectiveConfig.videoProviderId,
        ],
    );

    const {
        connectingParams,
        connectionTargetNodeId,
        pendingConnectionCreate,
        mouseWorld,
        selectionBox,
        cutConnectionState,
        isNodeDragging,
        handleCanvasMouseDown,
        handleNodeMouseDown,
        handleConnectStart,
        createConnectedNode,
        cancelPendingConnectionCreate,
        resetInteractionState,
    } = useCanvasInteractions({
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        setHoveredNodeId,
        setToolbarNodeId,
        setDialogNodeId,
        pause,
        resume,
        screenToCanvas,
        createNode: createInteractionNode,
        createConnectionId: nanoid,
        validateConnections: (nextNodes, nextConnections) => {
            const added = nextConnections.filter((c) => !connectionsRef.current.some((old) => old.id === c.id));
            for (const targetId of new Set(added.map((c) => c.toNodeId))) {
                const target = nextNodes.find((n) => n.id === targetId);
                if (target?.type !== CanvasNodeType.Config) continue;
                const config = buildGenerationConfig(effectiveConfig, target, defaultConfig);
                const video = target.metadata?.generationMode === "video";
                const model = resolveSelectedModel(video ? aiStatus?.videoModels : aiStatus?.imageModels, video ? config.videoProviderId : config.imageProviderId, video ? aiStatus?.defaultVideoModelId : aiStatus?.defaultImageModelId);
                const count = nextConnections.filter((c) => c.toNodeId === targetId && nextNodes.find((n) => n.id === c.fromNodeId)?.type === CanvasNodeType.Image).length;
                const limit = video ? model?.videoRequestSchema?.maxReferenceImages : model?.imageRequestSchema?.maxReferenceImages;
                if (typeof limit === "number" && count > limit) throw new Error(`当前模型最多支持 ${limit} 张参考图，所选图片未连接`);
                for (const edge of added.filter((c) => c.toNodeId === targetId)) {
                    const seen = new Set<string>();
                    const stack = [targetId];
                    while (stack.length) {
                        const id = stack.pop()!;
                        if (id === edge.fromNodeId) throw new Error("连接不能形成循环");
                        if (seen.has(id)) continue;
                        seen.add(id);
                        nextConnections.filter((c) => c.fromNodeId === id).forEach((c) => stack.push(c.toNodeId));
                    }
                }
            }
        },
        onWarning: message.warning,
    });

    const nodeDragWasActiveRef = useRef(false);
    useLayoutEffect(() => {
        const wasDragging = nodeDragWasActiveRef.current;
        nodeDragWasActiveRef.current = isNodeDragging;
        // The document hook above has captured the final React commit before
        // releasing this local window. Cloud writes still use the Store debounce.
        if (wasDragging && !isNodeDragging) flushDocument();
    }, [isNodeDragging, flushDocument]);

    const {
        runningNodeId,
        getImageResultState,
        getTaskConnectionError,
        generateNode: handleGenerateNode,
        generateFinalVideo,
        retryNode: handleRetryNode,
        generateImageFromTextNode,
        generateAngleNode,
        resumePendingImageTasks,
        clearRunningNode,
    } = useCanvasGeneration({
        getSessionScope: getVideoSessionScope,
        onGeneratedMedia: refreshPrivateAssetsAfterCanvasSave,
        nodesRef,
        connectionsRef,
        effectiveConfig,
        defaultConfig,
        isAiConfigReady,
        getVideoModelStatus: () => useConfigStore.getState().status,
        getImageModelSchema: (providerId) => resolveSelectedModel(aiStatus?.imageModels, providerId, aiStatus?.defaultImageModelId)?.imageRequestSchema,
        getImageModelName: (providerId) => useConfigStore.getState().status?.imageModels?.find((model) => model.id === providerId)?.name,
        openConfigDialog,
        message,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        setAngleNodeId,
        createId: nanoid,
        createConfigNode: (position, metadata) => createCanvasNode(CanvasNodeType.Config, position, metadata),
        requestGeneration,
        requestEdit,
        getImageTask: getImageGenerationTask,
        getImageTaskByClientRequest: getImageGenerationTaskByClientRequest,
        resumeImageTask: resumeImageGenerationTask,
        requestVideoGeneration,
        uploadImage,
        uploadMediaFile,
        hydrateGenerationContext: async (nodeId, prompt) => {
            const scope = getVideoSessionScope();
            const inputs = buildNodeGenerationInputs(nodeId, nodesRef.current, connectionsRef.current, maskResourcesRef.current);
            const inputIDs = new Set([nodeId, ...inputs.map((input) => input.nodeId)]);
            if ([...inputIDs].some((id) => localVideoUploadController.isPending(id))) throw new Error("参考视频尚未上传或校验完成，请等待完成或重试上传");
            const checkVideoSound = () => {
                if (nodesRef.current.some((node) => inputIDs.has(node.id) && (node.metadata?.videoMuteRequestId || videoMute.isSwitching(node.id)))) throw new Error("请等待参考视频声音处理完成后再生成");
            };
            checkVideoSound();
            const context = await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, prompt, maskResourcesRef.current), (mediaId) => loadMediaImage(mediaId, () => resolveRemoteImage(mediaId)));
            if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
            const source = nodesRef.current.find((node) => node.id === nodeId);
            const isVideo = source?.type === CanvasNodeType.Video || source?.metadata?.generationMode === "video";
            if (!isVideo) return context;
            for (const reference of context.referenceImages) {
                if (reference.mediaId) continue;
                if (nodesRef.current.find((node) => node.id === reference.id)?.metadata?.localUploadState) throw new Error("参考图片尚未上传成功，请等待完成或重试上传");
                const blob = await (await fetch(await imageToDataUrl(reference))).blob();
                if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
                const uploaded = await uploadUserImage(new File([blob], reference.name || "reference.png", { type: blob.type }), "canvas");
                if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
                reference.mediaId = uploaded.mediaId;
                setNodes((previous) => previous.map((node) => (node.id === reference.id ? { ...node, metadata: { ...node.metadata, mediaId: uploaded.mediaId } } : node)));
            }
            for (const reference of context.referenceVideos || []) {
                if (reference.mediaId) {
                    if (nodesRef.current.find((node) => node.id === reference.nodeId)?.metadata?.mediaId !== reference.mediaId) throw new Error("参考视频已更换，请重新发起生成");
                    continue;
                }
                const url = await resolveMediaUrl(reference.storageKey, reference.url || "");
                if (!url) throw new Error("参考视频本地文件已丢失，请重新上传");
                if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
                const blob = await (await fetch(url)).blob();
                if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
                const uploaded = await uploadMediaFile(blob, "video");
                if (scope !== getVideoSessionScope()) throw new Error("画布用户已切换");
                reference.mediaId = uploaded.mediaId;
                reference.duration = uploaded.duration;
                setNodes((previous) => previous.map((node) => (node.id === reference.nodeId ? { ...node, metadata: { ...node.metadata, ...videoMetadata(uploaded) } } : node)));
            }
            checkVideoSound();
            return context;
        },
        resolveImageUrl,
        resolveStoredImageReference,
        resolveMask: (maskId) => maskResourcesRef.current[maskId],
        maskResources,
    });

    useEffect(() => {
        if (!projectLoaded) return;
        resumePendingImageTasks();
    }, [projectLoaded, resumePendingImageTasks]);

    useCanvasPerfRender("InfiniteCanvasPage", () => ({
        nodes: nodes.length,
        connections: connections.length,
        selectedNodes: selectedNodeIds.size,
        hasSelectionBox: Boolean(selectionBox),
        isCutting: Boolean(cutConnectionState),
    }));

    const keepNodeToolbar = useCallback(
        (nodeId: string) => {
            if (isNodeDragging || nodeImageSettingsOpen) return;
            if (toolbarHideTimerRef.current) {
                clearTimeout(toolbarHideTimerRef.current);
                toolbarHideTimerRef.current = null;
            }
            setToolbarNodeId(nodeId);
        },
        [isNodeDragging, nodeImageSettingsOpen],
    );

    const hideNodeToolbar = useCallback(() => {
        if (toolbarHideTimerRef.current) clearTimeout(toolbarHideTimerRef.current);
        toolbarHideTimerRef.current = setTimeout(() => {
            setToolbarNodeId(null);
            toolbarHideTimerRef.current = null;
        }, 120);
    }, []);

    // The canvas can move between displays without ResizeObserver delivering before the next pan commit.
    // Read the element's current size when culling runs so the fallback cannot truncate a larger viewport.
    const canvasViewportSize = getCanvasViewportSize(containerRef.current, size);
    const externalVideoNodeIds = useExternalVideoNodes();
    const { hiddenNodeIds, hiddenConnectionNodeIds } = useMemo(() => hiddenBatchNodeIds(nodes, collapsingBatchIds), [nodes, collapsingBatchIds]);
    const visibleNodes = useMemo(
        () => nodes.filter((node) => externalVideoNodeIds.has(node.id) || (!hiddenNodeIds.has(node.id) && isCanvasNodeNearViewport(node, viewport, canvasViewportSize))),
        [canvasViewportSize, hiddenNodeIds, nodes, viewport.k, viewport.x, viewport.y, externalVideoNodeIds],
    );
    const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
    const onScreenNodes = useMemo(
        () => nodes.filter((node) => !hiddenNodeIds.has(node.id) && isCanvasNodeNearViewport(node, viewport, canvasViewportSize, 0)),
        [canvasViewportSize, hiddenNodeIds, nodes, viewport.k, viewport.x, viewport.y],
    );
    const onScreenNodeIds = useMemo(() => new Set(onScreenNodes.map(node => node.id)), [onScreenNodes]);
    const mediaPrefetchNodes = useMemo(
        () => nodes.filter((node) => !hiddenNodeIds.has(node.id) && isCanvasNodeNearViewport(node, viewport, canvasViewportSize, CANVAS_MEDIA_PREFETCH_PADDING)),
        [canvasViewportSize, hiddenNodeIds, nodes, viewport.k, viewport.x, viewport.y],
    );

    useEffect(() => {
        if (!projectLoaded || loadedCanonicalGeneration !== canonicalGeneration) return;
        const candidates = visibleNodes.filter((node) => pendingCanvasImageHydrationIdsRef.current.has(node.id));
        if (!candidates.length) return;
        const identity = { projectId, generation: canonicalGeneration };
        const token = canonicalRestore.capture(identity);
        if (!canonicalRestore.applyIfCurrent(token, readCanonicalIdentity, () => candidates.forEach((node) => pendingCanvasImageHydrationIdsRef.current.delete(node.id)))) return;

        void canonicalRestore
            .runCurrent(
                identity,
                () => hydrateCanvasImages(candidates, canvasImageHydrationDependencies, { deferRemoteMedia: true }),
                (restoredNodes, hydrationToken) => {
                    const restoredById = new Map(restoredNodes.map((node) => [node.id, node]));
                    setNodes((current) => {
                        if (!canonicalRestore.isCurrent(hydrationToken, readCanonicalIdentity)) return current;
                        pause();
                        window.requestAnimationFrame(resume);
                        return current.map((node) => restoredById.get(node.id) || node);
                    });
                },
                readCanonicalIdentity,
            )
            .catch(() => canonicalRestore.applyIfCurrent(token, readCanonicalIdentity, () => candidates.forEach((node) => pendingCanvasImageHydrationIdsRef.current.add(node.id))));
    }, [canonicalGeneration, canonicalRestore, canvasImageHydrationDependencies, loadedCanonicalGeneration, pause, projectId, projectLoaded, readCanonicalIdentity, resume, visibleNodes]);

    useEffect(() => {
        if (!projectLoaded || loadedCanonicalGeneration !== canonicalGeneration) return;
        const token = canonicalRestore.capture({ projectId, generation: canonicalGeneration });
        canonicalRestore.applyIfCurrent(token, readCanonicalIdentity, () => {
            const nextStorageById = new Map(visibleNodes.filter((node) => node.type === CanvasNodeType.Image && !node.metadata?.mediaId && node.metadata?.storageKey).map((node) => [node.id, node.metadata!.storageKey!] as const));
            const visibleStorageKeys = new Set(nextStorageById.values());
            renderedLegacyCanvasImageStorageByIdRef.current.forEach((storageKey, nodeId) => {
                if (nextStorageById.has(nodeId) || visibleStorageKeys.has(storageKey)) return;
                releaseImageObjectURL(storageKey);
                pendingCanvasImageHydrationIdsRef.current.add(nodeId);
            });
            renderedLegacyCanvasImageStorageByIdRef.current = nextStorageById;
        });
    }, [canonicalGeneration, canonicalRestore, loadedCanonicalGeneration, projectId, projectLoaded, readCanonicalIdentity, visibleNodes]);
    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const visibleConnections = useMemo(
        () =>
            connections.filter((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                if (!from || !to) return false;
                const isInteractive = selectedConnectionId === connection.id || cutConnectionState?.connectionIds.has(connection.id);
                if (isInteractive) return true;
                if (hiddenConnectionNodeIds.has(from.id) || hiddenConnectionNodeIds.has(to.id)) return false;
                if (!shouldRenderCanvasConnection(connection, visibleNodeIds)) return false;
                return isCanvasConnectionNearViewport(from, to, viewport, canvasViewportSize);
            }),
        [canvasViewportSize, connections, cutConnectionState, hiddenConnectionNodeIds, nodeById, selectedConnectionId, viewport, visibleNodeIds],
    );
    const loadingNodeCount = useMemo(() => nodes.filter((node) => node.metadata?.status === NODE_STATUS_LOADING).length, [nodes]);
    const toolbarNode = toolbarNodeId ? nodeById.get(toolbarNodeId) || null : null;
    const maskNode = maskNodeId ? nodeById.get(maskNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const videoTrimNode = videoTrimNodeId ? nodeById.get(videoTrimNodeId) : undefined;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    const [configPreviewImageIds, setConfigPreviewImageIds] = useState<Record<string, string[]>>({});
    const handleConfigPreviewImagesChange = useCallback((configId: string, imageIds: string[]) => {
        setConfigPreviewImageIds((current) => {
            if (JSON.stringify(current[configId] || []) === JSON.stringify(imageIds)) return current;
            const next = { ...current };
            if (imageIds.length) next[configId] = imageIds;
            else delete next[configId];
            return next;
        });
    }, []);
    const configPreviewNodes = useMemo(() => {
        const ids = new Set(Object.entries(configPreviewImageIds).flatMap(([configId, imageIds]) => nodeById.has(configId) ? imageIds : []));
        return nodes.filter((node) => ids.has(node.id));
    }, [configPreviewImageIds, nodeById, nodes]);
    const pinnedImageNodeIds = useMemo(() => {
        const ids = new Set(selectedNodeIds);
        [toolbarNodeId, dialogNodeId, maskNodeId, cropNodeId, angleNodeId, previewNodeId].forEach((id) => {
            if (id) ids.add(id);
        });
        return ids;
    }, [angleNodeId, cropNodeId, dialogNodeId, maskNodeId, previewNodeId, selectedNodeIds, toolbarNodeId]);
    const canvasMediaTargets = useMemo(
        () => buildCanvasMediaTargets({ previewNodes: configPreviewNodes, onScreenNodes, prefetchNodes: mediaPrefetchNodes, pinnedNodes: nodes.filter((node) => pinnedImageNodeIds.has(node.id)) }),
        [configPreviewNodes, mediaPrefetchNodes, nodes, onScreenNodes, pinnedImageNodeIds],
    );
    const resolveCanvasMediaAccess = useCallback(async (node: CanvasNodeData) => {
        const mediaId = node.metadata?.mediaId;
        if (!mediaId) throw new Error("图片缺少媒体标识");
        return node.metadata?.publicImageId ? fetchPublicImageAccess(node.metadata.publicImageId) : getRemoteImageAccess(mediaId);
    }, []);
    const {
        resources: canvasImageResources,
        retry: retryCanvasImage,
        errors: canvasImageErrors,
        acknowledgeRendered: acknowledgeCanvasImageRendered,
    } = useCanvasImageResources({
        targets: canvasMediaTargets,
        scale: viewport.k,
        resolveAccess: resolveCanvasMediaAccess,
    });
    const canvasImageSource = useCallback(
        (node: CanvasNodeData) => {
            if (!node.metadata?.mediaId) return node.metadata?.content;
            const resource = canvasImageResources.get(node.id);
            return resource?.mediaId === node.metadata.mediaId ? resource.url : undefined;
        },
        [canvasImageResources],
    );
    const maskImageSource = maskNode ? canvasImageSource(maskNode) : "";
    const cropImageSource = cropNode ? canvasImageSource(cropNode) : "";
    const angleImageSource = angleNode ? canvasImageSource(angleNode) : "";
    const previewImageSource = previewNode ? canvasImageSource(previewNode) : "";
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const contextMenuNodeIds = useMemo(() => {
        if (!contextMenu) return null;
        return selectedNodeIds.has(contextMenu.nodeId) ? selectedNodeIds : new Set([contextMenu.nodeId]);
    }, [contextMenu, selectedNodeIds]);
    const contextMenuImageNodes = useMemo(() => contextMenuNodeIds ? selectedDownloadableImageNodes(nodes, contextMenuNodeIds) : [], [nodes, contextMenuNodeIds]);
    const contextMenuVideoSelection = useMemo(() => contextMenuNodeIds ? canvasVideoDownloadSelection(nodes, contextMenuNodeIds,
        (id) => videoMute.switching.has(id) || localVideoUploadController.isPending(id)) : null,
        [contextMenuNodeIds, localVideoUploadController, nodes, videoMute.switching]);
    const contextNode = contextMenu && !isProjectReadonly ? nodeById.get(contextMenu.nodeId) : undefined;
    const contextFavorite = useCanvasCardFavorite(
        canvasScope,
        contextNode ? nodeMaterialID(contextNode) : undefined,
        canvasSharing.data?.materialFavoritesEnabled,
        canvasSharing.data?.materialFavorites,
        Boolean(projectSync?.serverRevision == null || pendingDocument || projectSync.dirty || projectSync.pending || projectSync.saving || projectSync.conflict || projectSync.unknownRequest),
    );
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const debugSelectedNode = activeNodeId ? nodeById.get(activeNodeId) || null : null;
    const batchChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            if (node.metadata?.isBatchRoot) map.set(node.id, node.metadata.batchChildIds?.length || 0);
        });
        return map;
    }, [nodes]);
    const batchMotionById = useMemo(() => {
        const map = new Map<string, { x: number; y: number; index: number }>();
        nodes.forEach((node) => {
            const rootId = node.metadata?.batchRootId;
            if (!rootId) return;
            const root = nodeById.get(rootId);
            const index = root?.metadata?.batchChildIds?.indexOf(node.id) ?? 0;
            const stackX = root ? root.position.x + 34 + index * 14 : node.position.x;
            const stackY = root ? root.position.y + 14 + index * 8 : node.position.y;
            map.set(node.id, { x: stackX - node.position.x, y: stackY - node.position.y, index: Math.max(index, 0) });
        });
        return map;
    }, [nodeById, nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        nodeIds.add(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            nodeIds.add(connection.fromNodeId);
            nodeIds.add(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections]);
    const canvasRenderDetail = getCanvasRenderDetail(viewport.k);
    const configCompact = viewport.k < CONFIG_COMPACT_MAX_SCALE;
    const overviewInteractiveConnectionIds = useMemo(() => {
        const ids = new Set(relatedHighlight.connectionIds);
        if (selectedConnectionId) ids.add(selectedConnectionId);
        cutConnectionState?.connectionIds.forEach((id) => ids.add(id));
        return ids;
    }, [cutConnectionState, relatedHighlight.connectionIds, selectedConnectionId]);
    const overviewConnectionPaths = useMemo(() => {
        if (canvasRenderDetail !== "overview") return new Map<string, string>();
        return new Map(
            connections.flatMap((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                return from && to ? [[connection.id, getConnectionCurve(from, to).pathD] as const] : [];
            }),
        );
    }, [canvasRenderDetail, connections, nodeById]);
    const overviewConnectionPath = useMemo(() => {
        if (canvasRenderDetail !== "overview") return "";
        return buildConnectionPathData(
            visibleConnections.filter((connection) => !overviewInteractiveConnectionIds.has(connection.id)),
            nodeById,
            overviewConnectionPaths,
        );
    }, [canvasRenderDetail, nodeById, overviewConnectionPaths, overviewInteractiveConnectionIds, visibleConnections]);
    const renderedConnections = useMemo(
        () => (canvasRenderDetail === "overview" ? visibleConnections.filter((connection) => overviewInteractiveConnectionIds.has(connection.id)) : visibleConnections),
        [canvasRenderDetail, overviewInteractiveConnectionIds, visibleConnections],
    );
    const focusedConfigNodeId = useMemo(() => {
        const previewConfig = Object.keys(configPreviewImageIds).find((id) => nodeById.has(id));
        if (previewConfig) return previewConfig;
        const dialogNode = dialogNodeId ? nodeById.get(dialogNodeId) : null;
        if (dialogNode?.type === CanvasNodeType.Config) return dialogNode.id;
        const activeNode = activeNodeId ? nodeById.get(activeNodeId) : null;
        if (activeNode?.type === CanvasNodeType.Config) return activeNode.id;
        return null;
    }, [activeNodeId, dialogNodeId, nodeById, configPreviewImageIds]);

    const configInputsById = useMemo(() => {
        const map = new Map<string, NodeGenerationInput[]>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Config) return;
            map.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections, maskResources));
        });
        return map;
    }, [connections, nodes, maskResources]);
    const focusedConfigInputBadges = useMemo(() => {
        const map = new Map<string, ConfigInputBadge>();
        if (!focusedConfigNodeId) return map;
        const inputs = configInputsById.get(focusedConfigNodeId) || [];
        let imageIndex = 0;
        let textIndex = 0;
        inputs.forEach((input) => {
            if (input.type === "image") {
                imageIndex += 1;
                map.set(input.nodeId, { kind: "image", index: imageIndex, configNodeId: focusedConfigNodeId, label: imageInputLabel(imageIndex - 1) });
                return;
            }
            if (input.type === "text") {
                textIndex += 1;
                map.set(input.nodeId, { kind: "text", index: textIndex, configNodeId: focusedConfigNodeId, label: `文本 ${textIndex}` });
            }
        });
        return map;
    }, [configInputsById, focusedConfigNodeId]);
    const configInputPanelMetaById = useMemo(() => {
        const map = new Map<string, { summary: { textCount: number; imageCount: number }; version: string }>();
        configInputsById.forEach((inputs, nodeId) => {
            const summary = getInputSummary(inputs);
            const version = inputs
                .map((input) => (input.type === "image" ? `image:${input.nodeId}:${input.title}:${input.image?.storageKey || `inline:${input.image?.dataUrl?.length || 0}`}` : `text:${input.nodeId}:${input.title}:${input.text || ""}`))
                .join("|");
            map.set(nodeId, { summary, version });
        });
        return map;
    }, [configInputsById]);

    useEffect(() => {
        logCanvasPerf("graph snapshot", {
            totalNodes: nodes.length,
            visibleNodes: visibleNodes.length,
            totalConnections: connections.length,
            visibleConnections: visibleConnections.length,
            loadingNodes: loadingNodeCount,
            miniMapOpen: isMiniMapOpen,
        });
    }, [connections.length, isMiniMapOpen, loadingNodeCount, nodes.length, visibleConnections.length, visibleNodes.length]);

    useEffect(() => {
        logCanvasPerf("generation status", {
            runningNodeId,
            loadingNodes: loadingNodeCount,
        });
    }, [loadingNodeCount, runningNodeId]);

    const createNode = useCallback(
        (type: CanvasNodeType, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const newNode = createInteractionNode(type, targetPosition);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text) setDialogNodeId(newNode.id);
        },
        [createInteractionNode, getCanvasCenter],
    );

    const discardLocalImageUploads = useCallback(
        (candidates: Iterable<CanvasNodeData>) => {
            const storageKeys: string[] = [];
            for (const node of candidates) {
                if (!isLocalImageUploadNode(node)) continue;
                localImageUploadController.cancel(node.id);
                if (node.metadata?.storageKey) storageKeys.push(node.metadata.storageKey);
            }
            if (storageKeys.length)
                void useCanvasStore
                    .getState()
                    .readPersistedProjects()
                    .then((projects) => {
                        const retained = new Set(projects.filter((p) => p.id !== projectId).flatMap((p) => p.nodes.map((node) => node.metadata?.storageKey).filter(Boolean)));
                        return deleteStoredImages(storageKeys.filter((key) => !retained.has(key)));
                    })
                    .catch((error) => console.warn("读取图片缓存保护清单失败，已跳过删除", error instanceof Error ? error.message : String(error)));
        },
        [localImageUploadController, projectId],
    );

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            nodesRef.current.forEach((node) => {
                if (ids.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => allIds.add(childId));
            });
            const removedPrivateMedia = nodesRef.current.some((node) => allIds.has(node.id) && node.type === CanvasNodeType.Image && node.metadata?.mediaId && !node.metadata.publicImageId);
            discardLocalImageUploads(nodesRef.current.filter((node) => allIds.has(node.id)));
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                return next.map((node) => {
                    const childIds = node.metadata?.batchChildIds?.filter((childId) => !allIds.has(childId));
                    if (!node.metadata?.isBatchRoot || childIds?.length === node.metadata.batchChildIds?.length) return node;
                    const primaryImageId = childIds?.includes(node.metadata.primaryImageId || "") ? node.metadata.primaryImageId : childIds?.[0];
                    const primaryNode = next.find((item) => item.id === primaryImageId);
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            batchChildIds: childIds,
                            primaryImageId,
                            content: primaryNode?.metadata?.content || node.metadata.content,
                            naturalWidth: primaryNode?.metadata?.naturalWidth || node.metadata.naturalWidth,
                            naturalHeight: primaryNode?.metadata?.naturalHeight || node.metadata.naturalHeight,
                        },
                    };
                });
            });
            setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setEditingNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            clearRunningNode(allIds);
            setContextMenu((current) => (current && allIds.has(current.nodeId) ? null : current));
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)) });
            if (removedPrivateMedia) refreshPrivateAssetsAfterCanvasSave();
        },
        [cleanupCanvasFiles, discardLocalImageUploads, projectId, refreshPrivateAssetsAfterCanvasSave],
    );

    const deselectCanvas = useCallback(() => {
        resetInteractionState();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        setEditingNodeId(null);
    }, [resetInteractionState]);

    const clearCanvas = useCallback(() => {
        const removedPrivateMedia = nodesRef.current.some((node) => node.type === CanvasNodeType.Image && node.metadata?.mediaId && !node.metadata.publicImageId);
        discardLocalImageUploads(nodesRef.current);
        setNodes([]);
        setConnections([]);
        setMaskNodeId(null);
        setCropNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        clearRunningNode();
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [] });
        if (removedPrivateMedia) refreshPrivateAssetsAfterCanvasSave();
    }, [cleanupCanvasFiles, deselectCanvas, discardLocalImageUploads, projectId, refreshPrivateAssetsAfterCanvasSave]);

    const duplicateNode = useCallback(
        (nodeId: string) => {
            const source = nodesRef.current.find((node) => node.id === nodeId);
            if (!source) return;
            if (isLocalImageUploadNode(source)) {
                message.warning("图片正在上传，完成后再复制");
                return;
            }

            const id = `${source.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const next: CanvasNodeData = {
                ...source,
                id,
                title: `${source.title} Copy`,
                position: { x: source.position.x + 36, y: source.position.y + 36 },
            };

            setNodes((prev) => [...prev, next]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [message],
    );

    const copySelectedNodes = useCallback((clipboard: DataTransfer) => {
        if (!syncScope || !selectedNodeIdsRef.current.size || isNodeDragging) return false;
        const { graph, skipped } = captureCanvasClipboard({
            nodes: nodesRef.current, connections: connectionsRef.current, maskResources: maskResourcesRef.current,
        }, selectedNodeIdsRef.current, localVideoUploadController.isPending);
        if (!graph.nodes.length) {
            if (skipped) message.warning("请等图片或视频保存后再复制");
            return false;
        }
        try {
            clipboard.setData(CANVAS_NODE_CLIPBOARD_TYPE, encodeCanvasClipboard(graph, syncScope));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "无法复制画布节点");
            return false;
        }
        if (skipped) message.warning(`已复制 ${graph.nodes.length} 个节点，跳过 ${skipped} 个未保存的素材`);
        else message.success(`已复制 ${graph.nodes.length} 个节点`);
        return true;
    }, [isNodeDragging, localVideoUploadController, message, syncScope]);

    const pasteCopiedNodes = useCallback((value: string) => {
        if (!syncScope) return;
        let pasted: CanvasClipboardGraph;
        try {
            pasted = placeCanvasClipboard(decodeCanvasClipboard(value, syncScope), getCanvasCenter());
        } catch (error) {
            message.warning(error instanceof Error ? error.message : "无法粘贴画布节点");
            return;
        }
        for (const node of pasted.nodes) {
            if (!node.metadata?.mediaId && (node.metadata?.storageKey || node.metadata?.publicImageId)) pendingCanvasImageHydrationIdsRef.current.add(node.id);
        }
        // Commit prior pending edits before observing the nodes, lines and masks
        // together as one undoable change.
        pause();
        try {
            flushSync(() => {
                setNodes((prev) => [...prev, ...pasted.nodes]);
                setConnections((prev) => [...prev, ...pasted.connections]);
                if (Object.keys(pasted.maskResources).length) setMaskResources((prev) => ({ ...prev, ...pasted.maskResources }));
                setSelectedNodeIds(new Set(pasted.nodes.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setDialogNodeId(pasted.nodes[0].id);
            });
        } finally {
            resume();
        }
        message.success(`已粘贴 ${pasted.nodes.length} 个节点`);
    }, [getCanvasCenter, message, pause, resume, syncScope]);

    const resetViewport = useCallback(() => {
        setViewport({ x: size.width / 2, y: size.height / 2, k: 1 });
        setContextMenu(null);
    }, [size.height, size.width]);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = Math.min(Math.max(scale, 0.05), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    const createAndOpenProject = useCallback(() => {
        const id = createProject(`无限画布 ${selectCanvasProjectSummaries(useCanvasStore.getState()).length + 1}`);
        router.push(appPath(`/canvas/${id}`));
    }, [createProject, router]);

    const deleteCurrentProject = useCallback(() => {
        discardLocalImageUploads(nodesRef.current);
        deleteProjects([projectId]);
        cleanupAssetImages();
        router.push(appPath("/canvas"));
    }, [cleanupAssetImages, deleteProjects, discardLocalImageUploads, projectId, router]);

    const createImageFileNode = useCallback(
        async (file: File, position: Position, options: { focus?: boolean } = {}) => {
            let image: UploadedImage;
            try {
                image = await uploadImage(file);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "无法读取本地图片");
                throw error;
            }
            const size = fitNodeSize(image.width, image.height);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const newNode: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: file.name,
                position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                width: size.width,
                height: size.height,
                metadata: {
                    ...imageMetadata(image),
                    localUploadState: "uploading",
                    localUploadProgress: 0,
                    localUploadIntent: "library",
                },
            };

            setNodes((prev) => [...prev, newNode]);
            if (options.focus !== false) {
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
                setDialogNodeId(id);
            }
            startLocalImageUpload(id, file, image, "library");
            return id;
        },
        [message, startLocalImageUpload],
    );

    const publicImageImportController = useMemo(() => {
        const controller = createPublicImageImportController({
            importImage: importPublicImage,
            seedCache: async (access) => {
                const storageKey = imageStorageKeyForMedia(access.sourceMediaId);
                try {
                    if (!(await getImageBlob(storageKey))) return null;
                    return await promoteImageStorageKey({ url: "", storageKey, width: access.width, height: access.height, bytes: access.bytes, mimeType: access.contentType }, access.mediaId, { retainSource: true });
                } catch {
                    message.warning("本地缓存复用失败，将读取个人图片副本");
                    return null;
                }
            },
            isCurrent: (scope) => scope === getVideoSessionScope() && !publicMigrationRunningRef.current && useCanvasStore.getState().readyForCanvasMutations && !useCanvasStore.getState().blockedProjectSync[videoProjectRef.current],
            commit: (node) => {
                setNodes((current) => [...current, node]);
                setSelectedNodeIds(new Set([node.id]));
                setSelectedConnectionId(null);
                setDialogNodeId(node.id);
            },
            onStatus: (operation, state, error) => {
                const key = `public-import:${operation.id}`;
                if (state === "closed") {
                    message.destroy(key);
                    return;
                }
                message.open({
                    key,
                    duration: 0,
                    type: state === "loading" ? "loading" : "error",
                    content: (
                        <span className="inline-flex items-center gap-2">
                            <span>{state === "loading" ? `正在导入：${operation.source.title}` : error}</span>
                            {state === "failed" ? (
                                <Button size="small" type="link" onClick={() => void controller.retry(operation.id)}>
                                    重试
                                </Button>
                            ) : null}
                            <Button size="small" type="link" onClick={() => controller.cancel(operation.id)}>
                                取消
                            </Button>
                        </span>
                    ),
                });
            },
            newRequestId: () => crypto.randomUUID(),
            newNodeId: () => `image-${nanoid()}`,
        });
        return controller;
    }, [getVideoSessionScope, message]);
    useEffect(() => {
        publicImageImportController.activate();
        return () => publicImageImportController.dispose();
    }, [publicImageImportController]);

    const createPublicImageNode = useCallback(
        async (payload: PublicImageDropPayload, position: Position) => {
            if (publicMigrationRunningRef.current || useCanvasStore.getState().blockedProjectSync[videoProjectRef.current]) return;
            await publicImageImportController.start(payload, position, getVideoSessionScope()).done;
        },
        [getVideoSessionScope, publicImageImportController],
    );

    const createImageAssetNode = useCallback(
        async (asset: ImageAsset, position: Position) => {
            const publicImageId = typeof asset.metadata?.publicImageId === "string" ? asset.metadata.publicImageId : "";
            const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
            if (publicImageId) {
                await createPublicImageNode({ id: publicImageId, mediaId, title: asset.title }, position);
                return;
            }
            let image: UploadedImage;
            if (mediaId) {
                image = {
                    url: "",
                    storageKey: imageStorageKeyForMedia(mediaId),
                    mediaId,
                    width: asset.data.width,
                    height: asset.data.height,
                    bytes: asset.data.bytes,
                    mimeType: asset.data.mimeType,
                };
            } else {
                const content = await resolveImageUrl(asset.data.storageKey, "");
                if (!content) throw new Error("素材图片缓存不存在");
                image = {
                    url: content,
                    storageKey: asset.data.storageKey || "",
                    width: asset.data.width,
                    height: asset.data.height,
                    bytes: asset.data.bytes,
                    mimeType: asset.data.mimeType,
                };
            }
            const size = fitNodeSize(image.width, image.height);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const newNode: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: asset.title,
                position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                width: size.width,
                height: size.height,
                metadata: { ...imageMetadata(image), assetId: asset.id, mediaExpiresAt: typeof asset.metadata?.expiresAt === "string" ? asset.metadata.expiresAt : undefined },
            };

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [createPublicImageNode],
    );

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
    }, [getVideoSessionScope]);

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
    }, [getVideoSessionScope, localVideoUploadController]);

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
    }, [getVideoSessionScope, refreshPrivateAssetsAfterCanvasSave]);

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || "剪切板文本",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter],
    );

    const pasteSystemClipboard = useCallback((clipboard: DataTransfer) => {
        if (isNodeDragging) return false;
        if (clipboard.types.includes(CANVAS_NODE_CLIPBOARD_TYPE)) {
            pasteCopiedNodes(clipboard.getData(CANVAS_NODE_CLIPBOARD_TYPE));
            return true;
        }
        const image = clipboardImageFile(clipboard.items) || Array.from(clipboard.files).find(file => file.type.startsWith("image/"));
        if (image) {
            void createImageFileNode(image, getCanvasCenter()).then(() => message.success("已从剪贴板添加图片"), () => undefined);
            return true;
        }
        if (!createTextNodeFromClipboard(clipboard.getData("text/plain"))) return false;
        message.success("已从剪贴板添加文本");
        return true;
    }, [createImageFileNode, createTextNodeFromClipboard, getCanvasCenter, isNodeDragging, message, pasteCopiedNodes]);

    useCanvasKeyboard({
        readOnly: !documentReady || isProjectReadonly,
        undo, redo,
        copy: copySelectedNodes,
        paste: pasteSystemClipboard,
        selectAll: () => {
            setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
            setSelectedConnectionId(null);
            setContextMenu(null);
            resetInteractionState();
        },
        deleteSelection: () => {
            if (selectedNodeIdsRef.current.size) deleteNodes(new Set(selectedNodeIdsRef.current));
            else if (selectedConnectionId) {
                setConnections((prev) => prev.filter((connection) => connection.id !== selectedConnectionId));
                setSelectedConnectionId(null);
            }
        },
        escape: () => {
            resetInteractionState();
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setContextMenu(null);
            setHoveredNodeId(null);
            setToolbarNodeId(null);
            setDialogNodeId(null);
            setEditingNodeId(null);
            setMaskNodeId(null);
            setCropNodeId(null);
        },
    });

    const handleVideoDimensions = useCallback((nodeId: string, mediaId: string | undefined, dimensions: { width: number; height: number }) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== nodeId || node.type !== CanvasNodeType.Video || node.metadata?.mediaId !== mediaId) return node;
            const fitted = fitVideoNode(node, dimensions, false, node.metadata?.videoSize);
            if (fitted === node && node.metadata?.naturalWidth === dimensions.width && node.metadata?.naturalHeight === dimensions.height) return node;
            return { ...fitted, metadata: { ...node.metadata, naturalWidth: dimensions.width, naturalHeight: dimensions.height } };
        }));
    }, []);

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)));
    }, []);

    const handleNodeResizeEnd = useCallback(() => {
        window.requestAnimationFrame(resume);
    }, [resume]);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content } } : node)));
    }, []);

    const saveNodeMask = useCallback((nodeId: string, imageMask: CanvasNodeMetadata["imageMask"]) => {
        const maskId = imageMask ? `mask-${nanoid()}` : undefined;
        setNodes((previous) =>
            previous.map((node) => {
                if (node.id !== nodeId) return node;
                const metadata = { ...node.metadata } as Record<string, unknown>;
                if (maskId) metadata.maskId = maskId;
                else delete metadata.maskId;
                delete metadata.imageMask;
                delete metadata.referenceMasks;
                delete metadata.sourceNodeId;
                return { ...node, metadata: metadata as CanvasNodeMetadata };
            }),
        );
        if (maskId && imageMask) setMaskResources((previous) => ({ ...previous, [maskId]: imageMask }));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        const isExpanded = Boolean(nodesRef.current.find((node) => node.id === nodeId)?.metadata?.imageBatchExpanded);
        if (isExpanded) {
            setCollapsingBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setCollapsingBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 320);
        } else {
            setOpeningBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setOpeningBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 260);
        }
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                return { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } };
            }),
        );
    }, []);

    const setBatchPrimary = useCallback((child: CanvasNodeData) => {
        const rootId = child.metadata?.batchRootId;
        if (!rootId || !child.metadata?.content) return;
        setNodes((prev) =>
            prev.map((node) =>
                node.id === rootId
                    ? {
                          ...node,
                          width: child.width,
                          height: child.height,
                          metadata: {
                              ...node.metadata,
                              content: child.metadata?.content,
                              primaryImageId: child.id,
                              naturalWidth: child.metadata?.naturalWidth,
                              naturalHeight: child.metadata?.naturalHeight,
                              freeResize: child.metadata?.freeResize,
                          },
                      }
                    : node,
            ),
        );
    }, []);

    const openTextEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Text) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
        setEditingNodeId(node.id);
        setEditRequestNonce((value) => value + 1);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt } } : node)));
    }, []);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node)));
    }, []);

    const videoDownloads = useRef(new Set<string>());
    const downloadNodeImage = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Video) {
                const current = nodesRef.current.find((item) => item.id === node.id);
                if (!current) return;
                if (current.metadata?.videoMuteRequestId || videoMute.isSwitching(node.id)) throw new Error("请等待视频声音处理完成后再下载");
                if (videoDownloads.current.has(node.id)) return;
                videoDownloads.current.add(node.id);
                try {
                    await downloadVideo(current.metadata?.mediaId, current.metadata?.content, `canvas-video-${node.id}.mp4`);
                    message.success("已发起下载");
                } finally {
                    videoDownloads.current.delete(node.id);
                }
                return;
            }
            if (node.type !== CanvasNodeType.Image || !node.metadata) throw new Error("没有可下载的图片");
            await imageDownloads.queue.start(canvasImageDownloadTargets([node]));
        },
        [imageDownloads.queue, message, videoMute.isSwitching],
    );

    const downloadSelectedImages = useCallback(
        (selectedImages: CanvasNodeData[]) => imageDownloads.queue.start(canvasImageDownloadTargets(selectedImages)),
        [imageDownloads.queue],
    );

    const downloadSelectedVideos = useCallback((ids: ReadonlySet<string>) => {
        const { targets, skipped } = canvasVideoDownloadSelection(nodesRef.current, ids,
            (id) => videoMute.isSwitching(id) || localVideoUploadController.isPending(id));
        if (!targets.length) {
            void message.warning("没有可下载的视频，请等待视频就绪后重试");
            return;
        }
        return videoBatchDownloads.queue.start(targets, skipped);
    }, [localVideoUploadController, message, videoBatchDownloads.queue, videoMute.isSwitching]);

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: ImageCropRect, source: string) => {
        if (!source) return;
        const cropped = await cropDataUrl(source, crop);
        const image = await uploadImage(cropped);
        const width = Math.min(node.width, Math.max(220, image.width));
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Cropped Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width,
            height: width * (image.height / image.width),
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setCropNodeId(null);
    }, []);

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    const handleImageInputChange = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            const target = uploadTargetRef.current;
            if (!file || (!file.type.startsWith("image/") && !file.type.startsWith("video/"))) return;

            if (target?.nodeId) {
                if (file.type.startsWith("video/")) {
                    try {
                        const node = nodesRef.current.find((node) => node.id === target.nodeId);
                        if (node && videoCanEditRef.current) {
                            if (node.metadata?.videoMuteRequestId) setNodes((current) => current.map((item) =>
                                item.id === node.id && item.metadata?.videoMuteRequestId === node.metadata?.videoMuteRequestId
                                    ? { ...item, metadata: { ...item.metadata, videoMuteRequestId: undefined } }
                                    : item,
                            ));
                            void localVideoUploadController.start(node, file);
                        }
                    } catch (error) { message.error(error instanceof Error ? error.message : "视频上传失败"); }
                    uploadTargetRef.current = null;
                    event.target.value = "";
                    return;
                }
                let image: UploadedImage;
                try {
                    image = await uploadImage(file);
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "无法读取本地图片");
                    uploadTargetRef.current = null;
                    event.target.value = "";
                    return;
                }
                const replacedNode = nodesRef.current.find((node) => node.id === target.nodeId);
                if (replacedNode) discardLocalImageUploads([replacedNode]);
                const size = fitNodeSize(image.width, image.height);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === target.nodeId
                            ? {
                                  ...node,
                                  type: CanvasNodeType.Image,
                                  title: file.name,
                                  width: size.width,
                                  height: size.height,
                                  metadata: {
                                      ...clearGeneratedImageIdentity(withoutLegacyModel(node.metadata)),
                                      ...imageMetadata(image),
                                      publicImageId: undefined,
                                      localUploadState: "uploading",
                                      localUploadProgress: 0,
                                      localUploadError: undefined,
                                      localUploadIntent: "canvas",
                                      errorDetails: undefined,
                                      freeResize: false,
                                      isBatchRoot: undefined,
                                      batchRootId: undefined,
                                      batchChildIds: undefined,
                                      batchUsesReferenceImages: undefined,
                                      generationType: undefined,
                                      size: undefined,
                                      quality: undefined,
                                      count: undefined,
                                      references: undefined,
                                      primaryImageId: undefined,
                                      imageBatchExpanded: undefined,
                                  },
                              }
                            : node,
                    ),
                );
                setSelectedNodeIds(new Set([target.nodeId]));
                setSelectedConnectionId(null);
                setDialogNodeId(target.nodeId);
                startLocalImageUpload(target.nodeId, file, image, "canvas");
            } else {
                const position = target?.position || getCanvasCenter();
                void (file.type.startsWith("video/") ? createVideoFileNode(file, position) : createImageFileNode(file, position)).catch((error) => message.error(error instanceof Error ? error.message : "素材添加失败"));
            }

            uploadTargetRef.current = null;
            event.target.value = "";
        },
        [createImageFileNode, createVideoFileNode, discardLocalImageUploads, getCanvasCenter, localVideoUploadController, message, startLocalImageUpload],
    );

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProject?.title || "未命名画布");
        setTitleEditing(true);
    }, [currentProject?.title]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
        if ((event.target as HTMLElement).closest("[data-node-id]")) return;
        event.preventDefault();
        setContextMenu(null);
    }, []);

    const renderNodePromptPanel = useCallback(
        (panelNode: CanvasNodeData) => {
            if (isGeneratedImageResult(panelNode)) return <CanvasNodeResultPanel key={panelNode.id} details={generatedImageDetails(panelNode.metadata, aiStatus?.imageModels)} theme={theme} />;
            const promptPanel = <CanvasNodePromptPanel
                node={panelNode}
                isRunning={runningNodeId === panelNode.id}
                onPromptChange={handleNodePromptChange}
                onConfigChange={handleConfigNodeChange}
                onGenerate={handleGenerateNode}
                onImageSettingsOpenChange={(open) => {
                    setNodeImageSettingsOpen(open);
                    if (open) setToolbarNodeId(null);
                }}
            />;
            if (isGeneratedVideoResult(panelNode) || (panelNode.type === CanvasNodeType.Video && panelNode.metadata?.mediaId && panelNode.metadata.status !== "loading" && panelNode.metadata.status !== "error")) {
                return <CanvasVideoResultPanel key={panelNode.id} node={panelNode} models={aiStatus?.videoModels} theme={theme} fallback={promptPanel} />;
            }
            return promptPanel;
        },
        [aiStatus?.imageModels, aiStatus?.videoModels, handleConfigNodeChange, handleGenerateNode, handleNodePromptChange, runningNodeId, theme],
    );

    const renderConfigNodeContent = useCallback(
        (contentNode: CanvasNodeData) => {
            const inputs = configInputsById.get(contentNode.id) || [];
            const panelMeta = configInputPanelMetaById.get(contentNode.id);
            return (
                <CanvasConfigNodePanel
                    node={contentNode}
                    inputSummary={panelMeta?.summary || getInputSummary(inputs)}
                    inputs={inputs}
                    compact={configCompact}
                    readOnly={isProjectReadonly}
                    onConfigChange={handleConfigNodeChange}
                    onTextInputChange={handleNodeContentChange}
                    onPreviewImagesChange={handleConfigPreviewImagesChange}
                    imageResources={canvasImageResources}
                    imageErrors={canvasImageErrors}
                    onRetryImage={retryCanvasImage}
                    onImageLoaded={acknowledgeCanvasImageRendered}
                    onGenerate={(nodeId) => {
                        const target = nodesRef.current.find((item) => item.id === nodeId);
                        void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.prompt || "");
                    }}
                />
            );
        },
        [configCompact, isProjectReadonly, configInputPanelMetaById, configInputsById, handleConfigNodeChange, handleGenerateNode, handleNodeContentChange, handleConfigPreviewImagesChange, canvasImageResources, canvasImageErrors, retryCanvasImage, acknowledgeCanvasImageRendered],
    );

    const handleCanvasNodeHoverStart = useCallback(
        (nodeId: string) => {
            if (isNodeDragging) return;
            setHoveredNodeId(nodeId);
            keepNodeToolbar(nodeId);
        },
        [isNodeDragging, keepNodeToolbar],
    );

    const handleCanvasNodeHoverEnd = useCallback(
        (nodeId: string) => {
            setHoveredNodeId((current) => (current === nodeId ? null : current));
            hideNodeToolbar();
        },
        [hideNodeToolbar],
    );

    const retryLocalImageUpload = useCallback(
        async (node: CanvasNodeData) => {
            if (!isLocalImageUploadNode(node)) return;
            setNodes((current) =>
                current.map((item) =>
                    item.id === node.id && isLocalImageUploadNode(item)
                        ? {
                              ...item,
                              metadata: {
                                  ...item.metadata,
                                  status: NODE_STATUS_SUCCESS,
                                  errorDetails: undefined,
                                  localUploadState: "uploading",
                                  localUploadProgress: 0,
                                  localUploadError: undefined,
                              },
                          }
                        : item,
                ),
            );
            await resumeLocalImageUpload(node);
        },
        [resumeLocalImageUpload],
    );

    const handleCanvasNodeRetry = useCallback(
        (node: CanvasNodeData, action?: GenerationRecoveryAction) => {
            if (isLocalImageUploadNode(node) && node.metadata?.localUploadState === "failed") {
                void retryLocalImageUpload(node);
                return;
            }
            const status = node.metadata?.[node.type === CanvasNodeType.Video ? "videoTaskStatus" : "imageTaskStatus"];
            if (action === "regenerate" && regenerationNeedsConfirmation(status)) {
                modal.confirm({ title: "确认重新生成？", content: "原请求可能已被供应商接收。重新生成会创建新任务，可能重复扣费。", okText: "确认重新生成", cancelText: "取消", onOk: () => handleRetryNode(node, action, true) });
            } else { void handleRetryNode(node, action); }
        },
        [handleRetryNode, retryLocalImageUpload, modal],
    );

    const handleCanvasNodeGenerateImage = useCallback(
        (node: CanvasNodeData) => {
            generateImageFromTextNode(node);
        },
        [generateImageFromTextNode],
    );

    const handleCanvasNodeContextMenu = useCallback((event: ReactMouseEvent, id: string) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedNodeIds((previous) => (previous.has(id) ? previous : new Set([id])));
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: id });
    }, []);

    useEffect(() => {
        return useAssetStore.subscribe(({ assets }) => {
            const imageAssets = assets.filter((asset): asset is ImageAsset => asset.kind === "image");
            const imagesById = new Map(imageAssets.map((asset) => [asset.id, asset]));
            const imagesByMediaID = new Map(imageAssets.flatMap((asset) => (typeof asset.metadata?.mediaId === "string" ? [[asset.metadata.mediaId, asset] as const] : [])));
            setNodes((previous) => {
                let changed = false;
                const next = previous.map((node) => {
                    const assetId = node.metadata?.assetId;
                    const asset = assetId ? imagesById.get(assetId) : undefined;
                    const mediaAsset = !asset && typeof node.metadata?.mediaId === "string" ? imagesByMediaID.get(node.metadata.mediaId) : undefined;
                    if (!asset && mediaAsset) {
                        const mediaExpiresAt = typeof mediaAsset.metadata?.expiresAt === "string" ? mediaAsset.metadata.expiresAt : undefined;
                        if (node.metadata?.mediaExpiresAt === mediaExpiresAt) return node;
                        changed = true;
                        return { ...node, metadata: { ...node.metadata, mediaExpiresAt } };
                    }
                    const mediaId = asset?.metadata?.mediaId;
                    const mediaExpiresAt = typeof asset?.metadata?.expiresAt === "string" ? asset.metadata.expiresAt : undefined;
                    if (!asset || typeof mediaId !== "string" || (node.metadata?.mediaId === mediaId && node.metadata?.mediaExpiresAt === mediaExpiresAt)) return node;
                    changed = true;
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            ...imageMetadata({
                                url: asset.coverUrl || asset.data.dataUrl,
                                storageKey: asset.data.storageKey || "",
                                width: asset.data.width,
                                height: asset.data.height,
                                bytes: asset.data.bytes,
                                mimeType: asset.data.mimeType,
                                mediaId,
                                mediaExpiresAt,
                            }),
                        },
                    };
                });
                return changed ? next : previous;
            });
        });
    }, []);

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            if (!videoCanEditRef.current) return;
            const position = screenToCanvas(event.clientX, event.clientY);
            const sidebarAsset = canvasMaterialDrag.current;
            const privatePayload = readImageDropPayload<PrivateImageDropPayload>(event.dataTransfer.getData(PRIVATE_IMAGE_DRAG_TYPE));
            if (privatePayload?.assetId) {
                const asset = sidebarAsset?.kind === "image" && sidebarAsset.id === privatePayload.assetId ? sidebarAsset
                    : useAssetStore.getState().assets.find((item): item is ImageAsset => item.id === privatePayload.assetId && item.kind === "image");
                if (asset) void createImageAssetNode(asset, position).catch((error) => message.error(error instanceof Error ? error.message : "素材插入失败"));
                return;
            }
            const videoPayload = readImageDropPayload<PrivateImageDropPayload>(event.dataTransfer.getData(PRIVATE_VIDEO_DRAG_TYPE));
            if (typeof videoPayload?.assetId === "string" && videoPayload.assetId) {
                const asset = sidebarAsset?.kind === "video" && sidebarAsset.id === videoPayload.assetId ? sidebarAsset
                    : useAssetStore.getState().assets.find((item): item is VideoAsset => item.id === videoPayload.assetId && item.kind === "video");
                if (asset) void createVideoAssetNode(asset, position).catch(error => message.error(error instanceof Error ? error.message : "视频素材插入失败"));
                return;
            }
            const publicPayload = readImageDropPayload<PublicImageDropPayload>(event.dataTransfer.getData(PUBLIC_IMAGE_DRAG_TYPE));
            if (publicPayload?.id && publicPayload.mediaId) {
                void createPublicImageNode(publicPayload, position).catch((error) => message.error(error instanceof Error ? error.message : "公共素材插入失败"));
                return;
            }
            const files = Array.from(event.dataTransfer.files);
            const groups = collectDroppedMediaFiles(files);
            const images = collectDroppedImageFiles(groups.images);
            const mixed = images.files.length > 0 && groups.videos.length > 0;
            const imagePosition = mixed ? { x: position.x - 336, y: position.y } : position;
            if (images.files.length) {
                if (images.files.length === 1 && images.omittedCount === 0) {
                    void createImageFileNode(images.files[0]!, imagePosition).catch(() => undefined);
                } else {
                    void importDroppedImageFiles(groups.images, imagePosition, (file, nodePosition) => createImageFileNode(file, nodePosition, { focus: false })).then((result) => {
                        if (result.nodeIds.length) {
                            setSelectedNodeIds(new Set(result.nodeIds));
                            setSelectedConnectionId(null);
                            setDialogNodeId(null);
                        }
                        const summary = [`已添加 ${result.nodeIds.length} 张图片`];
                        if (result.failedCount) summary.push(`${result.failedCount} 张上传失败`);
                        if (result.omittedCount) summary.push(`超过上限，已忽略 ${result.omittedCount} 张`);
                        if (result.failedCount || result.omittedCount) message.warning(summary.join("；"));
                        else message.success(summary[0]!);
                    });
                }
            }
            const videoPositions = layoutDroppedImageGrid(groups.videos.length, mixed ? { x: position.x + 336, y: position.y } : position);
            groups.videos.forEach((file, index) => {
                void createVideoFileNode(file, videoPositions[index]!).catch(error => message.error(error instanceof Error ? error.message : "视频上传失败"));
            });
        },
        [createImageAssetNode, createImageFileNode, createPublicImageNode, createVideoAssetNode, createVideoFileNode, message, screenToCanvas],
    );

    const handleViewportChange = useCallback((next: ViewportTransform) => {
        // The scene transform is applied directly during panning. Keep the
        // React culling viewport in lockstep at each scheduler commit so a
        // newly visible edge never waits for an asynchronous render.
        flushSync(() => setViewport(next));
        setContextMenu(null);
    }, [setViewport]);

    const getCanvasScale = useCallback(() => viewportRef.current.k, []);

    const handleConnectionSelect = useCallback((connectionId: string) => {
        setSelectedConnectionId(connectionId);
        setSelectedNodeIds(new Set());
        setContextMenu(null);
    }, []);

    const materialIDs = useMemo(() => new Set(nodes.flatMap((node) => nodeMaterialID(node) || [])), [nodes]);
    const locateMaterial = useCallback((id: string) => {
        const remaining = size.width - Math.min(416, window.innerWidth - 32);
        if (remaining < 300) setCanvasMaterialsOpen(false);
        const current = getLiveViewport() || viewport;
        const target = locateCanvasMaterial(id, nodes, current, size, remaining < 300 ? size.width : remaining);
        if (!target) return;
        // Locate is a private viewport gesture. Keep the persisted viewport
        // until the next normal pan/zoom or reset.
        viewportBeforeLocate.current ??= current;
        setVisibleViewport(target.viewport);
        setSelectedNodeIds(new Set([target.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, [getLiveViewport, nodes, size, viewport]);

    if (projectOpen.status === "error" || (projectOccupied && !projectOpen.preview)) return (
        <main className="flex h-full flex-col items-center justify-center gap-3 bg-background text-foreground">
            <p role={projectOccupied ? "status" : "alert"} className="text-sm text-muted-foreground">
                {projectOpen.status === "error" ? projectOpen.message : "另一标签页正在编辑"}
            </p>
            <div className="flex gap-2">
                <Button onClick={retryProjectOpen}>重新加载</Button>
                <Button onClick={() => router.push(appPath("/canvas"))}>返回主页</Button>
            </div>
        </main>
    );
    if (!canRestoreDocument || !documentReady) return <CanvasRefreshShell />;

    return (
        <VideoResourceProvider projectId={projectId} nodeIds={nodes.map(node => node.id)} onGenerateFinal={isProjectReadonly ? undefined : (nodeId,source)=>generateFinalVideo(nodeId,source)}>
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <section className="relative min-w-0 flex-1 overflow-hidden">
                <CanvasTopBar
                    title={currentProject?.title || "未命名画布"}
                    projectId={projectId}
                    pendingDocument={pendingDocument}
                    occupied={projectOccupied}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={isProjectReadonly ? () => undefined : startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    canUndo={canUndo}
                    canRedo={canRedo}
                    onProjects={returnHome}
                    onCreateProject={isProjectReadonly ? () => undefined : createAndOpenProject}
                    onDeleteProject={isProjectReadonly ? () => undefined : deleteCurrentProject}
                    onImportImage={isProjectReadonly ? () => undefined : () => handleUploadRequest()}
                    onUndo={isProjectReadonly ? () => undefined : undo}
                    onRedo={isProjectReadonly ? () => undefined : redo}
                    actions={ownerUid ? <>
                        {canvasSharing.data?.shared && !isProjectReadonly ? <>
                            <CanvasInvitedAvatars scope={canvasScope} />
                            <Button type="primary" icon={<UserPlus className="size-4" />} aria-label="邀请成员" onClick={() => setCanvasInviteOpen(true)}>邀请</Button>
                        </> : null}
                        <Button aria-expanded={canvasMaterialsOpen} icon={<Images className="size-4" />} onClick={() => setCanvasMaterialsOpen((value) => !value)}>素材</Button>
                    </> : null}
                />

                {ownerUid ? <>
                    <CanvasInviteDialog scope={canvasScope} title={currentProject?.title} open={canvasInviteOpen} onClose={() => setCanvasInviteOpen(false)} />
                    <CanvasMaterialPanel key={JSON.stringify([ownerUid, projectId])} scope={canvasScope} open={canvasMaterialsOpen} onClose={() => setCanvasMaterialsOpen(false)}
                        favoritesVersion={canvasSharing.data?.materialFavorites}
                        canAddFavorite={canvasSharing.data?.materialFavoritesEnabled} referencedIDs={materialIDs} onLocate={locateMaterial} onDragAsset={isProjectReadonly ? undefined : onCanvasMaterialDrag} />
                </> : null}

                <InfiniteCanvas
                    ref={canvasRef}
                    containerRef={containerRef}
                    viewport={viewport}
                    cursor={cutConnectionState ? "crosshair" : undefined}
                    backgroundMode={backgroundMode}
                    onViewportChange={handleViewportChange}
                    onCanvasMouseDown={handleCanvasMouseDown}
                    onCanvasDeselect={deselectCanvas}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                    debugSelectedNode={debugSelectedNode}
                >
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {overviewConnectionPath ? <path d={overviewConnectionPath} stroke={theme.node.muted} strokeWidth={2} strokeOpacity={0.82} fill="none" style={{ pointerEvents: "none" }} /> : null}
                        {renderedConnections.map((connection) => {
                            const from = nodeById.get(connection.fromNodeId);
                            const to = nodeById.get(connection.toNodeId);
                            if (!from || !to) return null;

                            return (
                                <ConnectionPath
                                    key={connection.id}
                                    connection={connection}
                                    from={from}
                                    to={to}
                                    active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                    pendingCut={cutConnectionState?.connectionIds.has(connection.id)}
                                    onSelect={handleConnectionSelect}
                                />
                            );
                        })}
                        {cutConnectionState && cutConnectionState.points.length > 1 ? (
                            <polyline
                                points={cutConnectionState.points.map((point) => `${point.x},${point.y}`).join(" ")}
                                fill="none"
                                stroke={theme.node.activeStroke}
                                strokeWidth={2.5}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeDasharray="10 8"
                                opacity={0.9}
                            />
                        ) : null}
                        {connectingParams ? (connectingParams.sourceNodeIds || [connectingParams.nodeId]).map(nodeId => <ActiveConnectionPath key={nodeId} node={nodeById.get(nodeId)} handle={{...connectingParams,nodeId}} mouseWorld={mouseWorld} />) : null}
                    </svg>

                    {visibleNodes.map((node) => {
                        const imageResource = canvasImageResources.get(node.id);
                        return (
                            <CanvasNode
                                key={node.id}
                                data={node}
                                videoVisible={onScreenNodeIds.has(node.id)}
                                preloadVideoMetadata={node.type === CanvasNodeType.Video && selectedNodeIds.size === 1 && selectedNodeIds.has(node.id)}
                                videoUpload={localVideoUploads.get(node.id)}
                                onRetryVideoUpload={retryVideoUpload}
                                onCancelVideoUpload={cancelVideoUpload}
                                getScale={getCanvasScale}
                                imageSource={canvasImageSource(node)}
                                imageMask={node.metadata?.sourceNodeId ? undefined : resolveCanvasNodeMask(node, maskResources)}
                                imageStorageKey={imageResource?.storageKey}
                                imageSourceManaged={Boolean(node.metadata?.mediaId)}
                                imageError={canvasImageErrors.get(node.id)}
                                imageResultState={getImageResultState(node.id)}
                                taskConnectionError={getTaskConnectionError(node.id)}
                                onRetryImage={retryCanvasImage}
                                renderDetail={canvasRenderDetail === "overview" && node.type !== CanvasNodeType.Config && !selectedNodeIds.has(node.id) && dialogNodeId !== node.id && (!localVideoUploads.has(node.id) || localVideoUploads.get(node.id)?.stage === "ready") ? "overview" : "full"}
                                configCard={node.type === CanvasNodeType.Config && configCompact ? getConfigCardView(node) : undefined}
                                inputBadgeLabel={focusedConfigInputBadges.get(node.id)?.label}
                                panelVersion={dialogNodeId === node.id && !selectionBox ? `${runningNodeId === node.id ? "running" : "idle"}:${nodeImageSettingsOpen ? "settings-open" : "settings-closed"}:${theme.node.text}:${(node.type === CanvasNodeType.Video ? aiStatus?.videoModels?.find((model) => model.id === node.metadata?.videoProviderId)?.name : aiStatus?.imageModels?.find((model) => model.id === node.metadata?.imageProviderId)?.name) || ""}` : undefined}
                                contentVersion={node.type === CanvasNodeType.Config ? JSON.stringify([
                                    configInputPanelMetaById.get(node.id)?.version || "",
                                    (configInputsById.get(node.id) || []).filter((input) => input.image).map((input) => [input.nodeId, canvasImageResources.get(input.nodeId)?.url, canvasImageErrors.get(input.nodeId)]),
                                ]) : undefined}
                                isSelected={selectedNodeIds.has(node.id)}
                                isRelated={relatedHighlight.nodeIds.has(node.id)}
                                isFocusRelated={activeNodeId === node.id}
                                isConnectionTarget={connectionTargetNodeId === node.id}
                                isConnecting={Boolean(connectingParams)}
                                editRequestNonce={editingNodeId === node.id ? editRequestNonce : 0}
                                showPanel={dialogNodeId === node.id && !selectionBox}
                                batchCount={batchChildCountById.get(node.id) || 0}
                                batchExpanded={Boolean(node.metadata?.imageBatchExpanded)}
                                batchClosing={Boolean(node.metadata?.batchRootId && collapsingBatchIds.has(node.metadata.batchRootId))}
                                batchOpening={openingBatchIds.has(node.id)}
                                batchRecovering={collapsingBatchIds.has(node.id)}
                                batchMotion={batchMotionById.get(node.id)}
                                showImageInfo={showImageInfo}
                                renderPanel={renderNodePromptPanel}
                                renderNodeContent={renderConfigNodeContent}
                                onMouseDown={handleNodeMouseDown}
                                onHoverStart={handleCanvasNodeHoverStart}
                                onHoverEnd={handleCanvasNodeHoverEnd}
                                onConnectStart={handleConnectStart}
                                onVideoDimensions={isProjectReadonly ? undefined : handleVideoDimensions}
                                onResize={handleNodeResize}
                                onResizeStart={pause}
                                onResizeEnd={handleNodeResizeEnd}
                                onContentChange={handleNodeContentChange}
                                onToggleBatch={toggleBatchExpanded}
                                onSetBatchPrimary={setBatchPrimary}
                                onRetry={handleCanvasNodeRetry}
                                onGenerateImage={handleCanvasNodeGenerateImage}
                                onImageLoaded={acknowledgeCanvasImageRendered}
                                onContextMenu={handleCanvasNodeContextMenu}
                            />
                        );
                    })}

                    {selectionBox ? (
                        <div
                            className="pointer-events-none absolute z-[100] border"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                                borderColor: theme.canvas.selectionStroke,
                                background: theme.canvas.selectionFill,
                            }}
                        />
                    ) : null}
                    {pendingConnectionCreate ? (
                        <CanvasConnectionCreateMenu
                            title={pendingConnectionCreate.connection.sourceNodeIds ? `连接所选 ${pendingConnectionCreate.connection.sourceNodeIds.length} 张图片` : "引用该节点生成"}
                            position={pendingConnectionCreate.position}
                            containerRef={containerRef}
                            getViewport={getLiveViewport}
                            theme={theme}
                            onClose={cancelPendingConnectionCreate}
                            options={[
                                { id: CanvasNodeType.Text, icon: <List className="size-5" />, title: "文本节点", description: "脚本、广告词、品牌文案", onClick: () => createConnectedNode(CanvasNodeType.Text, pendingConnectionCreate) },
                                { id: CanvasNodeType.Image, icon: <ImageIcon className="size-5" />, title: "图片生成", onClick: () => createConnectedNode(CanvasNodeType.Image, pendingConnectionCreate) },
                                { id: CanvasNodeType.Video, icon: <Video className="size-5" />, title: "视频生成", onClick: () => createConnectedNode(CanvasNodeType.Video, pendingConnectionCreate) },
                                { id: CanvasNodeType.Config, icon: <Settings2 className="size-5" />, title: "配置节点", description: "模型、尺寸、数量和输入顺序", onClick: () => createConnectedNode(CanvasNodeType.Config, pendingConnectionCreate) },
                            ]}
                        />
                    ) : null}
                    {isProjectReadonly ? <div className="absolute inset-0 z-[200] cursor-not-allowed" aria-label={projectOccupied ? "当前画布由另一标签页编辑" : "画布暂不可编辑"} onContextMenu={(event) => event.preventDefault()} /> : null}
                </InfiniteCanvas>

                {!isProjectReadonly ? (
                    <CanvasNodeHoverToolbar
                        node={isNodeDragging || nodeImageSettingsOpen ? null : toolbarNode}
                        viewport={viewport}
                        imageReady={Boolean(toolbarNode && canvasImageSource(toolbarNode) && (!toolbarNode.metadata?.mediaId || canvasImageResources.get(toolbarNode.id)?.variant === "original"))}
                        imageError={toolbarNode ? canvasImageErrors.get(toolbarNode.id) : undefined}
                        onKeep={keepNodeToolbar}
                        onLeave={hideNodeToolbar}
                        onEditText={openTextEditor}
                        onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                        onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                        onGenerateImage={generateImageFromTextNode}
                        onUpload={(node) => handleUploadRequest(node.id)}
                        downloadBusy={imageDownloads.busy}
                        onDownload={(node) => void downloadNodeImage(node).catch((error) => message.error(error instanceof Error ? error.message : "下载失败"))}
                        onCrop={(node) => setCropNodeId(node.id)}
                        onTrimVideo={(node) => setVideoTrimNodeId(node.id)}
                        onToggleVideoSound={(node) => {
                            if (!localVideoUploadController.isPending(node.id)) void videoMute.toggle(node);
                        }}
                        videoMuteBusy={Boolean(toolbarNode && videoMute.switching.has(toolbarNode.id))}
                        onViewImage={(node) => setPreviewNodeId(node.id)}
                        onMask={(node) => setMaskNodeId(node.id)}
                        onRetry={handleCanvasNodeRetry}
                        onDelete={(node) => deleteNodes(new Set([node.id]))}
                    />
                ) : null}

                <CanvasToolbar
                    homeLabel={home.label}
                    onHome={returnHome}
                    selectedCount={selectedNodeIds.size}
                    canUndo={canUndo}
                    canRedo={canRedo}
                    backgroundMode={backgroundMode}
                    showImageInfo={showImageInfo}
                    onAddImage={isProjectReadonly ? () => undefined : () => createNode(CanvasNodeType.Image)}
                    onAddVideo={isProjectReadonly ? () => undefined : () => createNode(CanvasNodeType.Video)}
                    onAddText={isProjectReadonly ? () => undefined : () => createNode(CanvasNodeType.Text)}
                    onAddConfig={isProjectReadonly ? () => undefined : () => createNode(CanvasNodeType.Config)}
                    onUndo={isProjectReadonly ? () => undefined : undo}
                    onRedo={isProjectReadonly ? () => undefined : redo}
                    onUpload={isProjectReadonly ? () => undefined : () => handleUploadRequest()}
                    onDelete={isProjectReadonly ? () => undefined : () => deleteNodes(new Set(selectedNodeIds))}
                    onClear={isProjectReadonly ? () => undefined : () => setClearConfirmOpen(true)}
                    onDeselect={deselectCanvas}
                    onBackgroundModeChange={isProjectReadonly ? () => undefined : setBackgroundMode}
                    onShowImageInfoChange={isProjectReadonly ? () => undefined : setShowImageInfo}
                />

                {isMiniMapOpen ? <Minimap nodes={deferredMiniMapNodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}

                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} />

                {contextMenu && !isProjectReadonly ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        onClose={() => setContextMenu(null)}
                        onDuplicate={() => {
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onDelete={() => {
                            deleteNodes(new Set([contextMenu.nodeId]));
                            setContextMenu(null);
                        }}
                        favorite={contextFavorite}
                        downloadCount={contextMenuImageNodes.length}
                        downloadBusy={imageDownloads.busy}
                        onDownloadSelected={() => {
                            void downloadSelectedImages(contextMenuImageNodes);
                            setContextMenu(null);
                        }}
                        videoDownload={contextMenuNodeIds && contextMenuVideoSelection &&
                            contextMenuVideoSelection.targets.length + contextMenuVideoSelection.skipped > 1 ? {
                            count: contextMenuVideoSelection.targets.length,
                            busy: videoBatchDownloads.busy,
                            onSelect: () => {
                                void downloadSelectedVideos(contextMenuNodeIds);
                                setContextMenu(null);
                            },
                        } : undefined}
                    />
                ) : null}

                <div className="pointer-events-none absolute bottom-24 right-4 z-[75] flex w-72 max-w-[calc(100%-2rem)] flex-col gap-2">
                    <DownloadProgress queue={imageDownloads.queue} kind="image" className="pointer-events-auto w-full" />
                    <DownloadProgress queue={videoBatchDownloads.queue} kind="video" className="pointer-events-auto w-full" />
                </div>

                <input ref={imageInputRef} type="file" accept="image/*,video/*" className="hidden" onChange={handleImageInputChange} />

                {maskNode && maskImageSource ? (
                    <CanvasImageMaskDialog
                        image={maskImageSource}
                        initialMask={maskNode.metadata?.sourceNodeId ? undefined : resolveCanvasNodeMask(maskNode, maskResources)}
                        open={Boolean(maskNode)}
                        onClose={() => setMaskNodeId(null)}
                        onSave={(imageMask) => {
                            saveNodeMask(maskNode.id, imageMask);
                            setMaskNodeId(null);
                        }}
                    />
                ) : null}

                {cropNode && cropImageSource ? (
                    <CanvasNodeCropDialog key={cropImageSource} dataUrl={cropImageSource} open onClose={() => setCropNodeId(null)}
                        onConfirm={(crop) => void cropImageNode(cropNode, crop, cropImageSource).catch(() => message.error("图片裁剪失败，请重试"))} />
                ) : null}

                {documentReady && !isProjectReadonly && videoTrimNode?.metadata?.mediaId ? (
                    <CanvasNodeVideoTrimDialog
                        key={`${videoTrimNode.id}:${videoTrimNode.metadata.mediaId}`}
                        mediaId={videoTrimNode.metadata.mediaId}
                        onClose={() => setVideoTrimNodeId(null)}
                        onConfirm={(range, signal) => trimVideoNode(videoTrimNode, range, signal)}
                    />
                ) : null}

                {angleNode && angleImageSource ? (
                    <CanvasNodeAngleDialog dataUrl={angleImageSource} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode, params, angleImageSource)} />
                ) : null}

                <Modal
                    title="图片详情"
                    open={Boolean(previewNode)}
                    centered
                    onCancel={() => setPreviewNodeId(null)}
                    footer={null}
                    width="auto"
                    styles={{ body: { padding: 0, display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "80vh" } }}
                >
                    {previewImageSource ? <img src={previewImageSource} alt={previewNode?.title || "图片"} style={{ maxWidth: "100%", maxHeight: "80vh", objectFit: "contain" }} /> : <span className="p-8 text-sm text-stone-500">正在加载原图…</span>}
                </Modal>

                <Modal
                    title="清空画布？"
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>取消</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                清空
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">这会删除当前画布上的所有节点和连线。</p>
                </Modal>
            </section>
        </main>
        </VideoResourceProvider>
    );
}

function CanvasTopBar({
    title,
    projectId,
    pendingDocument,
    occupied,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    canUndo,
    canRedo,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onImportImage,
    onUndo,
    onRedo,
    actions,
}: {
    title: string;
    projectId: string;
    pendingDocument: boolean;
    occupied: boolean;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    onImportImage: () => void;
    onUndo: () => void;
    onRedo: () => void;
    actions?: ReactNode;
}) {
    return <CanvasEditorTopBar
        actions={actions}
        title={title} titleDraft={titleDraft} editing={isTitleEditing}
        onDraftChange={onTitleDraftChange} onStartEditing={onStartTitleEditing}
        onFinishEditing={onFinishTitleEditing} onCancelEditing={onCancelTitleEditing}
        status={<><CanvasBootstrapFeedback /><CanvasSyncFeedback projectId={projectId} pendingDocument={pendingDocument} occupied={occupied} /></>}
        menu={{ items: [
                                { key: "projects", icon: <Images className="size-4" />, label: "我的画布", onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: "新建画布", onClick: onCreateProject },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除当前画布", onClick: onDeleteProject },
                                { type: "divider" },
                                { key: "import", icon: <Upload className="size-4" />, label: "导入图片", onClick: onImportImage },
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text="撤销" shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text="重做" shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                            ], }}
    />;
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}

function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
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

function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]> = {}) {
    const next = { ...node, metadata: { ...node.metadata, ...(patch || {}) } };
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const size = typeof patch.size === "string" && !node.metadata?.content ? nodeSizeFromRatio(patch.size, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...size, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } } : next;
}
