import type { ReactNode } from "react";
import { Images, Plus, Redo2, Trash2, Undo2, Upload } from "lucide-react";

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
    canUndo,
    canRedo,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onImportImage,
    onUndo,
    onRedo,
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
    canUndo: boolean;
    canRedo: boolean;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    onImportImage: () => void;
    onUndo: () => void;
    onRedo: () => void;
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
            { key: "import", icon: <Upload className="size-4" />, label: "导入图片", onClick: onImportImage },
            { type: "divider" },
            { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text="撤销" shortcut="⌘ Z" />, onClick: onUndo },
            { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text="重做" shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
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
