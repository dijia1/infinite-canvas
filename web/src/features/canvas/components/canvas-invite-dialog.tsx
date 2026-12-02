"use client";

import { useDeferredValue, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Empty, Input, Modal, Pagination, Spin } from "antd";
import { fetchCanvasShareRecipients } from "@/services/api/canvas-share";
import { canvasMembersKey, canvasRevisionKey, fetchCanvasViewers, inviteCanvasViewers, removeCanvasViewer, sharedCanvasListKey, unpublishSharedCanvas, type CanvasScope } from "@/services/api/shared-canvas";
import { describeCanvasShareRecipient, stopCanvasShareEvent } from "./canvas-share-dialog";

const PAGE_SIZE = 20;
const MAX_INVITES = 50;

function MemberInitial({ name, className = "size-6" }: { name: string; className?: string }) {
    return <span aria-hidden className={`grid shrink-0 place-items-center rounded-full bg-stone-200 text-xs text-stone-800 dark:bg-stone-700 dark:text-stone-50 ${className}`}>{name.trim().slice(0, 1)}</span>;
}

// The people who can already watch this canvas, shown next to the invite button.
export function CanvasInvitedAvatars({ scope }: { scope: CanvasScope }) {
    const members = useQuery({ queryKey: canvasMembersKey(scope), queryFn: () => fetchCanvasViewers(scope) });
    const items = members.data ?? [];
    if (!items.length) return null;
    return (
        <div className="flex items-center" role="img" aria-label={`已邀请 ${items.length} 人`}>
            {items.slice(0, 3).map((member, index) => <MemberInitial key={member.userUid} name={member.displayName} className={`size-7 ring-2 ring-background ${index ? "-ml-1.5" : ""}`} />)}
            {items.length > 3 ? <span className="ml-1.5 text-xs text-stone-600 dark:text-stone-400">+{items.length - 3}</span> : null}
        </div>
    );
}

export function CanvasInviteDialog({ scope, title, open, onClose }: { scope: CanvasScope; title?: string; open: boolean; onClose: () => void }) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState<string[]>([]);
    const deferredSearch = useDeferredValue(search);
    useEffect(() => {
        if (open) return;
        setSearch("");
        setPage(1);
        setSelected([]);
    }, [open]);
    const members = useQuery({ queryKey: canvasMembersKey(scope), queryFn: () => fetchCanvasViewers(scope), enabled: open });
    const recipients = useQuery({
        queryKey: ["canvas-invite-recipients", scope.ownerUid, page, deferredSearch],
        queryFn: () => fetchCanvasShareRecipients({ page, pageSize: PAGE_SIZE, query: deferredSearch }),
        enabled: open,
        retry: false,
    });
    const memberIDs = new Set(members.data?.map((item) => item.userUid));
    const candidates = recipients.data?.items.filter((item) => !memberIDs.has(item.userUid)) ?? [];
    const change = useMutation({
        mutationFn: (action: { type: "invite"; uids: string[] } | { type: "remove"; uid: string } | { type: "unshare" }) => {
            if (action.type === "unshare") return unpublishSharedCanvas(scope);
            if (action.type === "remove") return removeCanvasViewer(scope, action.uid);
            return inviteCanvasViewers(scope, action.uids);
        },
        onSuccess: (_, action) => {
            void queryClient.invalidateQueries({ queryKey: canvasMembersKey(scope) });
            // The shared list shows how many people are invited.
            void queryClient.invalidateQueries({ queryKey: sharedCanvasListKey });
            if (action.type === "invite") {
                setSelected([]);
                message.success("已邀请");
            } else if (action.type === "unshare") {
                void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(scope) });
                message.success("已取消共享");
                onClose();
            }
        },
        onError: (error) => message.error(error.message),
    });
    const toggle = (userUid: string, checked: boolean) => {
        setSelected((current) => (checked ? [...new Set([...current, userUid])] : current.filter((item) => item !== userUid)));
    };
    return (
        <Modal title="邀请成员" open={open} centered onCancel={onClose} modalRender={(content) => <div onClick={stopCanvasShareEvent}>{content}</div>}
            footer={<div className="flex items-center justify-between gap-2">
                <Button type="text" danger disabled={change.isPending} onClick={() => modal.confirm({
                    title: "取消共享？",
                    content: "邀请名单将清空，受邀成员将失去访问权限。画布和素材仍保留在你的画布中。",
                    okText: "取消共享", cancelText: "返回",
                    onOk: () => change.mutateAsync({ type: "unshare" }),
                })}>取消共享</Button>
                <div className="flex items-center gap-2">
                    <Button onClick={onClose}>关闭</Button>
                    <Button type="primary" disabled={!selected.length} loading={change.isPending} onClick={() => change.mutate({ type: "invite", uids: selected })}>邀请 {selected.length} 位成员</Button>
                </div>
            </div>}>
            {title ? <p className="mb-4 truncate text-sm text-stone-500 dark:text-stone-400">{title}</p> : null}
            <Input.Search
                value={search}
                allowClear
                placeholder="搜索成员姓名或 UID"
                onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                }}
            />
            <div className="mt-3 max-h-56 overflow-auto rounded-lg border border-stone-200 dark:border-stone-800">
                {recipients.isLoading ? (
                    <div className="flex justify-center py-8"><Spin /></div>
                ) : candidates.length ? candidates.map((recipient) => {
                    const checked = selected.includes(recipient.userUid);
                    return (
                        <label key={recipient.userUid} className="flex cursor-pointer items-center gap-3 border-b border-stone-100 px-3 py-3 last:border-b-0 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900">
                            <Checkbox checked={checked} disabled={!checked && selected.length >= MAX_INVITES} onChange={(event) => toggle(recipient.userUid, event.target.checked)} />
                            <span className="min-w-0 truncate text-sm">{describeCanvasShareRecipient(recipient)}</span>
                        </label>
                    );
                }) : <Empty className="py-6" image={Empty.PRESENTED_IMAGE_SIMPLE} description={recipients.isError ? "读取成员失败" : "没有可邀请的成员"} />}
            </div>
            {(recipients.data?.total || 0) > PAGE_SIZE ? <Pagination className="mt-3" current={page} pageSize={PAGE_SIZE} total={recipients.data?.total} showSizeChanger={false} onChange={setPage} /> : null}
            <div className="mt-5 text-sm font-medium">已邀请 {members.data?.length ?? 0} 人</div>
            <div className="mt-1 max-h-48 divide-y divide-stone-100 overflow-auto dark:divide-stone-800">
                {members.data?.length ? members.data.map((member) => (
                    <div className="flex items-center gap-3 py-2" key={member.userUid}>
                        <MemberInitial name={member.displayName} />
                        <span className="min-w-0 flex-1 truncate text-sm">{describeCanvasShareRecipient(member)}</span>
                        <Button type="text" size="small" disabled={change.isPending} onClick={() => change.mutate({ type: "remove", uid: member.userUid })}>移除</Button>
                    </div>
                )) : members.isError ? <p className="py-2 text-sm text-red-600 dark:text-red-400">读取名单失败</p> : null}
            </div>
        </Modal>
    );
}
