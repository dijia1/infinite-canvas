"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { App, Empty, Input, Modal, Pagination } from "antd";
import { Folder } from "lucide-react";

import { clipboardImageFile } from "@/lib/clipboard-image";
import { isEditableTarget } from "@/lib/editable-target";
import { deleteUserImage, uploadUserImage } from "@/services/api/image";
import { fetchPublicImageAccess } from "@/services/api/public-images";
import { createPrivateFolder, deletePrivateFolder, renamePrivateFolder, updatePrivateImage } from "@/services/api/private-images";
import { deleteStoredImages, getImageBlob, getRemoteImageAccess, imageThumbnailStorageKey, promoteImageStorageKey, uploadImage, type UploadedImage } from "@/services/image-storage";
import { type Asset, type ImageAsset, type MediaAsset, type PrivateAssetFolder, useAssetStore } from "@/stores/use-asset-store";
import { uploadVideoMedia } from "@/services/api/video-media";
import { MaterialVideoCard, type MaterialVideoPreview } from "./material-video-card";
import { MaterialCard, type MaterialSelection } from "./material-card";
import { isSelectableMaterial, useMaterialLibraryActions } from "../hooks/use-material-library-actions";
import { MaterialDrawer } from "./material-drawer";
import { MaterialDrawerToolbar, MaterialThumbnailControl } from "./material-drawer-toolbar";
import { DEFAULT_MATERIAL_THUMBNAIL_STAGE, MaterialContextMenu, MaterialFolderBreadcrumbs, MaterialFolderTree, materialThumbnailGridClass, MaterialMenuItem } from "./material-folder-ui";
import { MaterialBrokenImagePlaceholder, MaterialImagePreviewModal, MaterialVideoPreviewModal } from "./material-image-preview";
import { PRIVATE_IMAGE_DRAG_TYPE, PRIVATE_VIDEO_DRAG_TYPE, readImageDropPayload, type PrivateImageDropPayload } from "./material-image-drag";
import { useMaterialMediaPreview } from "./use-material-media-preview";

const PAGE_SIZE = 24;
type PrivateMediaSource = "upload" | "generated_image" | "generated_video" | "shared";
const PRIVATE_SYSTEM_FOLDERS: Array<{ source: PrivateMediaSource; title: string }> = [
    { source: "upload", title: "我的上传" },
    { source: "generated_image", title: "AI 生成图片" },
    { source: "generated_video", title: "AI 生成视频" },
    { source: "shared", title: "来自分享" },
];
type ContextMenu = { x: number; y: number };
type FolderContextMenu = ContextMenu & { folder: PrivateAssetFolder };
type Editor = { kind: "folder" } | { kind: "folderRename"; folder: PrivateAssetFolder } | { kind: "rename"; asset: MediaAsset };

