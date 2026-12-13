"use client";

import { Button } from "antd";
import { Download, X } from "lucide-react";

type Props = {
    count: number;
    onClear: () => void;
    onDownload: () => void;
    downloading: boolean;
    favorite?: { label: string; disabled: boolean; onClick: () => void };
    onMove?: () => void;
    onDelete?: () => void;
};

export function MaterialBatchBar({ count, onClear, onDownload, downloading, favorite, onMove, onDelete }: Props) {
    if (!count) return null;
    return (
        <footer aria-label="素材批量操作" className="flex shrink-0 flex-wrap items-center gap-1 border-t border-stone-200 px-3 py-2 text-xs dark:border-stone-800">
            <Button type="text" size="small" aria-label="取消选择" title="取消选择" icon={<X className="size-4" />} onClick={onClear} />
            <span className="mr-auto whitespace-nowrap tabular-nums">已选 {count} 项</span>
            {favorite && <Button size="small" type="text" disabled={favorite.disabled} onClick={favorite.onClick}>{favorite.label}</Button>}
            {onMove && <Button size="small" type="text" onClick={onMove}>移动</Button>}
            {onDelete && <Button size="small" type="text" danger onClick={onDelete}>删除</Button>}
            <Button type="primary" size="small" disabled={downloading} icon={<Download className="size-3.5" />} onClick={onDownload}>下载</Button>
        </footer>
    );
}
