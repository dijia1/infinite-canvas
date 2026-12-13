"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Empty, Input, Modal, Pagination, Spin } from "antd";

import { clipboardImageFile } from "@/lib/clipboard-image";
import { isEditableTarget } from "@/lib/editable-target";
import {
    createAdminPublicImageFolder,
    deleteAdminPublicImage,
    deleteAdminPublicImageFolder,
    fetchPublicImageAccess,
    fetchPublicImageFolders,
    fetchPublicImages,
    updateAdminPublicImage,
    updateAdminPublicImageFolder,
    uploadAdminPublicImage,
    type PublicImage,
} from "@/services/api/public-images";
import { showMaterialSuccess, useMaterialLibraryActions } from "../hooks/use-material-library-actions";
import { MaterialCard, type MaterialSelection } from "./material-card";
import type { MaterialViewProps } from "./material-drawer";
import { MaterialDrawerToolbar } from "./material-drawer-toolbar";
import { MaterialContextMenu, MaterialFolderBreadcrumbs, MaterialFolderGrid, materialThumbnailGridClass, type MaterialFolder, MaterialMenuItem } from "./material-folder-ui";
import { MaterialBrokenImagePlaceholder, MaterialImagePreviewModal } from "./material-image-preview";
import { PUBLIC_IMAGE_DRAG_TYPE, readImageDropPayload, type PublicImageDropPayload } from "./material-image-drag";
import { useMaterialMediaPreview } from "./use-material-media-preview";
import { usePublicAssetManagementCapability } from "./use-public-asset-management-capability";

const PAGE_SIZE = 24;
type ContextMenu = { x: number; y: number };
type FolderContextMenu = ContextMenu & { folder: MaterialFolder };
type Editor = { kind: "folder" } | { kind: "folderRename"; folder: MaterialFolder } | { kind: "rename"; image: PublicImage };

