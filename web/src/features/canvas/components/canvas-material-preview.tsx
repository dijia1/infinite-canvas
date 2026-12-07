"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Modal, Spin } from "antd";
import { ChevronLeft, ChevronRight, Download, Image, Video } from "lucide-react";
import { canvasMaterialURL, type CanvasMaterial } from "@/services/api/shared-canvas";
import type { VideoMediaAccess } from "@/services/api/video-media";
import { imageBlobFromResponse } from "@/services/image-blob";
import { createImagePreview, getImageBlob, imageStorageKeyForMedia, loadMediaOriginalBlob, loadMediaThumbnailBlob } from "@/services/image-storage";
import { CanvasMaterialPreviewImage } from "./canvas-material-preview-image";
import { CanvasVideoContent, ScopedVideoResourceProvider } from "./canvas-video-content";
import { useVisibleMediaPreview } from "./use-visible-media-preview";

type LoadAccess = (id: string, signal: AbortSignal) => Promise<VideoMediaAccess>;

export function CanvasMaterialThumbnail({ item }: { item: CanvasMaterial }) {
    const { id, mediaId, previewUrl, contentType } = item;
    const signedURL = previewUrl ? canvasMaterialURL(previewUrl) : "";
    const video = contentType.startsWith("video/");
    const [failedURL, setFailedURL] = useState("");
    const load = useCallback(async () => {
        const blob = await loadMediaThumbnailBlob(mediaId, async () => {
            if (!video) {
                const preview = await getImageBlob(imageStorageKeyForMedia(mediaId))
                    .then((original) => original && createImagePreview(original))
                    .catch(() => null);
                if (preview) return preview;
            }
            if (!signedURL) throw new Error("素材缩略图不可用");
            return imageBlobFromResponse(await fetch(signedURL));
        });
        const url = URL.createObjectURL(blob);
        return { url, dispose: () => URL.revokeObjectURL(url) };
    }, [mediaId, signedURL, video]);
    const { ref, url } = useVisibleMediaPreview({
        identity: id,
        enabled: Boolean(mediaId),
        fallback: signedURL,
        load,
    });

    return <div ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0">
        {url && url !== failedURL ? <img src={url} alt="" draggable={false} className="size-full object-cover" onError={() => setFailedURL(url)} /> : null}
    </div>;
}

function PreviewImage({ item, active, loadAccess, onLoaded }: { item: CanvasMaterial; active: boolean; loadAccess: LoadAccess; onLoaded: () => void }) {
    const [src, setSrc] = useState<string>();
    const [error, setError] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    const { id, mediaId } = item;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let objectURL: string | undefined;
        let remote: Promise<string> | undefined;
        const loadURL = () => (remote ??= loadAccess(id, signal).then(({ url }) => url));
        const load = async () => {
            try {
                // Read the authorized material's cached bytes before asking for a new signature.
                const blob = await loadMediaOriginalBlob(mediaId,
                    async () => imageBlobFromResponse(await fetch(await loadURL(), { signal })), { signal, refresh: attempt > 0 });
                signal.throwIfAborted();
                objectURL = URL.createObjectURL(blob);
                return objectURL;
            } catch {
                signal.throwIfAborted();
                // A remote image can still render when the browser cannot cache its bytes.
                return loadURL();
            }
        };
        void load().then((url) => {
            if (!controller.signal.aborted) setSrc(url);
        }, (error: unknown) => {
            if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "图片加载失败");
        });
        return () => {
            controller.abort();
            if (objectURL) URL.revokeObjectURL(objectURL);
        };
    }, [id, mediaId, loadAccess, attempt]);

    if (error) return <div role="alert" className="flex flex-col items-center gap-2 text-center text-sm">
        <span>{error}</span>
        <Button size="small" onClick={() => {
            setSrc(undefined);
            setError(undefined);
            setAttempt((n) => n + 1);
        }}>重试</Button>
    </div>;
    if (!src) return <div role="status" aria-label="正在加载图片"><Spin /></div>;
    return <CanvasMaterialPreviewImage active={active} src={src} alt={item.title || item.filename}
        onLoad={onLoaded} onError={() => setError("图片加载失败")} />;
}

const MAX_RETAINED_PREVIEW_IMAGES = 4;
const previewImageKey = (item: CanvasMaterial) => JSON.stringify([item.id, item.mediaId]);

function PreviewStage({ item, items, scope, loadAccess }: {
    item: CanvasMaterial;
    items: CanvasMaterial[];
    scope: string;
    loadAccess: LoadAccess;
}) {
    const [recent, setRecent] = useState<string[]>([]);
    const video = item.contentType.startsWith("video/");
    const activeKey = video ? undefined : previewImageKey(item);
    const remember = (key: string) => setRecent((previous) => previous.at(-1) === key
        ? previous
        : [...previous.filter((id) => id !== key), key].slice(-MAX_RETAINED_PREVIEW_IMAGES));

    useEffect(() => {
        if (!activeKey) return;
        setRecent((previous) => previous.includes(activeKey) && previous.at(-1) !== activeKey
            ? [...previous.filter((key) => key !== activeKey), activeKey]
            : previous);
    }, [activeKey]);

    // Keep only successfully loaded images attached for this dialog session.
    // Reusing the element avoids another remote request even with no-store.
    return <div className="relative h-[min(64dvh,640px)] min-w-0 overflow-hidden rounded-md bg-black/5 dark:bg-black/25">
        {items.map((entry) => {
            const key = previewImageKey(entry);
            const active = key === activeKey;
            if (!active && !recent.includes(key)) return null;
            return <div key={key} hidden={!active} className={active ? "grid size-full place-items-center" : undefined}>
                <PreviewImage item={entry} active={active} loadAccess={loadAccess} onLoaded={() => remember(key)} />
            </div>;
        })}
        {video ? <ScopedVideoResourceProvider key={item.id} scope={scope} nodeIds={[item.id]} loadAccess={loadAccess}>
            <div className="size-full min-h-0 min-w-0"><CanvasVideoContent nodeId={item.id} mediaId={item.id} showGenerationFooter={false} /></div>
        </ScopedVideoResourceProvider> : null}
    </div>;
}

