"use client";

import { App, Button, Tag } from "antd";
import { Check, CloudOff, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { EditorSyncStatus } from "@/components/canvas/editor-sync-status";
import { useState } from "react";

import { useCanvasStore, type CanvasBootstrapStatus, type CanvasProjectSync } from "../stores/use-canvas-store";

export type CanvasSyncDescription = {
    label: string;
    kind: "saved" | "saving" | "offline" | "error" | "conflict" | "blocked";
    presentation: "icon" | "tag";
    refreshable: boolean;
};

const canvasDocumentTooLargeMessage = "画板数据超过保存上限（4MB）";

export function describeCanvasSync(sync: CanvasProjectSync, blocked = false, pendingDocument = false, occupied = false): CanvasSyncDescription {
    if (blocked) return { label: sync.error?.startsWith("本地备份失败") ? "本地备份失败" : occupied ? "另一标签页正在编辑" : "暂不可编辑", kind: "blocked", presentation: "tag", refreshable: false };
    if (sync.conflict) return { label: "版本冲突", kind: "conflict", presentation: "tag", refreshable: true };
    if (sync.error) return { label: sync.error.includes(canvasDocumentTooLargeMessage) ? canvasDocumentTooLargeMessage : "保存失败", kind: "error", presentation: "tag", refreshable: false };
    if (sync.offline && (sync.dirty || sync.pending || pendingDocument)) return { label: "离线待同步", kind: "offline", presentation: "tag", refreshable: false };
    if (sync.saving || sync.dirty || sync.pending || pendingDocument) return { label: "保存中", kind: "saving", presentation: "icon", refreshable: false };
    return { label: "已保存", kind: "saved", presentation: "icon", refreshable: false };
}

export type CanvasBootstrapDescription = {
    label: string;
    kind: "offline" | "error";
    detail: string;
};

export function describeCanvasBootstrap(status: CanvasBootstrapStatus, scope: string | null, error: string | null): CanvasBootstrapDescription | null {
    if (!scope || scope === "guest") return null;
    if (status === "error") return { label: "同步连接失败", kind: "error", detail: error || "暂时无法连接画布服务" };
    if (status === "offline") return { label: "离线使用", kind: "offline", detail: error || "恢复网络后可重试同步" };
    return null;
}

const syncAppearance = {
    saved: { color: "success", icon: <Check className="size-3" /> },
    saving: { color: "processing", icon: <LoaderCircle className="size-3 animate-spin" /> },
    offline: { color: "default", icon: <CloudOff className="size-3" /> },
    error: { color: "error", icon: <TriangleAlert className="size-3" /> },
    conflict: { color: "warning", icon: <TriangleAlert className="size-3" /> },
    blocked: { color: "default", icon: <CloudOff className="size-3" /> },
} as const;

export function CanvasBootstrapFeedback() {
    const status = useCanvasStore((state) => state.bootstrapStatus);
    const scope = useCanvasStore((state) => state.syncScope);
    const error = useCanvasStore((state) => state.bootstrapError);
    const retryBootstrap = useCanvasStore((state) => state.retryBootstrap);
    const canRetry = useCanvasStore((state) => Boolean(state.bootstrapRetry));
    const [retrying, setRetrying] = useState(false);
    const description = describeCanvasBootstrap(status, scope, error);

    if (!description) return null;
    const appearance = syncAppearance[description.kind];
    const retry = async () => {
        setRetrying(true);
        try {
            await retryBootstrap();
        } finally {
            setRetrying(false);
        }
    };

    return (
        <span className="inline-flex min-w-0 items-center gap-1" title={description.detail}>
            <Tag bordered={false} color={appearance.color} icon={appearance.icon} className="m-0 inline-flex items-center text-xs">
                {description.label}
            </Tag>
            {canRetry ? (
                <Button type="link" size="small" loading={retrying} icon={<RefreshCw className="size-3" />} className="h-6 px-1 text-xs" onClick={() => void retry()}>
                    重试
                </Button>
            ) : null}
        </span>
    );
}

export function CanvasSyncFeedback({ projectId, pendingDocument = false, occupied = false }: { projectId: string; pendingDocument?: boolean; occupied?: boolean }) {
    const { modal, message } = App.useApp();
    const withProjectMutation = useCanvasStore((state) => state.withProjectMutation);
    const syncEnabled = useCanvasStore((state) => state.syncEnabled);
    const sync = useCanvasStore((state) => state.projectSync[projectId]);
    const blocked = useCanvasStore((state) => Boolean(state.blockedProjectSync[projectId]));
    const refreshProjectFromServer = useCanvasStore((state) => state.refreshProjectFromServer);
    const retryPendingSaves = useCanvasStore((state) => state.retryPendingSaves);
    const [refreshing, setRefreshing] = useState(false);

    if (!syncEnabled || !sync) return occupied ? <EditorSyncStatus kind="blocked" label="另一标签页正在编辑" /> : null;
    const description = describeCanvasSync(sync, blocked, pendingDocument, occupied);
    const refresh = async () => {
        setRefreshing(true);
        try {
            await withProjectMutation([projectId], () => refreshProjectFromServer(projectId));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "画布刷新失败");
        } finally {
            setRefreshing(false);
        }
    };

    const retry = async () => {
        setRefreshing(true);
        try {
            await retryPendingSaves(projectId);
        } finally {
            setRefreshing(false);
        }
    };
    return (
        <EditorSyncStatus kind={description.kind} label={description.label} detail={sync.error || undefined}>
            {!blocked && !sync.conflict && sync.pauseReason !== "recovery" && (description.kind === "error" || description.kind === "offline") ? (
                <Button type="link" size="small" loading={refreshing} icon={<RefreshCw className="size-3" />} className="h-6 px-1 text-xs" onClick={() => void retry()}>
                    重试保存
                </Button>
            ) : null}
            {description.refreshable ? (
                <Button
                    type="link"
                    size="small"
                    loading={refreshing}
                    icon={<RefreshCw className="size-3" />}
                    className="h-6 px-1 text-xs"
                    onClick={() =>
                        modal.confirm({
                            title: "加载服务器版本？",
                            content: "内容不一致时，会先将本地修改保存为冲突副本。未上传图片仍保留在当前浏览器，需要进入副本继续上传。",
                            okText: "保留副本并加载",
                            cancelText: "取消",
                            onOk: refresh,
                        })
                    }
                >
                    加载服务器版本
                </Button>
            ) : null}
        </EditorSyncStatus>
    );
}