export function PublicImagePanel({ open, header, footer, thumbnailStage }: MaterialViewProps) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const [keyword, setKeyword] = useState("");
    const deferredKeyword = useDeferredValue(keyword);
    const [page, setPage] = useState(1);
    const [preview, setPreview] = useState<{ title: string; url: string }>();
    const [currentFolderId, setCurrentFolderId] = useState<string>();
    const [contextMenu, setContextMenu] = useState<ContextMenu>();
    const [folderContextMenu, setFolderContextMenu] = useState<FolderContextMenu>();
    const [editor, setEditor] = useState<Editor>();
    const [editorValue, setEditorValue] = useState("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const drawerPointerInsideRef = useRef(false);
    const canManagePublicAssets = usePublicAssetManagementCapability(open);
    const foldersQuery = useQuery({ queryKey: ["public-image-folders"], queryFn: fetchPublicImageFolders, enabled: open, retry: false, staleTime: 30 * 1000 });
    const folders = useMemo<MaterialFolder[]>(() => (foldersQuery.data?.items || []).map((folder) => ({ id: folder.id, name: folder.title, parentId: folder.parentId || undefined })), [foldersQuery.data?.items]);
    const query = useQuery({
        queryKey: ["public-images", deferredKeyword, currentFolderId || "", page],
        queryFn: () => fetchPublicImages({ keyword: deferredKeyword, folderId: currentFolderId || "", page, pageSize: PAGE_SIZE }),
        enabled: open,
        retry: false,
    });
    const images = query.data?.items || [];
    const total = query.data?.total || 0;
    const invalidatePublicLibrary = async () => {
        await Promise.all([queryClient.invalidateQueries({ queryKey: ["public-images"] }), queryClient.invalidateQueries({ queryKey: ["public-image-folders"] }), queryClient.invalidateQueries({ queryKey: ["admin-public-images"] })]);
    };
    const upload = useMutation({
        mutationFn: (file: File) => uploadAdminPublicImage(file, file.name, currentFolderId),
        onSuccess: async () => {
            await invalidatePublicLibrary();
            showMaterialSuccess(message, "公共图片已上传");
        },
        onError: (error) => message.error(error instanceof Error ? error.message : "没有公共素材管理权限"),
    });
    useEffect(() => {
        if (query.data) setPage(value => Math.min(value, Math.max(1, Math.ceil(total / PAGE_SIZE))));
    }, [query.data, total]);
    useEffect(() => {
        setPage(1);
    }, [deferredKeyword, currentFolderId]);
    useEffect(() => {
        if (currentFolderId && !folders.some((folder) => folder.id === currentFolderId)) setCurrentFolderId(undefined);
    }, [currentFolderId, folders]);
    useEffect(() => {
        if (!open || !canManagePublicAssets) return;
        const handlePasteKeyDown = (event: KeyboardEvent) => {
            if (!drawerPointerInsideRef.current || isEditableTarget(event.target)) return;
            if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "v") event.stopImmediatePropagation();
        };
        const handlePaste = (event: ClipboardEvent) => {
            if (!drawerPointerInsideRef.current || isEditableTarget(event.target)) return;
            const file = clipboardImageFile(event.clipboardData?.items || []);
            if (!file || upload.isPending) return;
            event.preventDefault();
            upload.mutate(file);
        };
        window.addEventListener("keydown", handlePasteKeyDown, true);
        window.addEventListener("paste", handlePaste, true);
        return () => {
            window.removeEventListener("keydown", handlePasteKeyDown, true);
            window.removeEventListener("paste", handlePaste, true);
        };
    }, [canManagePublicAssets, open, upload]);

    const submitEditor = async () => {
        if (!editor || !canManagePublicAssets) return;
        const value = editorValue.trim();
        if (!value) {
            message.error("名称不能为空");
            return;
        }
        try {
            if (editor.kind === "folder") await createAdminPublicImageFolder(value, currentFolderId);
            else if (editor.kind === "folderRename") await updateAdminPublicImageFolder(editor.folder.id, value);
            else await updateAdminPublicImage(editor.image.id, { title: value });
            await invalidatePublicLibrary();
            setEditor(undefined);
            showMaterialSuccess(message, editor.kind === "folder" ? "文件夹已创建" : editor.kind === "folderRename" ? "文件夹已重命名" : "图片已重命名");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        }
    };
    const handleFolderDrop = async (folderId: string, event: DragEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (!canManagePublicAssets) return;
        const payload = readImageDropPayload<PublicImageDropPayload>(event.dataTransfer.getData(PUBLIC_IMAGE_DRAG_TYPE));
        if (!payload?.id) return;
        try {
            await updateAdminPublicImage(payload.id, { folderId });
            await invalidatePublicLibrary();
            showMaterialSuccess(message, "图片已移动");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "移动公共图片失败");
        }
    };
    const movePublicImage = async (image: PublicImage, folderId?: string) => {
        if (!canManagePublicAssets) throw new Error("没有公共素材管理权限");
        await updateAdminPublicImage(image.id, { folderId: folderId || "" });
    };
    const deletePublicImage = async (image: PublicImage) => {
        if (!canManagePublicAssets) throw new Error("没有公共素材管理权限");
        await deleteAdminPublicImage(image.id);
    };
    const library = useMaterialLibraryActions({
        scope: JSON.stringify([open, currentFolderId, deferredKeyword, page]),
        items: images, folders, canManage: canManagePublicAssets,
        onRename: image => {
            setEditorValue(image.title);
            setEditor({ kind: "rename", image });
        },
        onMove: movePublicImage,
        onDelete: deletePublicImage,
        onApplied: invalidatePublicLibrary,
    });

    useEffect(() => {
        if (open) return;
        drawerPointerInsideRef.current = false;
        setContextMenu(undefined);
        setFolderContextMenu(undefined);
    }, [open]);

    if (!open) return null;
    return (
        <>
            <div className="flex min-h-0 flex-1 flex-col"
                onPointerEnter={() => { drawerPointerInsideRef.current = true; }}
                onPointerLeave={() => { drawerPointerInsideRef.current = false; }}>
                {header}
                <div className="shrink-0 border-b border-stone-200 px-4 pb-3 dark:border-stone-800">
                    <MaterialDrawerToolbar keyword={keyword} placeholder="搜索当前文件夹" onKeywordChange={setKeyword} onAddImage={canManagePublicAssets ? () => fileInputRef.current?.click() : undefined} isUploading={upload.isPending} />
                </div>
                <div
                    {...library.selection.listProps}
                    className="thin-scrollbar relative min-h-0 flex-1 select-none overflow-y-auto p-4"
                    onContextMenu={(event) => {
                        if (!canManagePublicAssets || (event.target as Element).closest("[data-material-card], [data-folder-id]")) return;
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
                        <MaterialFolderBreadcrumbs folders={folders} currentFolderId={currentFolderId} onNavigate={setCurrentFolderId} />
                        {foldersQuery.isLoading || query.isLoading ? (
                            <div className="flex justify-center py-16">
                                <Spin />
                            </div>
                        ) : (
                            <>
                                <MaterialFolderGrid
                                    folders={folders}
                                    currentFolderId={currentFolderId}
                                    onNavigate={setCurrentFolderId}
                                    onDropImage={(folderId, event) => void handleFolderDrop(folderId, event)}
                                    onFolderContextMenu={(folder, event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        if (!canManagePublicAssets) return;
                                        setContextMenu(undefined);
                                        library.closeMenu();
                                        setFolderContextMenu({ folder, x: event.clientX, y: event.clientY });
                                    }}
                                />
                                {images.length ? (
                                    <div className={`grid gap-2 ${materialThumbnailGridClass(thumbnailStage)}`}>
                                        {images.map((image) => (
                                            <PublicImageCard
                                                key={image.id}
                                                image={image}
                                                selection={library.selection}
                                                canManagePublicAssets={canManagePublicAssets}
                                                onPreview={setPreview}
                                                onContextMenu={event => {
                                                    setContextMenu(undefined);
                                                    setFolderContextMenu(undefined);
                                                    library.openMenu(image, event);
                                                }}
                                            />
                                        ))}
                                    </div>
                                ) : (
                                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query.isError || foldersQuery.isError ? "读取公共素材失败" : "当前文件夹没有图片"} className="py-12" />
                                )}
                                {total > PAGE_SIZE ? (
                                    <div className="flex justify-center">
                                        <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={total} showSizeChanger={false} onChange={setPage} />
                                    </div>
                                ) : null}
                            </>
                        )}
                    </div>
                </div>
                {library.controls}
                {footer}
                {canManagePublicAssets ? (
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (canManagePublicAssets && file && !upload.isPending) upload.mutate(file);
                            event.target.value = "";
                        }}
                    />
                ) : null}
                {canManagePublicAssets ? (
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
                ) : null}
                {canManagePublicAssets ? (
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
                                    if (!folder || !canManagePublicAssets) return;
                                    modal.confirm({
                                        title: "删除文件夹？", content: `确认删除「${folder.name}」？删除后不可恢复。`,
                                        okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
                                        onOk: async () => {
                                            try {
                                                await deleteAdminPublicImageFolder(folder.id);
                                                if (currentFolderId === folder.id) setCurrentFolderId(folder.parentId);
                                                await invalidatePublicLibrary();
                                                showMaterialSuccess(message, "文件夹已删除");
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
                ) : null}
            </div>
            <MaterialImagePreviewModal preview={preview} onClose={() => setPreview(undefined)} />
            <Modal
                open={canManagePublicAssets && Boolean(editor)}
                title={editor?.kind === "folder" ? "新建文件夹" : editor?.kind === "folderRename" ? "重命名文件夹" : "重命名图片"}
                okText="保存"
                cancelText="取消"
                onCancel={() => setEditor(undefined)}
                onOk={() => void submitEditor()}
            >
                <Input
                    autoFocus
                    maxLength={64}
                    value={editorValue}
                    onChange={(event) => setEditorValue(event.target.value)}
                    onPressEnter={() => void submitEditor()}
                    placeholder={editor?.kind === "folder" || editor?.kind === "folderRename" ? "文件夹名称" : "图片名称"}
                />
            </Modal>
        </>
    );
}

function PublicImageCard({
    image,
    canManagePublicAssets,
    onPreview,
    onContextMenu,
    selection,
}: {
    image: PublicImage;
    canManagePublicAssets: boolean;
    onPreview: (preview: { title: string; url: string }) => void;
    onContextMenu: (event: MouseEvent) => void;
    selection: MaterialSelection;
}) {
    const [loadFailed, setLoadFailed] = useState(false);
    const loadAccess = useCallback(async () => await fetchPublicImageAccess(image.id), [image.id]);
    const { ref, url, error, loading, loadOriginal } = useMaterialMediaPreview({ identity: image.id, mediaId: image.mediaId, enabled: true, loadAccess });
    useEffect(() => {
        if (url) setLoadFailed(false);
    }, [url]);
    const previewFailed = loadFailed || Boolean(error);
    return (
        <MaterialCard ref={ref} id={image.id} title={image.title} landscape selection={selection}
            onDragStart={url && !previewFailed ? event => {
                event.dataTransfer.effectAllowed = "copyMove";
                event.dataTransfer.setData(PUBLIC_IMAGE_DRAG_TYPE, JSON.stringify({ id: image.id, mediaId: image.mediaId, title: image.title } satisfies PublicImageDropPayload));
            } : undefined}
            onPreview={() => {
                if (!url || previewFailed) return;
                void loadOriginal()
                    .then((original) => onPreview({ title: image.title, url: original.url }))
                    .catch(() => onPreview({ title: image.title, url }));
            }}
            onContextMenu={onContextMenu}
            hint={url && !previewFailed ? (canManagePublicAssets ? "点击查看，拖入画布使用；右键管理" : "点击查看，拖入画布使用") : previewFailed ? "图片已损坏" : "图片加载中"}
        >
            {previewFailed ? (
                <MaterialBrokenImagePlaceholder />
            ) : url ? (
                <img src={url} alt="" className="size-full object-cover" draggable={false} onError={() => setLoadFailed(true)} />
            ) : (
                <div className={`size-full bg-stone-100 dark:bg-stone-800 ${loading ? "animate-pulse" : ""}`} />
            )}
        </MaterialCard>
    );
}
