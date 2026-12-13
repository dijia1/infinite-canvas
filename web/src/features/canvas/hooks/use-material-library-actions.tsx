"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { App, Modal } from "antd";
import type { PublicImage } from "@/services/api/public-images";
import { createMaterialDownloadQueue, materialDownloadTarget } from "@/services/material-download";
import type { MediaAsset } from "@/stores/use-asset-store";
import { MaterialBatchBar } from "../components/material-batch-bar";
import { MaterialContextMenu, MaterialMenuItem, folderPath, type MaterialFolder } from "../components/material-folder-ui";
import { useMaterialDownloadStatus } from "./use-material-download-status";
import { useMaterialSelection } from "./use-material-selection";

type LibraryItem = MediaAsset | PublicImage;
type MaterialAction = "move" | "delete";

type Options<T extends LibraryItem> = {
    scope: string;
    items: readonly T[];
    folders: MaterialFolder[];
    canManage: boolean;
    onRename: (item: T) => void;
    onMove: (item: T, folderId?: string) => Promise<void>;
    onDelete: (item: T) => Promise<void>;
    onApplied: (action: MaterialAction, succeeded: ReadonlySet<string>) => Promise<void>;
};

// Replace only the previous success, leaving failures and progress messages visible.
export function showMaterialSuccess(message: ReturnType<typeof App.useApp>["message"], content: string) {
    message.success({ key: "material-library-success", content });
}

export function isSelectableMaterial(item: LibraryItem) {
    if (!("kind" in item)) return true;
    const state = item.metadata?.uploadState;
    return state !== "pending" && state !== "failed";
}

async function applyMaterialChanges<T extends LibraryItem>(items: readonly T[], apply: (item: T) => Promise<void>) {
    const succeeded = new Set<string>();
    const reasons = new Map<string, number>();
    for (const item of items) {
        try {
            await apply(item);
            succeeded.add(item.id);
        } catch (error) {
            const reason = error instanceof Error ? error.message : "操作失败";
            reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        }
    }
    return { succeeded, reasons };
}

export function useMaterialLibraryActions<T extends LibraryItem>({ scope, items, folders, canManage, onRename, onMove, onDelete, onApplied }: Options<T>) {
    const { message } = App.useApp();
    const selection = useMaterialSelection(scope, items);
    const [queue] = useState(createMaterialDownloadQueue);
    const { downloading, downloadDetails } = useMaterialDownloadStatus(queue);
    const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
    const [dialog, setDialog] = useState<{ action: MaterialAction; targets: T[] }>();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        setMenu(undefined);
        setDialog(undefined);
    }, [scope, canManage]);

    const selected = items.filter(item => selection.selected.has(item.id) && isSelectableMaterial(item));
    const current = menu && items.find(item => item.id === menu.id);
    const targets = current && !selection.selected.has(current.id) ? [current] : selected;
    const multiple = targets.length > 1;
    const download = (batch: T[]) => {
        setMenu(undefined);
        void queue.start(batch.map(materialDownloadTarget));
    };
    const ask = (action: MaterialAction, batch: T[]) => {
        setMenu(undefined);
        if (canManage && !busy && batch.length) setDialog({ action, targets: batch });
    };
    const submit = async (folderId?: string) => {
        if (!dialog || !canManage || busy) return;
        setBusy(true);
        try {
            const deleting = dialog.action === "delete";
            const { succeeded, reasons } = await applyMaterialChanges(dialog.targets, deleting ? onDelete : item => onMove(item, folderId));
            selection.deselect(succeeded);
            const summary = `已${deleting ? "删除" : "移动"} ${succeeded.size} 项`;
            if (reasons.size) {
                const failures = Array.from(reasons, ([reason, count]) => `${count} 项${reason}`);
                message.error([summary, ...failures].join("，"), 6);
            } else {
                showMaterialSuccess(message, summary);
            }
            if (succeeded.size) await onApplied(dialog.action, succeeded);
        } finally {
            setDialog(undefined);
            setBusy(false);
        }
    };
    const moving = dialog?.action === "move";
    return {
        selection,
        closeMenu: () => setMenu(undefined),
        openMenu: (item: T, event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            setMenu({ id: item.id, x: event.clientX, y: event.clientY });
        },
        controls: <>
            {downloadDetails && <div role="status" className="max-h-[30vh] shrink-0 space-y-2 overflow-y-auto border-t border-stone-200 px-4 py-3 text-xs dark:border-stone-800">{downloadDetails}</div>}
            <MaterialBatchBar count={selected.length} onClear={selection.clear} downloading={downloading} onDownload={() => download(selected)}
                onMove={canManage ? () => ask("move", selected) : undefined}
                onDelete={canManage ? () => ask("delete", selected) : undefined} />
            {current && <MaterialContextMenu position={menu}>
                {isSelectableMaterial(current) && <MaterialMenuItem disabled={downloading} onClick={() => download(targets)}>下载{multiple ? ` ${targets.length} 项` : ""}</MaterialMenuItem>}
                {canManage && <>
                    {!multiple && <MaterialMenuItem onClick={() => { setMenu(undefined); onRename(current); }}>重命名</MaterialMenuItem>}
                    <MaterialMenuItem onClick={() => ask("move", targets)}>{multiple ? `移动 ${targets.length} 项` : "移动到文件夹"}</MaterialMenuItem>
                    <MaterialMenuItem danger onClick={() => ask("delete", targets)}>删除{multiple ? ` ${targets.length} 项` : ""}</MaterialMenuItem>
                </>}
            </MaterialContextMenu>}
            {canManage && dialog && <Modal open title={moving ? "移动到文件夹" : "删除素材？"}
                cancelText="取消" okText="删除" okButtonProps={{ danger: true }} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
                onCancel={() => { if (!busy) setDialog(undefined); }} onOk={() => submit()} footer={moving ? null : undefined}>
                {moving ? <div className="grid max-h-[60vh] grid-cols-2 gap-2 overflow-y-auto">
                    {[undefined, ...folders].map(folder => <button key={folder?.id ?? ""} type="button" disabled={busy}
                        className="rounded border border-stone-200 px-3 py-2 text-left text-sm break-all hover:bg-stone-50 dark:border-stone-700 dark:hover:bg-stone-800"
                        onClick={() => submit(folder?.id)}>
                        {folder ? folderPath(folders, folder.id) : "根目录"}
                    </button>)}
                </div> : <p className="break-all">确认删除{dialog.targets.length === 1 ? `「${dialog.targets[0].title}」` : `选中的 ${dialog.targets.length} 项素材`}？删除后不可恢复。</p>}
            </Modal>}
        </>,
    };
}