export function MyAssetsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { message, modal } = App.useApp();
    const assets = useAssetStore((state) => state.assets);
    const folders = useAssetStore((state) => state.folders);
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const moveAsset = useAssetStore((state) => state.moveAsset);
    const renameMediaAsset = useAssetStore((state) => state.renameMediaAsset);
    const removeAssets = useAssetStore((state) => state.removeAssets);
    const refreshFromServer = useAssetStore((state) => state.refreshFromServer);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const drawerPointerInsideRef = useRef(false);
    const [isUploading, setIsUploading] = useState(false);
    const [keyword, setKeyword] = useState("");
    const [page, setPage] = useState(1);
    const [preview, setPreview] = useState<{ title: string; url: string }>();
    const [videoPreview, setVideoPreview] = useState<MaterialVideoPreview>();
    const [thumbnailStage, setThumbnailStage] = useState(DEFAULT_MATERIAL_THUMBNAIL_STAGE);
    const [currentFolderId, setCurrentFolderId] = useState<string>();
    const [currentSystemSource, setCurrentSystemSource] = useState<PrivateMediaSource>();
    const [contextMenu, setContextMenu] = useState<ContextMenu>();
    const [folderContextMenu, setFolderContextMenu] = useState<FolderContextMenu>();
    const [editor, setEditor] = useState<Editor>();
    const [editorValue, setEditorValue] = useState("");

    useEffect(() => {
        if (currentFolderId && !folders.some((folder) => folder.id === currentFolderId)) setCurrentFolderId(undefined);
    }, [currentFolderId, folders]);

    useEffect(() => {
        if (open) void refreshFromServer().catch(error => message.error(error instanceof Error ? error.message : "素材加载失败"));
    }, [open, refreshFromServer, message]);

    const uploadStoredImage = useCallback(
        async (assetId: string, image: UploadedImage, file: File) => {
            const remote = await uploadUserImage(file, "library");
            const assetExists = () => useAssetStore.getState().assets.some((asset) => asset.id === assetId);
            if (!assetExists()) {
                await deleteUserImage(remote.mediaId);
                return false;
            }
            let persisted: UploadedImage;
            try {
                persisted = await promoteImageStorageKey(image, remote.mediaId);
            } catch (error) {
                if (!assetExists()) {
                    await deleteUserImage(remote.mediaId);
                    return false;
                }
                throw error;
            }
            if (!assetExists()) {
                try {
                    await deleteUserImage(remote.mediaId);
                } finally {
                    await deleteStoredImages([persisted.storageKey]);
                }
                return false;
            }
            updateAsset(assetId, {
                coverUrl: persisted.url,
                data: { dataUrl: persisted.url, storageKey: persisted.storageKey, width: persisted.width, height: persisted.height, bytes: persisted.bytes, mimeType: persisted.mimeType },
                metadata: { mediaId: remote.mediaId, mediaSource: "upload", uploadState: "uploaded" },
            });
            const asset = useAssetStore.getState().assets.find((item) => item.id === assetId);
            if (asset?.kind === "image") {
                await updatePrivateImage(remote.mediaId, { title: asset.title, ...(asset.folderId ? { folderId: asset.folderId } : {}) });
            }
            return true;
        },
        [updateAsset],
    );

    const updateRemoteAsset = useCallback(async (target: MediaAsset, patch: { title?: string; folderId?: string }) => {
        const asset = currentMaterial(target.id);
        const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
        if (!mediaId) return;
        await updatePrivateImage(mediaId, patch);
    }, []);

    const moveImageToFolder = async (asset: MediaAsset, folderId?: string) => {
        await updateRemoteAsset(asset, { folderId: folderId || "" });
        moveAsset(asset.id, folderId);
    };
    const saveImage = useCallback(
        async (file: File, source: string, folderId?: string) => {
            if (isUploading) return;
            setIsUploading(true);
            let assetId: string | undefined;
            try {
                const image = await uploadImage(file);
                assetId = addAsset({
                    kind: "image",
                    title: imageTitle(file.name),
                    coverUrl: image.url,
                    tags: [],
                    source,
                    folderId,
                    data: { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType },
                    metadata: { mediaSource: "upload", uploadState: "pending" },
                });
                if (await uploadStoredImage(assetId, image, file)) message.success("图片已加入我的素材");
            } catch (error) {
                if (assetId) updateAsset(assetId, { metadata: { uploadState: "failed", uploadError: uploadErrorMessage(error) } });
                message.error(error instanceof Error ? error.message : `${source === "剪贴板" ? "粘贴" : "上传"}图片失败`);
            } finally {
                setIsUploading(false);
            }
        },
        [addAsset, isUploading, message, updateAsset, uploadStoredImage],
    );

    const saveVideo = async (file: File) => {
        if (isUploading) return;
        setIsUploading(true);
        try {
            const remote = await uploadVideoMedia(file, { intent: "library" });
            if (currentFolderId) await updatePrivateImage(remote.mediaId, { folderId: currentFolderId });
            await refreshFromServer();
            message.success("视频已加入我的素材");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "视频上传失败");
        } finally {
            setIsUploading(false);
        }
    };

    const retryImage = useCallback(
        async (asset: ImageAsset) => {
            if (isUploading || !asset.data.storageKey) return;
            const blob = await getImageBlob(asset.data.storageKey);
            if (!blob) {
                message.error("本地图片缓存不存在，无法重试上传");
                return;
            }
            const file = new File([blob], asset.title || "image.png", { type: asset.data.mimeType || blob.type || "image/png" });
            setIsUploading(true);
            updateAsset(asset.id, { metadata: { uploadState: "pending" } });
            try {
                if (await uploadStoredImage(asset.id, { url: asset.coverUrl || asset.data.dataUrl, storageKey: asset.data.storageKey, width: asset.data.width, height: asset.data.height, bytes: asset.data.bytes, mimeType: asset.data.mimeType }, file)) {
                    message.success("图片上传成功");
                }
            } catch (error) {
                updateAsset(asset.id, { metadata: { uploadState: "failed", uploadError: uploadErrorMessage(error) } });
                message.error(error instanceof Error ? error.message : "图片上传失败");
            } finally {
                setIsUploading(false);
            }
        },
        [isUploading, message, updateAsset, uploadStoredImage],
    );

    const deleteImage = async (target: MediaAsset) => {
        const asset = currentMaterial(target.id);
        const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
        const publicImageId = asset.metadata?.publicImageId;
        if (mediaId && !publicImageId) await deleteUserImage(mediaId);
    };

    const filtered = useMemo(() => filterPrivateMaterials(assets, currentSystemSource, currentFolderId, keyword), [assets, currentSystemSource, currentFolderId, keyword]);
    const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);
    useEffect(() => {
        setPage(value => Math.min(value, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))));
    }, [filtered.length]);
    const library = useMaterialLibraryActions({
        scope: JSON.stringify([open, currentSystemSource, currentFolderId, keyword, page]),
        items: visible, folders, canManage: true,
        onRename: asset => {
            setEditorValue(asset.title);
            setEditor({ kind: "rename", asset });
        },
        onMove: moveImageToFolder,
        onDelete: deleteImage,
        onApplied: async (action, succeeded) => {
            if (action !== "delete") return;
            const keys: string[] = [];
            for (const asset of useAssetStore.getState().assets) {
                if (!succeeded.has(asset.id) || asset.kind === "text" || asset.metadata?.publicImageId) continue;
                if (asset.data.storageKey) keys.push(asset.data.storageKey);
                if (typeof asset.metadata?.mediaId === "string") keys.push(imageThumbnailStorageKey(asset.metadata.mediaId));
            }
            removeAssets(succeeded);
            await deleteStoredImages(keys).catch(() => message.warning("素材已删除，本地缓存清理失败"));
        },
    });
    const navigate = (folderId?: string) => {
        setPage(1);
        setCurrentSystemSource(undefined);
        setCurrentFolderId(folderId);
    };

    useEffect(() => {
        if (!open) return;
        const handlePasteKeyDown = (event: KeyboardEvent) => {
            if (!drawerPointerInsideRef.current || isEditableTarget(event.target)) return;
            if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "v") event.stopImmediatePropagation();
        };
        const handlePaste = (event: ClipboardEvent) => {
            if (!drawerPointerInsideRef.current || isEditableTarget(event.target)) return;
            const file = clipboardImageFile(event.clipboardData?.items || []);
            if (!file) return;
            event.preventDefault();
            void saveImage(file, "剪贴板", currentFolderId);
        };
        window.addEventListener("keydown", handlePasteKeyDown, true);
        window.addEventListener("paste", handlePaste, true);
        return () => {
            window.removeEventListener("keydown", handlePasteKeyDown, true);
            window.removeEventListener("paste", handlePaste, true);
        };
    }, [currentFolderId, open, saveImage]);

    const submitEditor = async () => {
        const value = editorValue.trim();
        if (!value) {
            message.error("名称不能为空");
            return;
        }
        try {
            if (editor?.kind === "folder") {
                await createPrivateFolder({ title: value, parentId: currentFolderId });
                await refreshFromServer();
                message.success("文件夹已创建");
            } else if (editor?.kind === "folderRename") {
                await renamePrivateFolder(editor.folder.id, value);
                await refreshFromServer();
                message.success("文件夹已重命名");
            } else if (editor?.kind === "rename") {
                await updateRemoteAsset(editor.asset, { title: value });
                renameMediaAsset(editor.asset.id, value);
                message.success("素材已重命名");
            }
            setEditor(undefined);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        }
    };
    const handleFolderDrop = async (folderId: string, event: DragEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const payload = readImageDropPayload<PrivateImageDropPayload>(event.dataTransfer.getData(PRIVATE_IMAGE_DRAG_TYPE) || event.dataTransfer.getData(PRIVATE_VIDEO_DRAG_TYPE));
        if (!payload?.assetId) return;
        const asset = useAssetStore.getState().assets.find((item): item is MediaAsset => item.id === payload.assetId && item.kind !== "text");
        if (!asset) return;
        try {
            await moveImageToFolder(asset, folderId);
            message.success("素材已移动");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "移动素材失败");
        }
    };

    return (
        <>
            <MaterialDrawer
                open={open}
                title="我的素材"
                closeLabel="关闭我的素材"
                onClose={onClose}
                onPointerEnter={() => {
                    drawerPointerInsideRef.current = true;
                }}
                onPointerLeave={() => {
                    drawerPointerInsideRef.current = false;
                }}
            >
                <div
                    {...library.selection.listProps}
                    className="thin-scrollbar relative min-h-0 flex-1 select-none overflow-y-auto p-4"
                    onContextMenu={(event) => {
                        if ((event.target as Element).closest("[data-material-card], [data-folder-id], [data-system-folder]")) return;
                        event.preventDefault();
                        library.closeMenu();
                        setFolderContextMenu(undefined);
                        setContextMenu({ x: event.clientX, y: event.clientY });
                    }}
                    onClick={() => {
                        setContextMenu(undefined);
                        setFolderContextMenu(undefined);
                        library.closeMenu();
                    }}
                >
                    {library.selection.selectionBox}
                    <div className="space-y-4">
                        <MaterialDrawerToolbar keyword={keyword} placeholder="搜索当前素材范围"
                            onKeywordChange={value => { setPage(1); setKeyword(value); }}
                            onAddImage={() => fileInputRef.current?.click()} addLabel="添加素材" isUploading={isUploading} />
                        <PrivateSystemFolderTree currentSource={currentSystemSource} onNavigate={source => {
                            setPage(1);
                            setCurrentFolderId(undefined);
                            setCurrentSystemSource(source);
                        }} />
                        <MaterialFolderBreadcrumbs folders={folders} currentFolderId={currentFolderId} onNavigate={navigate} />
                        <MaterialFolderTree folders={folders} currentFolderId={currentFolderId} onNavigate={navigate}
                            onDropImage={(folderId, event) => void handleFolderDrop(folderId, event)}
                            onFolderContextMenu={(folder, event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                setContextMenu(undefined);
                                library.closeMenu();
                                setFolderContextMenu({ folder, x: event.clientX, y: event.clientY });
                            }} />
                        {visible.length ? (
                            <div className={`grid gap-2 ${materialThumbnailGridClass(thumbnailStage)}`}>
                                {visible.map(asset => {
                                    const props = {
                                        selection: isSelectableMaterial(asset) ? library.selection : undefined,
                                        onContextMenu: (event: MouseEvent) => {
                                            setContextMenu(undefined);
                                            setFolderContextMenu(undefined);
                                            library.openMenu(asset, event);
                                        },
                                    };
                                    return asset.kind === "video"
                                        ? <MaterialVideoCard key={asset.id} asset={asset} onPreview={setVideoPreview} {...props} />
                                        : <PickerCard key={asset.id} asset={asset} onRetry={retryImage} onPreview={setPreview} {...props} />;
                                })}
                            </div>
                        ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前分类或文件夹没有素材" className="py-12" />}
                        {filtered.length > PAGE_SIZE && <div className="flex justify-center">
                            <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={setPage} showSizeChanger={false} />
                        </div>}
                    </div>
                </div>
                {library.controls}
                <MaterialThumbnailControl thumbnailStage={thumbnailStage} onThumbnailStageChange={setThumbnailStage} />
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,video/mp4"
                    className="hidden"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void (file.type.startsWith("video/") ? saveVideo(file) : saveImage(file, "本地上传", currentFolderId));
                        event.target.value = "";
                    }}
                />
                <MaterialContextMenu position={contextMenu}>
                    <MaterialMenuItem
                        onClick={() => {
                            setContextMenu(undefined);
                            setEditorValue("");
                            setEditor({ kind: "folder" });
                        }}
                    >
                        新建文件夹
                    </MaterialMenuItem>
                </MaterialContextMenu>
                <MaterialContextMenu position={folderContextMenu}>
                    <>
                        <MaterialMenuItem
                            onClick={() => {
                                if (folderContextMenu) {
                                    setEditorValue(folderContextMenu.folder.name);
                                    setEditor({ kind: "folderRename", folder: folderContextMenu.folder });
                                }
                                setFolderContextMenu(undefined);
                            }}
                        >
                            重命名文件夹
                        </MaterialMenuItem>
                        <MaterialMenuItem danger
                            onClick={() => {
                                const folder = folderContextMenu?.folder;
                                setFolderContextMenu(undefined);
                                if (!folder) return;
                                modal.confirm({
                                    title: "删除文件夹？", content: `确认删除「${folder.name}」？删除后不可恢复。`,
                                    okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
                                    onOk: async () => {
                                        try {
                                            await deletePrivateFolder(folder.id);
                                            await refreshFromServer();
                                            if (currentFolderId === folder.id) setCurrentFolderId(folder.parentId);
                                            message.success("文件夹已删除");
                                        } catch (error) {
                                            message.error(error instanceof Error ? error.message : "删除文件夹失败");
                                        }
                                    },
                                });
                            }}
                        >
                            删除文件夹
                        </MaterialMenuItem>
                    </>
                </MaterialContextMenu>
            </MaterialDrawer>
            <MaterialVideoPreviewModal preview={videoPreview} onClose={() => setVideoPreview(undefined)} />
            <MaterialImagePreviewModal preview={preview} onClose={() => setPreview(undefined)} />
            <Modal
                open={Boolean(editor)}
                title={editor?.kind === "folder" ? "新建文件夹" : editor?.kind === "folderRename" ? "重命名文件夹" : "重命名素材"}
                okText="保存"
                cancelText="取消"
                onCancel={() => setEditor(undefined)}
                onOk={submitEditor}
            >
                <Input
                    autoFocus
                    maxLength={64}
                    value={editorValue}
                    onChange={(event) => setEditorValue(event.target.value)}
                    onPressEnter={() => void submitEditor()}
                    placeholder={editor?.kind === "folder" || editor?.kind === "folderRename" ? "文件夹名称" : "素材名称"}
                />
            </Modal>
        </>
    );
}

