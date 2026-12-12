"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type PointerEvent } from "react";
import { App, Button, Dropdown, Empty, Popover, Progress, Segmented, Spin } from "antd";
import { Check, CircleAlert, Download, Image, Images, LoaderCircle, LocateFixed, Star, Trash2, Upload, Video, X } from "lucide-react";
import { saveAs } from "file-saver";
import { canvasThemes } from "@/lib/canvas-theme";
import { canvasMaterialAccess, isCanvasAccessRevoked, removeCanvasMaterial, uploadCanvasMaterial, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";
import { createDownloadQueue } from "@/services/download-queue";
import { readImageDownload } from "@/services/image-download";
import { issueVideoDownload } from "@/services/video-download";
import type { MediaAsset } from "@/stores/use-asset-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasMaterialFavorite, useCanvasMaterials } from "../hooks/use-canvas-material-favorite";
import { canvasMaterialAsAsset } from "../utils/canvas-materials";
import { MaterialDrawer } from "./material-drawer";
import { PRIVATE_IMAGE_DRAG_TYPE, PRIVATE_VIDEO_DRAG_TYPE, PUBLIC_IMAGE_DRAG_TYPE } from "./material-image-drag";
import { CanvasMaterialPreview, CanvasMaterialThumbnail } from "./canvas-material-preview";
import { MaterialThumbnailControl } from "./material-drawer-toolbar";
import { DEFAULT_MATERIAL_THUMBNAIL_STAGE, materialThumbnailGridClass } from "./material-folder-ui";

type DownloadTarget = { id: string; filename: string; contentType: string };
type PanelProps = {
    scope: CanvasScope;
    open: boolean;
    onClose: () => void;
    favoritesVersion?: string;
    canAddFavorite?: boolean;
    referencedIDs: ReadonlySet<string>;
    onLocate: (id: string) => void;
    onDragAsset?: (asset: MediaAsset | null) => void;
    onAccessRevoked?: () => void;
};
const dateLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

function formatMaterialDuration(seconds: number) {
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function CanvasMaterialPanel({ scope, open, onClose, favoritesVersion, canAddFavorite, referencedIDs, onLocate, onDragAsset, onAccessRevoked }: PanelProps) {
    const { message, modal } = App.useApp();
    const { selectionStroke, selectionFill } = canvasThemes[useThemeStore((state) => state.theme)].canvas;
    const { ownerUid, projectId } = scope;
    const list = useRef<HTMLDivElement>(null);
    const [category, setCategory] = useState<"upload" | "generated" | "favorites">("upload");
    const showFavorites = Boolean(canAddFavorite || favoritesVersion);
    const currentCategory = category === "favorites" && !showFavorites ? "upload" : category;
    const favoritesOnly = currentCategory === "favorites";
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [box, setBox] = useState<{ left: number; top: number; width: number; height: number }>();
    const boxDrag = useRef<{ x: number; y: number; base: Set<string>; moved: boolean } | null>(null);
    const [dropping, setDropping] = useState(false);
    const dropDepth = useRef(0);
    const [upload, setUpload] = useState<{ name: string; percent: number }>();
    const [previewId, setPreviewId] = useState<string>();
    const [thumbnailStage, setThumbnailStage] = useState(DEFAULT_MATERIAL_THUMBNAIL_STAGE);
    const loadAccess = useCallback((id: string, signal: AbortSignal) => canvasMaterialAccess({ ownerUid, projectId }, id, false, signal), [ownerUid, projectId]);
    const materials = useCanvasMaterials(scope, open, favoritesOnly);
    const { refetch } = materials;
    const favorite = useCanvasMaterialFavorite(scope);
    useEffect(() => {
        if (open && isCanvasAccessRevoked(materials.error)) onAccessRevoked?.();
    }, [materials.error, onAccessRevoked, open]);
    useEffect(() => {
        if (!materials.data || favorite.pendingIds.size) return;
        const available = new Set(materials.data.map((item) => item.id));
        setSelected((previous) => {
            const next = new Set([...previous].filter((id) => available.has(id)));
            return next.size === previous.size ? previous : next;
        });
    }, [materials.data, favorite.pendingIds.size]);

    const queue = useMemo(() => createDownloadQueue(async (target: DownloadTarget, signal) => {
        const access = await canvasMaterialAccess({ ownerUid, projectId }, target.id, true, signal, target.filename);
        if (target.contentType.startsWith("video/")) return () => issueVideoDownload(access.url);
        const blob = await readImageDownload({ filename: target.filename, url: access.url }, signal);
        return () => saveAs(blob, target.filename);
    }, "素材下载失败"), [ownerUid, projectId]);
    const download = useSyncExternalStore(queue.subscribe, queue.getSnapshot, () => null);
    const downloading = download?.phase === "reading" || download?.phase === "waiting";
    useEffect(() => () => queue.cancel(), [queue]);

    const days = useMemo(() => {
        const groups = new Map<string, { video: CanvasMaterial[]; image: CanvasMaterial[] }>();
        for (const item of materials.data ?? []) {
            if (!favoritesOnly && item.source !== currentCategory) continue;
            const type = item.contentType.startsWith("video/") ? "video" : item.contentType.startsWith("image/") ? "image" : undefined;
            if (!type) continue;
            const date = new Date(item.createdAt);
            const label = Number.isNaN(date.getTime()) ? "日期未知" : dateLabel.format(date);
            const group = groups.get(label) ?? { video: [], image: [] };
            group[type].push(item);
            groups.set(label, group);
        }
        return Array.from(groups, ([label, group]) => ({ label, group }));
    }, [currentCategory, favoritesOnly, materials.data]);
    const previewItems = useMemo(() => days.flatMap(({ group }) => [...group.video, ...group.image]), [days]);
    const previewIndex = previewId && open ? previewItems.findIndex((item) => item.id === previewId) : -1;
    const previewOpen = previewIndex >= 0;
    const autoDismissDownload = download && !download.failed && !download.skipped
        && (download.phase === "completed" || (previewOpen && download.phase === "cancelled"));
    useEffect(() => {
        if (previewId && !previewOpen) setPreviewId(undefined);
    }, [previewId, previewOpen]);
    useEffect(() => {
        if (autoDismissDownload) queue.dismiss();
    }, [autoDismissDownload, queue]);

    const selectItem = (id: string, checked: boolean) => setSelected((previous) => {
        const next = new Set(previous);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
    });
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
    const handleUpload = async (files: File[]) => {
        for (const file of files) {
            setUpload({ name: file.name, percent: 0 });
            try {
                await uploadCanvasMaterial(scope, file, (percent) => setUpload({ name: file.name, percent }));
                void refetch();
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
            const files = Array.from(event.dataTransfer.files).filter((file) => file.type.startsWith("image/") || file.type === "video/mp4");
            if (!files.length) {
                message.warning("只能上传图片或 MP4 视频");
                return;
            }
            if (upload) {
                message.warning("上一批还在上传，请稍后再拖入");
                return;
            }
            setCategory("upload");
            void handleUpload(files);
        },
    };
    // Box selection starts on empty space. Holding Ctrl or Command adds to the
    // current selection; a plain click on empty space clears it.
    const beginBox = (event: PointerEvent<HTMLDivElement>) => {
        const { currentTarget, target } = event;
        // Dropdowns render in a portal, but React still bubbles their pointer events here.
        if (event.button !== 0 || !(target instanceof Element) || !currentTarget.contains(target) || target.closest("[data-material-card], button, a")) return;
        boxDrag.current = { x: event.clientX, y: event.clientY, base: event.metaKey || event.ctrlKey ? new Set(selected) : new Set(), moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveBox = (event: PointerEvent<HTMLDivElement>) => {
        const drag = boxDrag.current;
        const host = list.current;
        if (!drag || !host) return;
        const left = Math.min(drag.x, event.clientX), right = Math.max(drag.x, event.clientX);
        const top = Math.min(drag.y, event.clientY), bottom = Math.max(drag.y, event.clientY);
        if (!drag.moved && right - left < 4 && bottom - top < 4) return;
        drag.moved = true;
        const bounds = host.getBoundingClientRect();
        setBox({ left: left - bounds.left + host.scrollLeft, top: top - bounds.top + host.scrollTop, width: right - left, height: bottom - top });
        const next = new Set(drag.base);
        for (const card of host.querySelectorAll<HTMLElement>("[data-material-card]")) {
            const rect = card.getBoundingClientRect();
            const id = card.dataset.materialCard;
            if (id && rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top) next.add(id);
        }
        setSelected(next);
    };
    const endBox = (event: PointerEvent<HTMLDivElement>) => {
        const drag = boxDrag.current;
        if (!drag) return;
        boxDrag.current = null;
        setBox(undefined);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (!drag.moved) setSelected(drag.base);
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
    const downloadDetails = download && !autoDismissDownload ? <>
        <div>已发起 {download.issued} · 失败 {download.failed} · 跳过 {download.skipped}{download.phase === "cancelled" ? " · 已取消" : ""}</div>
        {download.currentFilename ? <div className="truncate">{download.currentFilename}</div> : null}
        {download.error ? <div className="break-words text-red-600 dark:text-red-400">{download.error}</div> : null}
        {downloading ? <Button size="small" onClick={queue.cancel}>取消下载</Button> : <div className="flex gap-2">
            {download.failed ? <Button size="small" onClick={() => void queue.retry()}>重试失败项</Button> : null}
            <Button size="small" onClick={queue.dismiss}>关闭进度</Button>
        </div>}
    </> : null;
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

    return <>
        <MaterialDrawer open={open} title="画布素材" closeLabel="关闭画布素材" onClose={onClose} side="right" dropHandlers={dropHandlers} header={
            <Segmented block aria-label="画布素材分类" value={currentCategory} onChange={setCategory} options={[{ label: "素材", value: "upload" }, { label: "成品", value: "generated" }, ...(showFavorites ? [{ label: "收藏", value: "favorites" as const }] : [])]} />
        }>
            {dropping ? <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-blue-500 bg-background/85">
                <span className="flex items-center gap-2 text-sm"><Upload className="size-4" />{upload ? "上一批还在上传" : "松开上传到素材栏"}</span>
            </div> : null}
            {upload ? <div role="status" className="shrink-0 border-b border-stone-200 p-4 text-xs dark:border-stone-800">
                <span className="block truncate">{upload.name}</span><Progress percent={upload.percent} size="small" />
            </div> : null}
            <div ref={list} className="relative grid min-h-0 flex-1 select-none content-start gap-5 overflow-y-auto p-4" onPointerDown={beginBox} onPointerMove={moveBox} onPointerUp={endBox} onPointerCancel={endBox}>
                {box ? <div aria-hidden className="pointer-events-none absolute z-10 border" style={{ ...box, borderColor: selectionStroke, background: selectionFill }} /> : null}
                {materials.isPending && open ? <div className="text-center"><Spin /></div> : materials.isError && (!materials.data || isCanvasAccessRevoked(materials.error)) ? <div role="alert" className="space-y-2 text-sm">
                    <p>{materials.error.message}</p><Button size="small" onClick={() => void refetch()}>重新加载</Button>
                </div> : !days.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={favoritesOnly ? "暂无收藏" : currentCategory === "generated" ? "暂无成品" : "暂无素材"} /> : null}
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
                                        const isSelected = selected.has(item.id);
                                        const showStar = item.favorited && !favoritesOnly;
                                        return <Dropdown key={item.id} trigger={["contextMenu"]} menu={{ items: [
                                            { key: "locate", label: "定位到画布", icon: <LocateFixed className="size-4" />, disabled: !referencedIDs.has(item.id), onClick: () => onLocate(item.id) },
                                            // Right-clicking one of several selected items acts on the whole selection.
                                            { key: "download", label: isSelected && selected.size > 1 ? `下载 ${selected.size} 项` : "下载", icon: <Download className="size-4" />, disabled: downloading, onClick: () => downloadItems(isSelected && selected.size > 1 ? selected : [item.id]) },
                                            ...(canAddFavorite || item.favorited ? [{
                                                key: "favorite", label: item.favorited ? "取消收藏" : "添加到收藏",
                                                icon: <Star className={item.favorited ? "size-4 fill-current text-amber-300" : "size-4"} />,
                                                disabled: favorite.pendingIds.has(item.id), onClick: () => favorite.change(item, !item.favorited),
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
                                            <div data-material-card={item.id} className={`relative min-w-0 overflow-hidden rounded-lg ${isSelected ? "ring-2 ring-blue-500" : ""}`}>
                                                <button type="button" title={filename} aria-label={`预览 ${filename}`}
                                                    draggable={!!onDragAsset}
                                                    className="relative flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-100 text-left focus-visible:-outline-offset-2 dark:border-stone-700 dark:bg-stone-800"
                                                    onDragStart={(event) => startDrag(item, event)}
                                                    onDragEnd={() => onDragAsset?.(null)}
                                                    onClick={(event) => event.metaKey || event.ctrlKey ? selectItem(item.id, !isSelected) : setPreviewId(item.id)}>
                                                    {type === "video" ? <Video className="size-4 text-stone-400" /> : <Image className="size-4 text-stone-400" />}
                                                    <CanvasMaterialThumbnail item={item} />
                                                    {type === "video" ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] leading-4 text-white">{item.duration > 0 ? formatMaterialDuration(item.duration) : "视频"}</span> : null}
                                                    {showStar || item.uploader ? <span className="absolute left-1 top-1 flex max-w-[calc(100%-1.75rem)] items-center gap-0.5 rounded bg-black/70 px-0.5 text-[10px] leading-4 text-white" title={item.uploader}>
                                                        {showStar ? <Star aria-label="已收藏" className="h-4 w-3 shrink-0 fill-current text-amber-300" /> : null}
                                                        {item.uploader ? <span className="truncate">{item.uploader}</span> : null}
                                                    </span> : null}
                                                </button>
                                                <label className="absolute right-0 top-0 grid size-6 cursor-pointer place-items-center">
                                                    <input type="checkbox" aria-label={`选择 ${filename}`} checked={isSelected}
                                                        className="peer size-4 cursor-pointer appearance-none rounded border border-white bg-black/45 shadow-sm checked:bg-blue-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
                                                        onChange={(event) => selectItem(item.id, event.currentTarget.checked)} />
                                                    <Check aria-hidden className="pointer-events-none absolute hidden size-3.5 text-white peer-checked:block" strokeWidth={3} />
                                                </label>
                                            </div>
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
            <footer className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] gap-2 border-t border-stone-200 px-4 py-3 dark:border-stone-800">
                <Button type="primary" icon={<Download className="size-4 shrink-0" />} disabled={!selected.size || downloading} onClick={() => downloadItems(selected)}>
                    {selected.size ? `下载 ${selected.size} 项` : "下载"}
                </Button>
                <Button disabled={!selected.size} onClick={() => setSelected(new Set())}>取消选择</Button>
            </footer>
            <MaterialThumbnailControl thumbnailStage={thumbnailStage} onThumbnailStageChange={setThumbnailStage} />
        </MaterialDrawer>
        <CanvasMaterialPreview items={previewItems} index={previewIndex} onSelect={setPreviewId} onClose={() => setPreviewId(undefined)}
            scope={JSON.stringify([ownerUid, projectId, "materials"])} loadAccess={loadAccess}
            onDownload={downloadItems} downloading={downloading} downloadStatus={previewDownloadStatus} />
    </>;
}
