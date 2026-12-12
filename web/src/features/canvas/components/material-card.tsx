"use client";

import type { ComponentPropsWithRef, DragEventHandler, ReactNode } from "react";
import { Check, RefreshCw, Star } from "lucide-react";

export type MaterialSelection = { selected: ReadonlySet<string>; toggle: (id: string) => void };

type MaterialCardProps = Pick<ComponentPropsWithRef<"div">, "ref" | "className" | "onContextMenu"> & {
    id: string;
    title: string;
    children: ReactNode;
    selection?: MaterialSelection;
    landscape?: boolean;
    previewLabel?: string;
    hint?: string;
    retry?: { label: string; hint?: string; run: () => void };
    starred?: boolean;
    uploader?: string;
    duration?: number;
    onPreview: () => void;
    onDragStart?: DragEventHandler<HTMLButtonElement>;
    onDragEnd?: DragEventHandler<HTMLButtonElement>;
};

function formatMaterialDuration(seconds: number) {
    if (!(seconds > 0)) return "视频";
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function MaterialCard({ id, title, children, selection, landscape, previewLabel, hint, retry, starred, uploader, duration, onPreview, onDragStart, onDragEnd, className = "", ...rootProps }: MaterialCardProps) {
    const checked = selection?.selected.has(id) ?? false;
    return (
        <div {...rootProps} data-material-card={selection ? id : ""} className={`@container relative min-w-0 overflow-hidden rounded-lg ${checked ? "ring-2 ring-blue-500" : ""} ${className}`}>
            <button type="button" title={hint || title} aria-label={previewLabel || `预览 ${title}`}
                draggable={!!onDragStart}
                className={`relative flex w-full items-center justify-center overflow-hidden rounded-lg border border-stone-200 bg-stone-100 text-left focus-visible:-outline-offset-2 dark:border-stone-700 dark:bg-stone-800 ${landscape ? "aspect-[4/3]" : "aspect-square"} ${onDragStart ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"}`}
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onClick={event => selection && (event.metaKey || event.ctrlKey) ? selection.toggle(id) : onPreview()}>
                {children}
                {starred ? <span className="absolute left-1 top-1 rounded bg-black/70 px-0.5">
                    <Star aria-label="已收藏" className="h-4 w-3 fill-current text-amber-300" />
                </span> : null}
                {uploader || duration !== undefined ? <span className="absolute inset-x-0 bottom-1 flex items-end gap-0.5 px-1 text-[10px] leading-4 text-white @max-[56px]:gap-px @max-[56px]:px-px">
                    {uploader ? <span className={`max-w-[60%] truncate rounded bg-black/70 px-0.5 ${duration !== undefined ? "@max-[56px]:max-w-[1.2em] @max-[56px]:text-clip @max-[56px]:px-px" : ""}`} title={uploader}>{uploader}</span> : null}
                    {duration !== undefined ? <span className="ml-auto shrink-0 rounded bg-black/70 px-0.5 @max-[56px]:px-px @max-[56px]:text-[9px] @max-[48px]:leading-3">{formatMaterialDuration(duration)}</span> : null}
                </span> : null}
            </button>
            {retry ? <button type="button" className="absolute left-1/2 top-1/2 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white hover:bg-black/90"
                aria-label={retry.label} title={retry.hint || retry.label} onClick={retry.run}>
                <RefreshCw className="size-3.5" />
            </button> : null}
            {/* Round the hit area so the center of a six-column thumbnail still opens the preview. */}
            {selection ? <label className={`absolute right-0 top-0 grid size-6 cursor-pointer place-items-center rounded-full ${landscape ? "@max-[48px]:-right-0.5 @max-[48px]:-top-0.5" : ""} ${selection.selected.size ? "" : "material-checkbox-idle"}`}>
                <input type="checkbox" aria-label={`选择 ${title}`} checked={checked}
                    className="peer size-4 cursor-pointer appearance-none rounded border border-white bg-black/45 shadow-sm checked:bg-blue-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
                    onChange={() => selection.toggle(id)} />
                <Check aria-hidden className="pointer-events-none absolute hidden size-3.5 text-white peer-checked:block" strokeWidth={3} />
            </label> : null}
        </div>
    );
}
