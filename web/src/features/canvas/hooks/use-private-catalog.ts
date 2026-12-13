"use client";

import { useEffect } from "react";
import { App } from "antd";
import { observePrivateCatalog, useAssetStore } from "@/stores/use-asset-store";

export function usePrivateCatalog(open: boolean) {
    const { message } = App.useApp();
    const refresh = useAssetStore(state => state.refreshFromServer);
    useEffect(() => {
        if (!open) return;
        const stop = observePrivateCatalog();
        void refresh().catch(error => {
            if (error?.name !== "AbortError") message.error(error instanceof Error ? error.message : "素材加载失败");
        });
        return stop;
    }, [open, refresh, message]);
    return refresh;
}
