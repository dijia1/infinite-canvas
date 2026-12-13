"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Empty, Popover, Progress, Segmented, Spin } from "antd";
import { CircleAlert, Download, Image, Images, LoaderCircle, LocateFixed, Star, Trash2, Upload, Video, X } from "lucide-react";
import { saveAs } from "file-saver";
import { canvasMaterialAccess, canvasMaterialsKey, isCanvasAccessRevoked, removeCanvasMaterial, uploadCanvasMaterial, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";
import { createDownloadQueue } from "@/services/download-queue";
import { readImageDownload } from "@/services/image-download";
import { issueVideoDownload } from "@/services/video-download";
import type { MediaAsset } from "@/stores/use-asset-store";
import { useCanvasMaterialFavorite, useCanvasMaterials } from "../hooks/use-canvas-material-favorite";
import { useMaterialSelection } from "../hooks/use-material-selection";
import { canvasMaterialAsAsset } from "../utils/canvas-materials";
import { useMaterialDownloadStatus } from "../hooks/use-material-download-status";
import { MaterialCard } from "./material-card";
import type { MaterialViewProps } from "./material-drawer";
import { MaterialBatchBar } from "./material-batch-bar";
import { PRIVATE_IMAGE_DRAG_TYPE, PRIVATE_VIDEO_DRAG_TYPE, PUBLIC_IMAGE_DRAG_TYPE } from "./material-image-drag";
import { CanvasMaterialPreview, CanvasMaterialThumbnail } from "./canvas-material-preview";
import { MaterialDrawerToolbar } from "./material-drawer-toolbar";
import { materialThumbnailGridClass } from "./material-folder-ui";

type DownloadTarget = { id: string; filename: string; contentType: string };
export type CanvasMaterialBinding = {
    scope: CanvasScope;
    favoritesVersion?: string;
    canAddFavorite?: boolean;
    referencedIDs: ReadonlySet<string>;
    onLocate: (id: string) => void;
    onDragAsset?: (asset: MediaAsset | null) => void;
    onAccessRevoked?: () => void;
};
const dateLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

export function CanvasMaterialPanel({ scope, open, header, footer, thumbnailStage, favoritesVersion, canAddFavorite, referencedIDs, onLocate, onDragAsset, onAccessRevoked }: CanvasMaterialBinding & MaterialViewProps) {
    const { message, modal } = App.useApp();
    const { ownerUid, projectId } = scope;
    const [category, setCategory] = useState<"upload" | "generated" | "favorites">("upload");
    const showFavorites = Boolean(canAddFavorite || favoritesVersion);
    const currentCategory = category === "favorites" && !showFavorites ? "upload" : category;
    const favoritesOnly = currentCategory === "favorites";
    const [dropping, setDropping] = useState(false);
    const dropDepth = useRef(0);
    const [upload, setUpload] = useState<{ name: string; percent: number }>();
    const [previewId, setPreviewId] = useState<string>();
    const [keyword, setKeyword] = useState("");
    const fileInput = useRef<HTMLInputElement>(null);
    const queryClient = useQueryClient();
    const loadAccess = useCallback((id: string, signal: AbortSignal) => canvasMaterialAccess({ ownerUid, projectId }, id, false, signal), [ownerUid, projectId]);
    const materials = useCanvasMaterials(scope, open, favoritesOnly);
    const { refetch } = materials;
    const favorite = useCanvasMaterialFavorite(scope);
    useEffect(() => {
        if (open && isCanvasAccessRevoked(materials.error)) onAccessRevoked?.();
    }, [materials.error, onAccessRevoked, open]);

    const queue = useMemo(() => createDownloadQueue(async (target: DownloadTarget, signal) => {
        const access = await canvasMaterialAccess({ ownerUid, projectId }, target.id, true, signal, target.filename);
        if (target.contentType.startsWith("video/")) return () => issueVideoDownload(access.url);
        const blob = await readImageDownload({ filename: target.filename, url: access.url }, signal);
        return () => saveAs(blob, target.filename);
    }, "素材下载失败"), [ownerUid, projectId]);
    const query = keyword.trim().toLowerCase();
    const days = useMemo(() => {
        if (!open) return [];
        const groups = new Map<string, { video: CanvasMaterial[]; image: CanvasMaterial[] }>();
        for (const item of materials.data ?? []) {
            if (!favoritesOnly && item.source !== currentCategory) continue;
            if (query && ![item.title, item.filename].some(name => name.toLowerCase().includes(query))) continue;
            const type = item.contentType.startsWith("video/") ? "video" : item.contentType.startsWith("image/") ? "image" : undefined;
            if (!type) continue;
            const date = new Date(item.createdAt);
            const label = Number.isNaN(date.getTime()) ? "日期未知" : dateLabel.format(date);
            const group = groups.get(label) ?? { video: [], image: [] };
            group[type].push(item);
            groups.set(label, group);
        }
        return Array.from(groups, ([label, group]) => ({ label, group }));
    }, [open, currentCategory, favoritesOnly, materials.data, query]);
    const previewItems = useMemo(() => days.flatMap(({ group }) => [...group.video, ...group.image]), [days]);
    const previewIndex = previewId && open ? previewItems.findIndex((item) => item.id === previewId) : -1;
    const previewOpen = previewIndex >= 0;
    const { download, downloading, downloadDetails } = useMaterialDownloadStatus(queue, previewOpen);
    useEffect(() => {
        if (previewId && !previewOpen) setPreviewId(undefined);
    }, [previewId, previewOpen]);
    const selection = useMaterialSelection(JSON.stringify([open, currentCategory, query]), favorite.pendingIds.size ? undefined : previewItems);
    const { selected } = selection;
    const downloadItems = (ids: Iterable<string>) => {
        const available = new Map(materials.data?.map((item) => [item.id, item]));
        const targets: DownloadTarget[] = [];
        let skipped = 0;
        for (const id of ids) {
            const item = available.get(id);
            if (item) targets.push({ id, filename: item.filename || item.title, contentType: item.contentType });
            else skipped++;
        }
        void queue.start(targets, skipped);
    };
    useEffect(() => {
        if (open) return;
        setDropping(false);
        dropDepth.current = 0;
    }, [open]);

    if (!open) return null;

    const handleUpload = async (input: FileList) => {
        const files = Array.from(input).filter(file => file.type.startsWith("image/") || file.type === "video/mp4");
        if (!files.length) return message.warning("只能上传图片或 MP4 视频");
        if (upload) return message.warning("上一批还在上传，请稍后再试");
        setCategory("upload");
        setKeyword("");
        for (const file of files) {
            setUpload({ name: file.name, percent: 0 });
            try {
                await uploadCanvasMaterial(scope, file, (percent) => setUpload({ name: file.name, percent }));
                // The user may have uploaded from Favorites or switched views during the upload.
                void queryClient.invalidateQueries({ queryKey: canvasMaterialsKey(scope), exact: true });
            } catch (error) {
                message.error(error instanceof Error ? error.message : `${file.name} 上传失败`);
            }
        }
        setUpload(undefined);
    };
    // Dropping files anywhere on the drawer uploads them. Thumbnail drags carry
    // no files, so they pass through to the canvas.
    const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
    const dropHandlers = {
        onDragEnter: (event: DragEvent) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            dropDepth.current += 1;
            setDropping(true);
        },
        onDragOver: (event: DragEvent) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = upload ? "none" : "copy";
        },
        onDragLeave: (event: DragEvent) => {
            if (!carriesFiles(event)) return;
            dropDepth.current = Math.max(0, dropDepth.current - 1);
            if (!dropDepth.current) setDropping(false);
        },
        onDrop: (event: DragEvent) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            event.stopPropagation();
            dropDepth.current = 0;
            setDropping(false);
            void handleUpload(event.dataTransfer.files);
        },
    };
    const startDrag = (item: CanvasMaterial, event: DragEvent) => {
        const asset = canvasMaterialAsAsset(item);
        event.dataTransfer.effectAllowed = "copy";
        if (item.publicImageId) {
            event.dataTransfer.setData(PUBLIC_IMAGE_DRAG_TYPE, JSON.stringify({ id: item.publicImageId, mediaId: item.mediaId, title: asset.title }));
        } else {
            onDragAsset?.(asset);
            event.dataTransfer.setData(asset.kind === "video" ? PRIVATE_VIDEO_DRAG_TYPE : PRIVATE_IMAGE_DRAG_TYPE, JSON.stringify({ assetId: asset.id }));
        }
    };
    const previewDownloadStatus = downloading && download ? <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
        <span role="status" aria-label="下载进度" className="flex items-center gap-1.5 text-xs font-normal text-stone-600 tabular-nums dark:text-stone-300">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
            <span>{download.processed}/{download.total}</span>
        </span>
        <Button type="text" size="small" aria-label="取消下载" title="取消下载" icon={<X className="size-3.5" />} onClick={queue.cancel} />
    </div> : download && (download.failed > 0 || download.skipped > 0) ? <Popover placement="bottomRight" trigger="click"
        getPopupContainer={(trigger) => trigger.parentElement ?? trigger}
        content={<div role="status" className="max-h-[30vh] max-w-[min(15rem,65vw)] space-y-2 overflow-y-auto text-xs">{downloadDetails}</div>}>
        <Button type="text" size="small" aria-label="查看下载结果" icon={<CircleAlert className="size-4 text-amber-600 dark:text-amber-400" />} />
    </Popover> : null;

    const chosen = selected.size ? previewItems.filter(item => selected.has(item.id)) : [];
    const favoriteAction = (items: CanvasMaterial[]) => {
        const remove = items.every(item => item.favorited);
        if (!items.length || (!remove && !canAddFavorite)) return;
        return {
            label: remove ? "取消收藏" : "收藏",
            disabled: items.some(item => favorite.pendingIds.has(item.id)),
            onClick: () => {
                for (const item of items) {
                    if (remove || !item.favorited) favorite.change(item, !remove);
                }
            },
        };
    };

    const bulkFavorite = favoriteAction(chosen);
    return <>
        <div className="flex min-h-0 flex-1 flex-col" {...dropHandlers}>
            {header}
            <div className="flex shrink-0 flex-col gap-3 border-b border-stone-200 px-4 pb-3 dark:border-stone-800">
                <Segmented block size="small" aria-label="画布素材分类" value={currentCategory} onChange={setCategory}
                    styles={{ label: { fontSize: 12, lineHeight: "26px" } }}
                    options={[{ label: "素材", value: "upload" }, { label: "成品", value: "generated" }, ...(showFavorites ? [{ label: "收藏", value: "favorites" as const }] : [])]} />
                <MaterialDrawerToolbar keyword={keyword} placeholder="搜索标题或文件名" onKeywordChange={setKeyword}
                    onAddImage={() => fileInput.current?.click()} addLabel="添加画布素材" isUploading={!!upload} />
                <input ref={fileInput} type="file" multiple accept="image/*,video/mp4" className="hidden" onChange={event => {
                    if (event.target.files?.length) void handleUpload(event.target.files);
                    event.target.value = "";
                }} />
            </div>
            {dropping ? <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-blue-500 bg-background/85">
                <span className="flex items-center gap-2 text-sm"><Upload className="size-4" />{upload ? "上一批还在上传" : "松开上传到素材栏"}</span>
            </div> : null}
            {upload ? <div role="status" className="shrink-0 border-b border-stone-200 p-4 text-xs dark:border-stone-800">
                <span className="block truncate">{upload.name}</span><Progress percent={upload.percent} size="small" />
            </div> : null}
            <div {...selection.listProps} className="relative grid min-h-0 flex-1 select-none content-start gap-5 overflow-y-auto p-4">
                {selection.selectionBox}
                {materials.isPending && open ? <div className="text-center"><Spin /></div> : materials.isError && (!materials.data || isCanvasAccessRevoked(materials.error)) ? <div role="alert" className="space-y-2 text-sm">
                    <p>{materials.error.message}</p><Button size="small" onClick={() => void refetch()}>重新加载</Button>
                </div> : !days.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? "没有匹配的素材" : favoritesOnly ? "暂无收藏" : currentCategory === "generated" ? "暂无成品" : "暂无素材"} /> : null}
                {days.map(({ label, group: day }) => {
                    return <section key={label} className="space-y-3">
                        <h3 className="text-sm font-medium">{label}</h3>
                        {(["video", "image"] as const).map((type) => {
                            const group = day[type];
                            if (!group.length) return null;
                            return <div key={type} className="space-y-2">
                                <h4 className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-400">{type === "video" ? <Video className="size-3.5" /> : <Images className="size-3.5" />}{type === "video" ? "视频" : "图片"} · {group.length}</h4>
                                <div className={`grid gap-2 ${materialThumbnailGridClass(thumbnailStage)}`}>
                                    {group.map((item) => {
                                        const filename = item.title || item.filename;
                                        const batch = selected.has(item.id) && chosen.length > 1;
                                        const targets = batch ? chosen : [item];
                                        const star = batch ? bulkFavorite : favoriteAction(targets);
                                        const showStar = item.favorited && !favoritesOnly;
                                        return <Dropdown key={item.id} trigger={["contextMenu"]} menu={{ items: [
                                            { key: "locate", label: "定位到画布", icon: <LocateFixed className="size-4" />, disabled: !referencedIDs.has(item.id), onClick: () => onLocate(item.id) },
                                            // Right-clicking one of several selected items acts on the whole selection.
                                            { key: "download", label: batch ? `下载 ${chosen.length} 项` : "下载", icon: <Download className="size-4" />, disabled: downloading, onClick: () => downloadItems(targets.map(target => target.id)) },
                                            ...(star ? [{
                                                key: "favorite", ...star,
                                                label: batch ? `${star.label} ${chosen.length} 项` : item.favorited ? "取消收藏" : "添加到收藏",
                                                icon: <Star className={item.favorited ? "size-4 fill-current text-amber-300" : "size-4"} />,
                                            }] : []),
                                            ...(item.canRemove ? [{ key: "remove", label: "移除", danger: true, icon: <Trash2 className="size-4" />, onClick: () => modal.confirm({
                                                title: "移除上传登记？", content: filename, okText: "移除", cancelText: "取消",
                                                onOk: async () => {
                                                    try {
                                                        await removeCanvasMaterial(scope, item.registrationMediaId || item.id);
                                                        void refetch();
                                                    } catch (error) {
                                                        message.error(error instanceof Error ? error.message : "移除素材失败");
                                                    }
                                                },
                                            }) }] : []),
                                        ] }}>
                                            <MaterialCard id={item.id} title={filename} selection={selection}
                                                starred={showStar} uploader={item.uploadedByMe ? undefined : item.uploader}
                                                duration={type === "video" ? item.duration : undefined}
                                                onPreview={() => setPreviewId(item.id)}
                                                onDragStart={onDragAsset ? event => startDrag(item, event) : undefined}
                                                onDragEnd={() => onDragAsset?.(null)}>
                                                {type === "video" ? <Video className="size-4 text-stone-400" /> : <Image className="size-4 text-stone-400" />}
                                                <CanvasMaterialThumbnail item={item} />
                                            </MaterialCard>
                                        </Dropdown>;
                                    })}
                                </div>
                            </div>;
                        })}
                    </section>;
                })}
            </div>
            {!previewOpen && downloadDetails ? <div role="status" className="max-h-[30vh] shrink-0 space-y-2 overflow-y-auto border-t border-stone-200 px-4 py-3 text-xs dark:border-stone-800">
                {downloadDetails}
            </div> : null}
            <MaterialBatchBar count={chosen.length} onClear={selection.clear} downloading={downloading}
                onDownload={() => downloadItems(selected)} favorite={bulkFavorite} />
            {footer}
        </div>
        <CanvasMaterialPreview items={previewItems} index={previewIndex} onSelect={setPreviewId} onClose={() => setPreviewId(undefined)}
            scope={JSON.stringify([ownerUid, projectId, "materials"])} loadAccess={loadAccess}
            onDownload={downloadItems} downloading={downloading} downloadStatus={previewDownloadStatus} />
    </>;
}
