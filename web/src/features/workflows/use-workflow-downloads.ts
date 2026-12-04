import { App } from "antd";
import { useEffect, useRef, useState } from "react";

import { useImageDownloads } from "@/components/image-download-progress";
import type { ImageDownloadTarget } from "@/services/image-download";
import { downloadWorkflowImages } from "@/services/workflow-download";

export function useWorkflowDownloads(scope: string) {
    const { message } = App.useApp();
    const [downloading, setDownloading] = useState(false);
    const controllerRef = useRef<AbortController | null>(null);
    useEffect(() => () => controllerRef.current?.abort(), []);
    const { queue, busy } = useImageDownloads(scope);

    const downloadRun = async (runId: string | undefined) => {
        if (!runId || controllerRef.current || queue.isBusy()) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setDownloading(true);
        try {
            const count = await downloadWorkflowImages(runId, controller.signal);
            if (count) message.success(`已发起下载，共 ${count} 张图片`);
        } catch (error) {
            if (!controller.signal.aborted) message.error(error instanceof Error ? error.message : "发起下载失败");
        } finally {
            controllerRef.current = null;
            if (!controller.signal.aborted) setDownloading(false);
        }
    };

    const downloadSelection = async (targets: ImageDownloadTarget[], closeMenu: () => void) => {
        if (controllerRef.current) return;
        closeMenu();
        await queue.start(targets);
    };

    return { queue, busy: downloading || busy, downloadRun, downloadSelection };
}
