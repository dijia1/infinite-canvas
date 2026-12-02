"use client";

import { useDeferredValue, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Empty, Input, Modal, Pagination, Segmented, Spin } from "antd";

import { fetchCanvasShareRecipients, shareCanvasProject, type CanvasShareRecipient } from "@/services/api/canvas-share";

import { publishSharedCanvas, sharedCanvasListKey, canvasRevisionKey, type CanvasScope } from "@/services/api/shared-canvas";

const PAGE_SIZE = 20;
const MAX_RECIPIENTS = 50;

export function describeCanvasShareRecipient(recipient: CanvasShareRecipient) {
    return `${recipient.displayName}－${recipient.roles.length ? recipient.roles.join("、") : "未设置部门"}`;
}

export function stopCanvasShareEvent(event: { stopPropagation: () => void }) {
    event.stopPropagation();
}

export function CanvasShareDialog({ projectId, title, revision, open, onClose, scope, shared }: { projectId: string; title: string; revision: number; open: boolean; onClose: () => void; scope?: CanvasScope; shared: boolean }) {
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
    const share = useMutation({
        mutationFn: () => shareCanvasProject(projectId, { revision, recipientUserUids: selected }),
        onSuccess: (result) => {
            const shared = result.deliveries.filter((item) => item.status === "shared").length;
            const failed = result.deliveries.length - shared;
            if (shared) message.success(`已分享给 ${shared} 位成员`);
            if (failed) message.error(`${failed} 位成员未完成分享：${result.deliveries.find((item) => item.status === "failed")?.message || "请稍后重试"}`);
            if (shared && !failed) onClose();
        },
        onError: (error) => message.error(error instanceof Error ? error.message : "分享失败，请稍后重试"),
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
                    {mode === "copy" ? <Button type="primary" loading={share.isPending} disabled={!selected.length} onClick={() => share.mutate()}>
                        分享给 {selected.length} 位成员
                    </Button> : <Button type="primary" loading={publish.isPending} disabled={shared || !scope} onClick={() => publish.mutate()}>
                        {shared ? "已分享" : "分享到共享画布"}
                    </Button>}
                </>
            }
        >
            <div className="mb-4"><Segmented block value={mode} onChange={setMode} options={[{ label: "发送副本", value: "copy" }, { label: "分享到共享画布", value: "publish" }]} /></div>
            {mode === "copy" ? <>
            <p className="mb-4 text-sm text-stone-500 dark:text-stone-400">接收者会获得可独立编辑的画布副本，图片和视频会复制为接收者独立拥有的资源。视频需先完成上传或生成。</p>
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
