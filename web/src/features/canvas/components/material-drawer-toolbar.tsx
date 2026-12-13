"use client";

import { Button } from "antd";
import { ImagePlus, X } from "lucide-react";

import { materialThumbnailColumns } from "./material-folder-ui";

export type MaterialUploadAction = {
    label: string;
    onClick: () => void;
    loading: boolean;
};

export function MaterialDrawerToolbar({ upload, onClose }: { upload?: MaterialUploadAction; onClose: () => void }) {
    return (
        <div className="flex items-center gap-2">
            <h2 className="flex-1 text-base font-medium">素材库</h2>
            {upload && <Button size="small" icon={<ImagePlus className="size-3.5" />} loading={upload.loading} disabled={upload.loading} onClick={upload.onClick}>
                {upload.label}
            </Button>}
            <button type="button" aria-label="关闭素材库" onClick={onClose}
                className="inline-flex size-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800">
                <X className="size-4" />
            </button>
        </div>
    );
}

export function MaterialThumbnailControl({ thumbnailStage, onThumbnailStageChange }: { thumbnailStage: number; onThumbnailStageChange: (value: number) => void }) {
    return (
        <div className="flex shrink-0 items-center justify-end border-t border-stone-200 px-4 py-3 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
            <input
                aria-label={`缩略图列数：${materialThumbnailColumns(thumbnailStage)}`}
                className="h-1 w-28 accent-stone-900 dark:accent-stone-100"
                type="range"
                min="0"
                max="3"
                step="1"
                value={thumbnailStage}
                onChange={(event) => onThumbnailStageChange(Number(event.target.value))}
            />
        </div>
    );
}
