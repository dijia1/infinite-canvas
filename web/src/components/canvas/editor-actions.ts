import { Copy, ClipboardPaste, Eraser, Group, Hand, Home, Image, Redo2, Save, Settings2, SquareDashed, Trash2, Type, Undo2, Upload, Video, X } from "lucide-react";
import { useCanvasActions, type ActionPlace, type CanvasAction } from "./canvas-actions";
import { useCanvasKeyboard } from "./use-canvas-keyboard";

type EditorOptions = {
    readOnly: boolean;
    selectedCount: number;
    homeLabel: string;
    home: () => void;
    canUndo: boolean;
    canRedo: boolean;
    undo: () => void;
    redo: () => void;
    deselect: () => void;
    addText: () => void;
    addImage: () => void;
    addVideo: () => void;
    addConfig: () => void;
    addFrame?: () => void;
    upload: () => void;
    headerUpload?: boolean;
    frameLabel?: string;
    deleteSelection: () => void;
    clear: () => void;
    selectAll?: () => void;
    escape: () => void;
    save?: () => void;
    saveLabel?: string;
    shortcutsBlocked?: boolean;
} & (
    | { clipboard: "native"; copy: (data: DataTransfer) => boolean; paste: (data: DataTransfer) => boolean }
    | { clipboard: "internal"; copy: () => boolean; paste: () => boolean }
);

export function editorActions(options: EditorOptions): CanvasAction[] {
    const locked = options.readOnly ? "当前为只读模式" : undefined;
    const selected = options.selectedCount > 0;
    return [
        { id: "home", label: options.homeLabel, icon: Home, places: ["navigation"], run: options.home },
        { id: "deselect", label: "移动/选择", icon: Hand, places: ["history"], active: !selected, run: options.deselect },
        { id: "undo", label: "撤销", shortcut: "⌘ Z", icon: Undo2, places: ["history", "header", "shortcut"],
            disabledReason: locked || (!options.canUndo ? "暂无可撤销的操作" : undefined), run: options.undo },
        { id: "redo", label: "重做", shortcut: "⌘ ⇧ Z / ⌘ Y", icon: Redo2, places: ["history", "header", "shortcut"],
            disabledReason: locked || (!options.canRedo ? "暂无可重做的操作" : undefined), run: options.redo },
        { id: "addText", label: "文本", icon: Type, places: ["insert"], disabledReason: locked, run: options.addText },
        { id: "addImage", label: "图片", icon: Image, places: ["insert"], disabledReason: locked, run: options.addImage },
        { id: "addVideo", label: "视频", icon: Video, places: ["insert"], disabledReason: locked, run: options.addVideo },
        { id: "addConfig", label: "生成配置", icon: Settings2, places: ["insert"], disabledReason: locked, run: options.addConfig },
        { id: "addFrame", label: "包裹框", headerLabel: options.frameLabel, icon: Group, places: ["insert", "header"], visible: !!options.addFrame, disabledReason: locked, run: () => options.addFrame?.() },
        { id: "upload", label: "上传图片", headerLabel: "导入图片", icon: Upload, places: options.headerUpload ? ["insert", "header"] : ["insert"], disabledReason: locked, run: options.upload },
        { id: "delete", label: "删除选中", icon: Trash2, places: ["remove", "shortcut"], visible: selected, danger: true, disabledReason: locked, run: options.deleteSelection },
        { id: "clear", label: "清空画布", icon: Eraser, places: ["remove"], danger: true, disabledReason: locked, run: options.clear },
        { id: "copy", label: "复制", icon: Copy, places: ["shortcut"], disabledReason: locked,
            run: data => options.clipboard === "native" ? !!data && options.copy(data) : options.copy() },
        { id: "paste", label: "粘贴", icon: ClipboardPaste, places: ["shortcut"], disabledReason: locked,
            run: data => options.clipboard === "native" ? !!data && options.paste(data) : options.paste() },
        { id: "selectAll", label: "全选", icon: SquareDashed, places: ["shortcut"], visible: !!options.selectAll, disabledReason: locked, run: () => options.selectAll?.() },
        { id: "save", label: options.saveLabel ?? "立即保存", icon: Save, places: ["header", "shortcut"], visible: !!options.save, disabledReason: locked, run: () => options.save?.() },
        { id: "escape", label: "取消", icon: X, places: ["shortcut"], run: options.escape },
    ];
}

export function useEditorActions(options: EditorOptions) {
    const actions = editorActions(options);
    const { items, execute } = useCanvasActions<void>(() => actions);
    useCanvasKeyboard({
        clipboard: options.clipboard,
        blocked: options.shortcutsBlocked,
        execute: (id, data) => execute(undefined, "shortcut", id, data),
    });
    return (place: ActionPlace) => items(undefined, place);
}
