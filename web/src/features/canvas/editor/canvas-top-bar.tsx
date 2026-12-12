import type { ReactNode } from "react";
import { Images, Plus, Trash2 } from "lucide-react";

import type { ActionItem } from "@/components/canvas/canvas-actions";
import { CanvasEditorTopBar } from "@/components/canvas/canvas-editor-top-bar";
import { CanvasBootstrapFeedback, CanvasSyncFeedback } from "../components/canvas-sync-feedback";

export function CanvasTopBar({
    title,
    projectId,
    pendingDocument,
    occupied,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    onProjects,
    onCreateProject,
    onDeleteProject,
    headerItems,
    actions,
}: {
    title: string;
    projectId: string;
    pendingDocument: boolean;
    occupied: boolean;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    headerItems: ActionItem[];
    actions?: ReactNode;
}) {
    return <CanvasEditorTopBar
        actions={actions}
        title={title} titleDraft={titleDraft} editing={isTitleEditing}
        onDraftChange={onTitleDraftChange} onStartEditing={onStartTitleEditing}
        onFinishEditing={onFinishTitleEditing} onCancelEditing={onCancelTitleEditing}
        status={<><CanvasBootstrapFeedback /><CanvasSyncFeedback projectId={projectId} pendingDocument={pendingDocument} occupied={occupied} /></>}
        menu={{ items: [
            { key: "projects", icon: <Images className="size-4" />, label: "我的画布", onClick: onProjects },
            { type: "divider" },
            { key: "new", icon: <Plus className="size-4" />, label: "新建画布", onClick: onCreateProject },
            { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除当前画布", onClick: onDeleteProject },
            { type: "divider" },
            ...headerItems.map(item => ({
                key: item.id, icon: <item.icon className="size-4" />, disabled: item.disabled, onClick: item.onClick,
                label: item.shortcut ? <MenuLabel text={item.label} shortcut={item.shortcut} /> : item.label,
            })),
        ] }}
    />;
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}