// An upload can finish while a rename, move or delete dialog is open.
function currentMaterial(id: string) {
    const asset = useAssetStore.getState().assets.find((item): item is MediaAsset => item.id === id && item.kind !== "text");
    if (!asset) throw new Error("素材不存在，请刷新后重试");
    return asset;
}

function filterPrivateMaterials(assets: Asset[], currentSystemSource: PrivateMediaSource | undefined, currentFolderId: string | undefined, keyword: string) {
    const query = keyword.trim().toLowerCase();
    return assets
        .filter((asset): asset is MediaAsset => asset.kind !== "text")
        .filter((asset) => {
            if (currentSystemSource) return privateMediaSource(asset) === currentSystemSource;
            if (currentFolderId) return asset.folderId === currentFolderId;
            return !asset.folderId && privateMediaSource(asset) !== "shared";
        })
        .filter((asset) => !query || [asset.title, ...(asset.tags || [])].join(" ").toLowerCase().includes(query));
}

function privateMediaSource(asset: MediaAsset): PrivateMediaSource {
    if (asset.metadata?.receivedFromShare === true) return "shared";
    const source = asset.metadata?.mediaSource;
    return source === "generated" ? asset.kind === "video" ? "generated_video" : "generated_image" : "upload";
}

function PrivateSystemFolderTree({ currentSource, onNavigate }: { currentSource?: PrivateMediaSource; onNavigate: (source?: PrivateMediaSource) => void }) {
    return (
        <div className="space-y-0.5" aria-label="我的素材系统分类">
            {PRIVATE_SYSTEM_FOLDERS.map((folder) => (
                <button
                    key={folder.source}
                    type="button"
                    data-system-folder={folder.source}
                    aria-current={currentSource === folder.source ? "page" : undefined}
                    className={`flex min-h-9 w-full items-center rounded-md px-2 text-left text-sm transition hover:bg-stone-100 dark:hover:bg-stone-800 ${currentSource === folder.source ? "bg-stone-100 text-stone-950 dark:bg-stone-800 dark:text-stone-50" : "text-stone-700 dark:text-stone-200"}`}
                    onClick={() => onNavigate(currentSource === folder.source ? undefined : folder.source)}
                    onContextMenu={(event) => event.preventDefault()}
                >
                    <Folder className="mr-2 size-4 shrink-0 text-stone-400" aria-hidden />
                    <span className="truncate">{folder.title}</span>
                </button>
            ))}
        </div>
    );
}