export function CanvasMaterialPreview({ items, index, scope, loadAccess, onSelect, onClose, onDownload, downloading, downloadStatus }: {
    items: CanvasMaterial[];
    index: number;
    scope: string;
    loadAccess: LoadAccess;
    onSelect: (id: string) => void;
    onClose: () => void;
    onDownload: (ids: string[]) => void;
    downloading: boolean;
    downloadStatus: ReactNode;
}) {
    const strip = useRef<HTMLDivElement>(null);
    const activeThumb = useRef<HTMLDivElement>(null);
    const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
    const item = items[index];
    const open = Boolean(item);
    const previous = items[index - 1];
    const next = items[index + 1];
    const downloadIds = items.filter((entry) => checkedIds.has(entry.id)).map((entry) => entry.id);
    useEffect(() => {
        setCheckedIds(new Set());
    }, [open, scope]);
    useEffect(() => {
        const available = new Set(items.map((entry) => entry.id));
        setCheckedIds((previous) => {
            const next = new Set([...previous].filter((id) => available.has(id)));
            return next.size === previous.size ? previous : next;
        });
    }, [items]);
    useEffect(() => {
        if (!item) return;
        const onKeyDown = (event: KeyboardEvent) => {
            const target = event.target;
            if (!(target instanceof Element) || !strip.current?.closest('[role="dialog"]')?.contains(target)) return;
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
            if (target.closest('video, input, select, textarea, [contenteditable], [role="slider"]') || document.fullscreenElement) return;
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            const neighbor = event.key === "ArrowLeft" ? previous : next;
            if (neighbor) onSelect(neighbor.id);
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [item, next, onSelect, previous]);
    useEffect(() => {
        const list = strip.current;
        const thumb = activeThumb.current;
        if (!list || !thumb) return;
        const start = thumb.offsetLeft;
        const end = start + thumb.offsetWidth;
        if (start < list.scrollLeft) list.scrollLeft = start;
        else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth;
    }, [index, items]);

    const title = item?.title || item?.filename;
    return <Modal open={open} title={item ? <div className="flex min-w-0 items-center justify-between gap-2 pr-10">
        <span className="truncate" title={title}>{title}</span>
        <div className="flex shrink-0 items-center gap-2">
            {downloadStatus}
            <Button type="primary" size="small" icon={<Download className="size-3.5" />}
                disabled={!downloadIds.length || downloading} onClick={() => onDownload(downloadIds)}>
                {downloadIds.length ? `下载 ${downloadIds.length} 项` : "下载"}
            </Button>
        </div>
    </div> : null} footer={null} onCancel={onClose}
        width="min(92vw, 72rem)" centered destroyOnHidden>
        {item ? <div data-canvas-no-zoom>
            <PreviewStage key={scope} item={item} items={items} scope={scope} loadAccess={loadAccess} />
            <div className="mt-3 flex items-center gap-2">
                <Button type="text" aria-label="上一项素材" aria-disabled={!previous} className="aria-disabled:opacity-40"
                    icon={<ChevronLeft className="size-4" />} onClick={() => previous && onSelect(previous.id)} />
                <div ref={strip} aria-label="素材预览缩略图" className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto p-1">
                    {items.map((entry) => {
                        const active = entry.id === item.id;
                        const Icon = entry.contentType.startsWith("video/") ? Video : Image;
                        const title = entry.title || entry.filename;
                        return <div key={entry.id} ref={active ? activeThumb : undefined} className="relative size-14 shrink-0">
                            <button type="button" title={title} aria-label={`查看 ${title}`} aria-current={active || undefined}
                                className={`relative grid size-full cursor-pointer place-items-center overflow-hidden rounded-md border bg-stone-100 text-stone-500 focus-visible:outline-2 dark:bg-stone-800 ${active ? "border-blue-500 ring-2 ring-blue-500" : "border-stone-300 dark:border-stone-700"}`}
                                onClick={() => onSelect(entry.id)}>
                                <Icon className="size-4" aria-hidden />
                                <CanvasMaterialThumbnail item={entry} />
                                {entry.contentType.startsWith("video/") && entry.previewUrl ? <Video className="absolute bottom-0.5 right-0.5 size-4 rounded bg-black/70 p-0.5 text-white" aria-hidden /> : null}
                            </button>
                            <label className="absolute top-0.5 right-0.5 grid size-5 cursor-pointer place-items-center rounded bg-black/70">
                                <input type="checkbox" aria-label={`选择 ${title}`} checked={checkedIds.has(entry.id)}
                                    className="size-3.5 cursor-pointer accent-blue-600"
                                    onChange={(event) => {
                                        const { checked } = event.currentTarget;
                                        setCheckedIds((previous) => {
                                            const next = new Set(previous);
                                            if (checked) next.add(entry.id);
                                            else next.delete(entry.id);
                                            return next;
                                        });
                                    }} />
                            </label>
                        </div>;
                    })}
                </div>
                <Button type="text" aria-label="下一项素材" aria-disabled={!next} className="aria-disabled:opacity-40"
                    icon={<ChevronRight className="size-4" />} onClick={() => next && onSelect(next.id)} />
            </div>
        </div> : null}
    </Modal>;
}
