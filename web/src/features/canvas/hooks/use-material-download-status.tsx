"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Button } from "antd";
import type { createDownloadQueue } from "@/services/download-queue";

export function useMaterialDownloadStatus<T extends { filename: string }>(queue: ReturnType<typeof createDownloadQueue<T>>, previewOpen = false) {
    const download = useSyncExternalStore(queue.subscribe, queue.getSnapshot, () => null);
    const downloading = download?.phase === "reading" || download?.phase === "waiting";
    useEffect(() => () => queue.cancel(), [queue]);

    const autoDismissDownload = download && !download.failed && !download.skipped
        && (download.phase === "completed" || (previewOpen && download.phase === "cancelled"));
    useEffect(() => {
        if (autoDismissDownload) queue.dismiss();
    }, [autoDismissDownload, queue]);

    const downloadDetails = download && !autoDismissDownload ? <>
        <div>已发起 {download.issued} · 失败 {download.failed} · 跳过 {download.skipped}{download.phase === "cancelled" ? " · 已取消" : ""}</div>
        {download.currentFilename ? <div className="truncate">{download.currentFilename}</div> : null}
        {download.error ? <div className="break-words text-red-600 dark:text-red-400">{download.error}</div> : null}
        {downloading ? <Button size="small" onClick={queue.cancel}>取消下载</Button> : <div className="flex gap-2">
            {download.failed ? <Button size="small" onClick={() => void queue.retry()}>重试失败项</Button> : null}
            <Button size="small" onClick={queue.dismiss}>关闭进度</Button>
        </div>}
    </> : null;
    return { download, downloading, downloadDetails };
}
