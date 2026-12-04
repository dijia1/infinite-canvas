"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type PointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Empty, Progress, Segmented, Spin } from "antd";
import { Download, Image, Images, LocateFixed, Star, Trash2, Upload, Video } from "lucide-react";
import { saveAs } from "file-saver";
import { canvasMaterialAccess, canvasMaterialsKey, canvasMaterialURL, canvasRevisionKey, fetchCanvasMaterials, isCanvasAccessRevoked, removeCanvasMaterial, setCanvasMaterialFavorite, uploadCanvasMaterial, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";
import { createDownloadQueue } from "@/services/download-queue";
import { readImageDownload } from "@/services/image-download";
import { issueVideoDownload } from "@/services/video-download";
import type { MediaAsset } from "@/stores/use-asset-store";
import { canvasMaterialAsAsset } from "../utils/canvas-materials";
import { MaterialDrawer } from "./material-drawer";
import { PRIVATE_IMAGE_DRAG_TYPE, PRIVATE_VIDEO_DRAG_TYPE, PUBLIC_IMAGE_DRAG_TYPE } from "./material-image-drag";
import { MaterialImagePreviewModal, MaterialVideoPreviewModal } from "./material-image-preview";

type DownloadTarget = { id: string; filename: string; contentType: string };
type PanelProps = {
    scope: CanvasScope;
    open: boolean;
    onClose: () => void;
    revision?: number;
    // Fingerprint of the sidebar uploads; it changes when anyone adds or removes one.
    materialsVersion?: string;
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

// Every list response carries freshly signed addresses for the same pictures.
// A thumbnail keeps the address it first loaded and takes a newer one only
// after that address fails, so a reload of the list does not make it flash.
function MaterialThumbnail({ url }: { url: string }) {
    const [src, setSrc] = useState(url);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!failed || url === src) return;
        setSrc(url);
        setFailed(false);
    }, [failed, src, url]);
    return failed ? null : <img src={src} alt="" draggable={false} loading="lazy" className="absolute inset-0 size-full object-cover" onError={() => setFailed(true)} />;
}

