"use client";

import { Alert, Button, Modal } from "antd";
import { useState } from "react";

import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasStore } from "../stores/use-canvas-store";
import { useCanvasUiStore } from "../stores/use-canvas-ui-store";

type DeleteConfirmationProps = {
    ids: string[];
    onChange: (ids: string[]) => void;
    onDeleted?: () => void;
    sharedIds?: ReadonlySet<string>;
};

export function CanvasProjectDeleteConfirmation({ ids, onChange, onDeleted, sharedIds }: DeleteConfirmationProps) {
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const deleteProjectsConfirmed = useCanvasStore((state) => state.deleteProjectsConfirmed);
    const cleanupImages = useAssetStore((state) => state.cleanupImages);

    const cancel = () => {
        if (deleting) return;
        setError(null);
        onChange([]);
    };
    const confirm = async () => {
        if (deleting) return;
        setDeleting(true);
        setError(null);
        try {
            const { deleted, failed } = await deleteProjectsConfirmed(ids);
            if (deleted.length) cleanupImages();
            onChange(failed.map(({ id }) => id));
            if (failed.length) {
                const reason = failed[0].reason;
                setError(ids.length === 1 ? reason : `已删除 ${deleted.length} 张，失败 ${failed.length} 张。${reason}`);
            } else {
                onDeleted?.();
            }
        } finally {
            setDeleting(false);
        }
    };

    return (
        <Modal
            title={onDeleted ? "删除当前画布？" : "删除画布？"}
            open={ids.length > 0}
            centered
            onCancel={cancel}
            closable={!deleting}
            keyboard={!deleting}
            mask={{ closable: !deleting }}
            footer={
                <>
                    <Button disabled={deleting} onClick={cancel}>取消</Button>
                    <Button danger type="primary" loading={deleting} aria-label={deleting ? "删除中" : "删除"} onClick={() => void confirm()}>
                        {deleting ? "删除中" : "删除"}
                    </Button>
                </>
            }
        >
            <p className="text-sm text-stone-500">将删除 {ids.length} 个画布，里面的节点和连线也会一起移除。{ids.some((id) => sharedIds?.has(id)) ? "受邀成员将无法再访问被删除的共享画布。" : null}</p>
            {error ? <Alert className="mt-3" type="error" showIcon title={error} /> : null}
        </Modal>
    );
}

export function CanvasDeleteProjectsDialog({ sharedIds }: { sharedIds?: ReadonlySet<string> } = {}) {
    const ids = useCanvasUiStore((state) => state.deleteProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    return <CanvasProjectDeleteConfirmation ids={ids} onChange={setDeleteIds} sharedIds={sharedIds} />;
}
