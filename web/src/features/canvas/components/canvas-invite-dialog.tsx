"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Empty, Modal, Select } from "antd";
import { fetchCanvasShareRecipients } from "@/services/api/canvas-share";
import { canvasMembersKey, canvasRevisionKey, fetchCanvasViewers, inviteCanvasViewers, removeCanvasViewer, sharedCanvasListKey, unpublishSharedCanvas, type CanvasScope } from "@/services/api/shared-canvas";
import { describeCanvasShareRecipient, stopCanvasShareEvent } from "./canvas-share-dialog";

export function CanvasInviteDialog({ scope, open, onClose }: { scope: CanvasScope; open: boolean; onClose: () => void }) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<string[]>([]);
    useEffect(() => {
        if (!open) {
            setSearch("");
            setSelected([]);
        }
    }, [open]);
    const members = useQuery({ queryKey: canvasMembersKey(scope), queryFn: () => fetchCanvasViewers(scope), enabled: open });
    const recipients = useQuery({
        queryKey: ["canvas-invite-recipients", scope.ownerUid, search],
        queryFn: () => fetchCanvasShareRecipients({ page: 1, pageSize: 50, query: search }),
        enabled: open,
    });
    const memberIDs = new Set(members.data?.map((item) => item.userUid));
    const change = useMutation({
        mutationFn: (action: { type: "invite"; uids: string[] } | { type: "remove"; uid: string } | { type: "unshare" }) => {
            if (action.type === "unshare") return unpublishSharedCanvas(scope);
            if (action.type === "remove") return removeCanvasViewer(scope, action.uid);
            return inviteCanvasViewers(scope, action.uids);
        },
        onSuccess: (_, action) => {
            void queryClient.invalidateQueries({ queryKey: canvasMembersKey(scope) });
            if (action.type === "invite") {
                setSelected([]);
                message.success("已邀请");
            } else if (action.type === "unshare") {
                void queryClient.invalidateQueries({ queryKey: sharedCanvasListKey });
                void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(scope) });
                message.success("已取消共享");
                onClose();
            }
        },
        onError: (error) => message.error(error.message),
    });
    return (
        <Modal title="邀请观看" open={open} centered onCancel={onClose} modalRender={(content) => <div onClick={stopCanvasShareEvent}>{content}</div>}
            footer={<div className="flex justify-between">
                <Button danger disabled={change.isPending} onClick={() => modal.confirm({
                    title: "取消共享？",
                    content: "邀请名单将清空，受邀成员将失去访问权限。画布和素材仍保留在你的画布中。",
                    okText: "取消共享", cancelText: "返回",
                    onOk: () => change.mutateAsync({ type: "unshare" }),
                })}>取消共享</Button>
                <Button onClick={onClose}>完成</Button>
            </div>}>
            <div className="mb-4 flex gap-2">
                <Select
                    aria-label="搜索成员"
                    className="min-w-0 flex-1"
                    mode="multiple"
                    showSearch={{ onSearch: setSearch, filterOption: false }}
                    placeholder="搜索成员姓名或 UID"
                    maxCount={50}
                    value={selected}
                    loading={recipients.isFetching}
                    options={recipients.data?.items.filter((item) => !memberIDs.has(item.userUid)).map((item) => ({ label: describeCanvasShareRecipient(item), value: item.userUid }))}
                    onChange={setSelected}
                />
                <Button type="primary" disabled={!selected.length} loading={change.isPending} onClick={() => change.mutate({ type: "invite", uids: selected })}>邀请</Button>
            </div>
            <div className="font-medium">已邀请</div>
            <div className="mt-2 max-h-64 divide-y divide-stone-200 overflow-auto dark:divide-stone-800">
                {members.data?.length ? members.data.map((member) => (
                    <div className="flex items-center justify-between gap-3 py-2" key={member.userUid}>
                        <span className="min-w-0 truncate">{describeCanvasShareRecipient(member)}</span>
                        <Button type="text" danger disabled={change.isPending} onClick={() => change.mutate({ type: "remove", uid: member.userUid })}>移除</Button>
                    </div>
                )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={members.isPending ? "正在加载" : members.isError ? "读取名单失败" : "暂无受邀成员"} />}
            </div>
        </Modal>
    );
}