export function CanvasMaterialPanel({ scope, open, onClose, revision, materialsVersion, favoritesVersion, canAddFavorite, referencedIDs, onLocate, onDragAsset, onAccessRevoked }: PanelProps) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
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
    const [preview, setPreview] = useState<{ id: string; title: string; url?: string; video: boolean }>();
    const previewRequest = useRef<AbortController | null>(null);
    const loadAccess = useCallback((id: string, signal: AbortSignal) => canvasMaterialAccess({ ownerUid, projectId }, id, false, signal), [ownerUid, projectId]);
    const materials = useQuery({
        queryKey: canvasMaterialsKey(scope, favoritesOnly),
        queryFn: ({ signal }) => fetchCanvasMaterials(scope, signal, favoritesOnly),
        enabled: open,
        retry: false,
    });
    const { refetch } = materials;
    // The list is reloaded when the canvas or its sidebar uploads change, not on a timer.
    useEffect(() => {
        if (open && (revision !== undefined || materialsVersion !== undefined)) void refetch();
    }, [open, refetch, revision, materialsVersion, favoritesVersion]);
    useEffect(() => {
        if (open && isCanvasAccessRevoked(materials.error)) onAccessRevoked?.();
    }, [materials.error, onAccessRevoked, open]);
    useEffect(() => {
        if (!materials.data) return;
        const available = new Set(materials.data.map((item) => item.id));
        setSelected((previous) => {
            const next = new Set([...previous].filter((id) => available.has(id)));
            return next.size === previous.size ? previous : next;
        });
    }, [materials.data]);
    const favorite = useMutation({
        mutationFn: (item: CanvasMaterial) => setCanvasMaterialFavorite(scope, item.id, !item.favorited),
        onSuccess: (_, item) => {
            if (favoritesOnly && item.favorited) setSelected((previous) => {
                const next = new Set(previous);
                next.delete(item.id);
                return next;
            });
            void queryClient.invalidateQueries({ queryKey: canvasMaterialsKey(scope) });
            void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(scope) });
        },
        onError: (error) => message.error(error.message),
    });

    const queue = useMemo(() => createDownloadQueue(async (target: DownloadTarget, signal) => {
        const access = await canvasMaterialAccess({ ownerUid, projectId }, target.id, true, signal, target.filename);
        if (target.contentType.startsWith("video/")) return () => issueVideoDownload(access.url);
        const blob = await readImageDownload({ filename: target.filename, url: access.url }, signal);
        return () => saveAs(blob, target.filename);
    }, "素材下载失败"), [ownerUid, projectId]);
    const download = useSyncExternalStore(queue.subscribe, queue.getSnapshot, () => null);
    const downloading = download?.phase === "reading" || download?.phase === "waiting";
    useEffect(() => () => {
        queue.cancel();
        previewRequest.current?.abort();
    }, [queue]);

    const days = new Map<string, CanvasMaterial[]>();
    for (const item of materials.data ?? []) {
        if (!favoritesOnly && item.source !== currentCategory) continue;
        const date = new Date(item.createdAt);
        const label = Number.isNaN(date.getTime()) ? "日期未知" : dateLabel.format(date);
        const group = days.get(label) ?? [];
        group.push(item);
        days.set(label, group);
    }

    const toggle = (ids: string[], add: boolean) => setSelected((previous) => {
        const next = new Set(previous);
        for (const id of ids) {
            if (add) next.add(id);
            else next.delete(id);
        }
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
    const closePreview = () => {
        previewRequest.current?.abort();
        setPreview(undefined);
    };
    const openPreview = async (item: CanvasMaterial) => {
        previewRequest.current?.abort();
        const video = item.contentType.startsWith("video/");
        const title = item.title || item.filename;
        if (video) {
            setPreview({ id: item.id, title, video });
            return;
        }
        const controller = new AbortController();
        previewRequest.current = controller;
        try {
            const access = await loadAccess(item.id, controller.signal);
            if (!controller.signal.aborted) setPreview({ id: item.id, title, url: access.url, video });
        } catch (error) {
            if (!controller.signal.aborted) message.error(error instanceof Error ? error.message : "预览失败");
        }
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
        if (event.button !== 0 || (event.target as HTMLElement).closest("[data-material-card], button, a")) return;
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

    return <>
        <MaterialDrawer open={open} title="画布素材" closeLabel="关闭画布素材" onClose={onClose} side="right" dropHandlers={dropHandlers} header={
            <Segmented block aria-label="画布素材分类" value={currentCategory} onChange={setCategory} options={[{ label: "素材", value: "upload" }, { label: "成品", value: "generated" }, ...(showFavorites ? [{ label: "收藏", value: "favorites" as const }] : [])]} />
        }>
            {dropping ? <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-blue-500 bg-background/85">
                <span className="flex items-center gap-2 text-sm"><Upload className="size-4" />{upload ? "上一批还在上传" : "松开上传到素材栏"}</span>
            </div> : null}
            {selected.size || upload || download ? <div className="flex flex-col gap-3 border-b border-stone-200 p-4 dark:border-stone-800">
                {selected.size ? <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button type="primary" icon={<Download className="size-4" />} disabled={downloading} onClick={() => downloadItems(selected)}>下载 {selected.size} 项</Button>
                    <Button onClick={() => setSelected(new Set())}>取消选择</Button>
                </div> : null}
                {upload ? <div role="status" className="text-xs"><span className="block truncate">{upload.name}</span><Progress percent={upload.percent} size="small" /></div> : null}
                {download ? <div role="status" className="space-y-2 text-xs">
                    <div>已发起 {download.issued} · 失败 {download.failed} · 跳过 {download.skipped}{download.phase === "cancelled" ? " · 已取消" : ""}</div>
                    {download.currentFilename ? <div className="truncate">{download.currentFilename}</div> : null}
                    {download.error ? <div className="break-words text-red-600 dark:text-red-400">{download.error}</div> : null}
                    {downloading ? <Button size="small" onClick={queue.cancel}>取消下载</Button> : <div className="flex gap-2">
                        {download.failed ? <Button size="small" onClick={() => void queue.retry()}>重试失败项</Button> : null}
                        <Button size="small" onClick={queue.dismiss}>关闭进度</Button>
                    </div>}
                </div> : null}
            </div> : null}
            <div ref={list} className="relative min-h-0 flex-1 select-none space-y-5 overflow-y-auto p-4" onPointerDown={beginBox} onPointerMove={moveBox} onPointerUp={endBox} onPointerCancel={endBox}>
                {box ? <div aria-hidden className="pointer-events-none absolute z-10 border border-blue-500 bg-blue-500/15" style={box} /> : null}
                {materials.isPending && open ? <div className="text-center"><Spin /></div> : materials.isError ? <div role="alert" className="space-y-2 text-sm">
                    <p>{materials.error.message}</p><Button size="small" onClick={() => void refetch()}>重新加载</Button>
                </div> : !days.size ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={favoritesOnly ? "暂无收藏" : currentCategory === "generated" ? "暂无成品" : "暂无素材"} /> : null}
                {Array.from(days, ([day, items]) => {
                    return <section key={day} className="space-y-3">
                        <h3 className="text-sm font-medium">{day}</h3>
                        {(["video", "image"] as const).map((type) => {
                            const group = items.filter((item) => item.contentType.startsWith(type + "/"));
                            if (!group.length) return null;
                            return <div key={type} className="space-y-2">
                                <h4 className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-400">{type === "video" ? <Video className="size-3.5" /> : <Images className="size-3.5" />}{type === "video" ? "视频" : "图片"} · {group.length}</h4>
                                <div className="grid grid-cols-4 gap-2">
                                    {group.map((item) => {
                                        const filename = item.title || item.filename;
                                        const isSelected = selected.has(item.id);
                                        return <Dropdown key={item.id} trigger={["contextMenu"]} menu={{ items: [
                                            { key: "locate", label: "定位到画布", icon: <LocateFixed className="size-4" />, disabled: !referencedIDs.has(item.id), onClick: () => onLocate(item.id) },
                                            // Right-clicking one of several selected items acts on the whole selection.
                                            { key: "download", label: isSelected && selected.size > 1 ? `下载 ${selected.size} 项` : "下载", icon: <Download className="size-4" />, disabled: downloading, onClick: () => downloadItems(isSelected && selected.size > 1 ? selected : [item.id]) },
                                            ...(canAddFavorite || item.favorited ? [{ key: "favorite", label: item.favorited ? "取消收藏" : "添加到收藏", icon: <Star className="size-4" />, disabled: favorite.isPending || materials.isFetching, onClick: () => favorite.mutate(item) }] : []),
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
                                            <button type="button" data-material-card={item.id} title={filename} aria-label={`预览 ${filename}`}
                                                aria-pressed={isSelected}
                                                draggable={!!onDragAsset}
                                                className={`relative min-w-0 cursor-pointer overflow-hidden rounded-lg border border-stone-200 text-left dark:border-stone-700 ${isSelected ? "ring-2 ring-blue-500" : ""}`}
                                                onDragStart={(event) => startDrag(item, event)}
                                                onDragEnd={() => onDragAsset?.(null)}
                                                onClick={(event) => event.metaKey || event.ctrlKey ? toggle([item.id], !isSelected) : void openPreview(item)}>
                                                <div className="relative flex aspect-square items-center justify-center bg-stone-100 dark:bg-stone-800">
                                                    {type === "video" ? <Video className="size-4 text-stone-400" /> : <Image className="size-4 text-stone-400" />}
                                                    {item.previewUrl ? <MaterialThumbnail url={canvasMaterialURL(item.previewUrl)} /> : null}
                                                    {type === "video" ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] leading-4 text-white">{item.duration > 0 ? formatMaterialDuration(item.duration) : "视频"}</span> : null}
                                                    {item.uploader ? <span className="absolute left-1 top-1 max-w-[70%] truncate rounded bg-black/70 px-1 text-[10px] leading-4 text-white" title={item.uploader}>{item.uploader}</span> : null}
                                                    {item.favorited && !favoritesOnly && !isSelected ? <span aria-label="已收藏" className="absolute right-1 top-1 rounded bg-black/70 p-0.5 text-amber-300"><Star className="size-3 fill-current" /></span> : null}
                                                    {isSelected ? <span aria-hidden className="absolute right-1 top-1 grid size-4 place-items-center rounded border border-white bg-blue-600 text-xs text-white">✓</span> : null}
                                                </div>
                                            </button>
                                        </Dropdown>;
                                    })}
                                </div>
                            </div>;
                        })}
                    </section>;
                })}
            </div>
        </MaterialDrawer>
        <MaterialImagePreviewModal preview={preview && !preview.video && preview.url ? { title: preview.title, url: preview.url } : undefined} onClose={closePreview} />
        <MaterialVideoPreviewModal preview={preview?.video ? { title: preview.title, mediaId: preview.id } : undefined} onClose={closePreview} scope={JSON.stringify([ownerUid, projectId, "materials"])} loadAccess={loadAccess} />
    </>;
}