function imageTitle(filename: string) {
    return filename.replace(/\.[^.]+$/, "") || "剪贴板图片";
}
function uploadErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "上传图片失败";
}

function formatMaterialPreviewError(error: unknown) {
    const message = error instanceof Error ? error.message.trim() : "未知错误";
    const safeMessage = message
        .replace(/https?:\/\/\S+/gi, "远端地址")
        .replace(/\s+/g, " ")
        .slice(0, 120);
    return `缩略图加载失败：${safeMessage || "未知错误"}`;
}

function PickerCard({
    asset,
    onRetry,
    onPreview,
    onContextMenu,
    selection,
}: {
    asset: ImageAsset;
    onRetry: (asset: ImageAsset) => void;
    onPreview: (preview: { title: string; url: string }) => void;
    onContextMenu: (event: MouseEvent) => void;
    selection?: MaterialSelection;
}) {
    const cover = asset.coverUrl || asset.data.dataUrl;
    const uploadState = asset.metadata?.uploadState;
    const failed = uploadState === "failed";
    const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
    const publicImageId = typeof asset.metadata?.publicImageId === "string" ? asset.metadata.publicImageId : "";
    const [loadFailed, setLoadFailed] = useState(false);
    const loadAccess = useCallback(async () => (publicImageId ? await fetchPublicImageAccess(publicImageId) : await getRemoteImageAccess(mediaId)), [mediaId, publicImageId]);
    const shouldLoadPreview = Boolean(mediaId) && uploadState !== "pending" && !failed;
    const { ref, url: previewURL, error: previewLoadError, loading, loadOriginal } = useMaterialMediaPreview({
        identity: asset.id,
        mediaId,
        enabled: shouldLoadPreview,
        fallback: cover,
        loadAccess,
    });
    useEffect(() => {
        if (previewURL) setLoadFailed(false);
    }, [previewURL]);
    const previewError = previewLoadError ? formatMaterialPreviewError(previewLoadError) : "";
    const preview = loadFailed ? "" : previewURL;
    return (
        <MaterialCard id={asset.id} title={asset.title} ref={ref} landscape selection={selection} onContextMenu={onContextMenu}
            hint={previewError || (preview ? "点击查看，拖入画布使用；右键管理" : "图片已损坏，可删除")}
            retry={failed ? { label: "重新上传图片", hint: typeof asset.metadata?.uploadError === "string" ? asset.metadata.uploadError : "上传失败，点击重试", run: () => onRetry(asset) } : undefined}
            onDragStart={preview ? event => {
                event.dataTransfer.effectAllowed = "copyMove";
                event.dataTransfer.setData(PRIVATE_IMAGE_DRAG_TYPE, JSON.stringify({ assetId: asset.id } satisfies PrivateImageDropPayload));
            } : undefined}
            onPreview={() => {
                if (!preview) return;
                if (!mediaId) {
                    onPreview({ title: asset.title, url: preview });
                    return;
                }
                void loadOriginal()
                    .then((image) => onPreview({ title: asset.title, url: image.url }))
                    .catch(() => onPreview({ title: asset.title, url: preview }));
            }}
        >
            {preview ? <img src={preview} alt="" draggable={false} className="size-full object-cover" onError={() => setLoadFailed(true)} /> : loading ? <div className="size-full animate-pulse bg-stone-100 dark:bg-stone-800" /> : <MaterialBrokenImagePlaceholder />}
            {uploadState === "pending" ? <div className="absolute inset-0 animate-pulse bg-black/15" aria-label="图片上传中" /> : null}
            {previewError ? (
                <div className="absolute inset-x-0 bottom-0 truncate bg-amber-100/95 px-1.5 py-1 text-[10px] leading-3 text-amber-950 dark:bg-amber-950/95 dark:text-amber-100" aria-label="缩略图加载失败" title={previewError}>
                    {previewError}
                </div>
            ) : null}
        </MaterialCard>
    );
}
