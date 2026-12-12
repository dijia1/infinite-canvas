import { useEffect, useLayoutEffect, useRef } from "react";
import { isEditableTarget } from "@/lib/editable-target";
import type { ActionId } from "./canvas-actions";

type KeyboardOptions = {
    clipboard: "native" | "internal";
    blocked?: boolean;
    execute: (id: ActionId, data?: DataTransfer) => boolean;
};

function editing(target: EventTarget | null) {
    return isEditableTarget(target) || target instanceof HTMLSelectElement;
}

export function useCanvasKeyboard(options: KeyboardOptions) {
    const current = useRef(options);
    useLayoutEffect(() => { current.current = options; });
    useEffect(() => {
        function ignore(event: Event) {
            return event.defaultPrevented || editing(event.target) || editing(document.activeElement) ||
                document.querySelector(".ant-modal-wrap:not([style*='display: none']),.ant-drawer-open");
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.repeat || ignore(event)) return;
            const { execute, clipboard, blocked } = current.current;
            const key = event.key.toLowerCase();
            let id: ActionId | undefined;
            if (key === "escape") id = "escape";
            else if (blocked) return;
            else if (key === "delete" || key === "backspace") id = "delete";
            else if ((event.metaKey || event.ctrlKey) && !event.altKey) {
                if (key === "z") id = event.shiftKey ? "redo" : "undo";
                if (key === "y") id = "redo";
                if (key === "a") id = "selectAll";
                if (key === "s") id = "save";
                if (clipboard === "internal" && window.getSelection()?.isCollapsed !== false) {
                    if (key === "c") id = "copy";
                    if (key === "v") id = "paste";
                }
            }
            if (id && execute(id)) event.preventDefault();
        };
        const handleClipboard = (event: ClipboardEvent) => {
            const { execute, clipboard, blocked } = current.current;
            if (clipboard !== "native" || blocked || !event.clipboardData || ignore(event) ||
                window.getSelection()?.isCollapsed === false) return;
            if (execute(event.type === "copy" ? "copy" : "paste", event.clipboardData)) event.preventDefault();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("copy", handleClipboard);
        window.addEventListener("paste", handleClipboard);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("copy", handleClipboard);
            window.removeEventListener("paste", handleClipboard);
        };
    }, []);
}
