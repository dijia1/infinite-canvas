"use client";

import { useDeferredValue, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Empty, Input, Modal, Pagination, Segmented, Spin } from "antd";

import { fetchCanvasSharePreview, fetchCanvasShareRecipients, shareCanvasProject, type CanvasShareInput, type CanvasShareRecipient } from "@/services/api/canvas-share";
import { ApiRequestError } from "@/services/api/request";

import { publishSharedCanvas, sharedCanvasListKey, canvasRevisionKey, type CanvasScope } from "@/services/api/shared-canvas";

const PAGE_SIZE = 20;
const MAX_RECIPIENTS = 50;

export function describeCanvasShareRecipient(recipient: CanvasShareRecipient) {
    return `${recipient.displayName}－${recipient.roles.length ? recipient.roles.join("、") : "未设置部门"}`;
}

export function stopCanvasShareEvent(event: { stopPropagation: () => void }) {
    event.stopPropagation();
}

export function CanvasShareDialog({ projectId, title, revision, open, localFailed, localPending, onClose, onRefreshRevision, scope, shared }: { projectId: string; title: string; revision: number; open: boolean; localFailed: number; localPending: number; onClose: () => void; onRefreshRevision: () => void; scope?: CanvasScope; shared: boolean }) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [mode, setMode] = useState<"copy" | "publish">("copy");
    const publish = useMutation({
        mutationFn: () => publishSharedCanvas(scope!),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: sharedCanvasListKey });
            if (scope) void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(scope) });
            message.success("已分享到共享画布");
            onClose();
        },
        onError: (error) => message.error(error.message),
    });
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState<string[]>([]);
    const deferredSearch = useDeferredValue(search);
    const recipients = useQuery({
        queryKey: ["canvas-share-recipients", page, deferredSearch],
        queryFn: () => fetchCanvasShareRecipients({ page, pageSize: PAGE_SIZE, query: deferredSearch }),
        enabled: open && mode === "copy",
        retry: false,
    });
    const preview = useQuery({
        queryKey: ["canvas-share-preview", projectId, revision],
        queryFn: ({ signal }) => fetchCanvasSharePreview(projectId, revision, signal),
        enabled: open && mode === "copy",
        refetchOnMount: "always",
        retry: false,
    });
    const failedCount = (preview.data?.failedNodeIds.length || 0) + localFailed;
    const pendingCount = (preview.data?.pendingNodeIds.length || 0) + localPending;
    const blockedCount = preview.data?.blockedNodeIds.length || 0;
    const sendMode = pendingCount ? "ready_only" : failedCount ? "drop_failed" : "all";
    const refreshPreview = () => {
        if (preview.error instanceof ApiRequestError && preview.error.status === 409) onRefreshRevision();
        else void preview.refetch();
    };
    const share = useMutation({
        mutationFn: (input: CanvasShareInput) => shareCanvasProject(projectId, input),
        onSuccess: (result) => {
            const shared = result.deliveries.filter((item) => item.status === "shared").length;
            const failed = result.deliveries.length - shared;
            if (shared) message.success(`已分享给 ${shared} 位成员`);
            if (failed) message.error(`${failed} 位成员未完成分享：${result.deliveries.find((item) => item.status === "failed")?.message || "请稍后重试"}`);
            if (shared && failed) setSelected(result.deliveries.filter((item) => item.status === "failed").map((item) => item.recipientUserUid));
            if (shared && !failed) onClose();
        },
        onError: (error) => {
            message.error(error.message);
            if (error instanceof ApiRequestError && error.status === 409) {
                if ((error.data as { code?: string } | undefined)?.code === "share_preview_changed") void preview.refetch();
                else onRefreshRevision();
            }
        },
    });

    useEffect(() => {
        if (open) return;
        setMode("copy");
        setSearch("");
        setPage(1);
        setSelected([]);
    }, [open]);

    const toggleRecipient = (userUid: string, checked: boolean) => {
        setSelected((current) => (checked ? [...new Set([...current, userUid])] : current.filter((item) => item !== userUid)));
    };

    return (
        <Modal
            title="分享画布"
            open={open}
            centered
            destroyOnHidden
            modalRender={(modal) => <div onClick={stopCanvasShareEvent}>{modal}</div>}
            onCancel={onClose}
            footer={
                <>
                    <Button onClick={onClose}>取消</Button>
                    {mode === "copy" ? <Button type="primary" loading={share.isPending} disabled={!selected.length || !preview.data || preview.isFetching || preview.isError || blockedCount > 0 || (sendMode !== "all" && preview.data.readyCount === 0)} onClick={() => share.mutate({ revision, mode: sendMode, previewToken: preview.data?.previewToken, recipientUserUids: selected })}>
                        {sendMode === "ready_only" ? "仅发送已就绪内容" : sendMode === "drop_failed" ? "清理失败节点并发送" : `分享给 ${selected.length} 位成员`}
                    </Button> : <Button type="primary" loading={publish.isPending} disabled={shared || !scope} onClick={() => publish.mutate()}>
                        {shared ? "已分享" : "分享到共享画布"}
                    </Button>}
                </>
            }
        >
            <div className="mb-4"><Segmented block value={mode} onChange={setMode} options={[{ label: "发送副本", value: "copy" }, { label: "分享到共享画布", value: "publish" }]} /></div>
            {mode === "copy" ? <>
            <div className="mb-4 space-y-1 text-sm" aria-live="polite">
                {preview.isError ? <div className="flex flex-wrap items-center gap-2"><span>{preview.error.message}</span><Button type="link" size="small" onClick={refreshPreview}>重新检查</Button></div>
                    : preview.isFetching || !preview.data ? <span>正在检查节点…</span> : <>
                        <div className="flex flex-wrap items-center gap-3">
                            <span>{preview.data.readyCount} 个可发送</span>
                            {failedCount > 0 && <span className="text-amber-700 dark:text-amber-300">{failedCount} 个失败</span>}
                            {pendingCount > 0 && <span className="text-amber-700 dark:text-amber-300">{pendingCount} 个处理中</span>}
                            {pendingCount > 0 && <Button type="link" size="small" onClick={refreshPreview}>重新检查</Button>}
                        </div>
                        {blockedCount > 0 ? <p className="text-red-600 dark:text-red-400">有 {blockedCount} 个素材无权分享或格式不支持。</p>
                            : sendMode !== "all" ? <p className="text-stone-600 dark:text-stone-400">{preview.data.readyCount === 0 ? "画布没有可发送的节点。" : pendingCount > 0 ? "副本会跳过失败和处理中节点，原画布保留。" : "副本会移除失败节点，原画布保留。"}</p> : null}
                    </>}
            </div>
            <Input.Search
                value={search}
                allowClear
                placeholder="搜索成员姓名或 UID"
                onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                }}
            />
            <div className="mt-3 max-h-72 overflow-auto rounded-lg border border-stone-200 dark:border-stone-800">
                {recipients.isLoading ? (
                    <div className="flex justify-center py-10">
                        <Spin />
                    </div>
                ) : recipients.data?.items.length ? (
                    recipients.data.items.map((recipient) => {
                        const checked = selected.includes(recipient.userUid);
                        return (
                            <label key={recipient.userUid} className="flex cursor-pointer items-center gap-3 border-b border-stone-100 px-3 py-3 last:border-b-0 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900">
                                <Checkbox checked={checked} disabled={!checked && selected.length >= MAX_RECIPIENTS} onChange={(event) => toggleRecipient(recipient.userUid, event.target.checked)} />
                                <span className="min-w-0 truncate text-sm">{describeCanvasShareRecipient(recipient)}</span>
                            </label>
                        );
                    })
                ) : (
                    <Empty className="py-7" image={Empty.PRESENTED_IMAGE_SIMPLE} description={recipients.isError ? "读取成员失败" : "没有可分享的成员"} />
                )}
            </div>
            {(recipients.data?.total || 0) > PAGE_SIZE ? <Pagination className="mt-3" current={page} pageSize={PAGE_SIZE} total={recipients.data?.total} showSizeChanger={false} onChange={setPage} /> : null}
            </> : <div className="text-sm leading-6">
                <p className="mb-1">「{title}」{shared ? "已经在共享画布里。" : "会出现在共享画布里。"}</p>
                {shared ? null : <p className="mb-0 text-stone-500 dark:text-stone-400">邀请成员之前，其他人看不到它。</p>}
            </div>}
        </Modal>
    );
}
