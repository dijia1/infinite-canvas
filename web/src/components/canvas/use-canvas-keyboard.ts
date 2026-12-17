import { useEffect, useLayoutEffect, useRef } from "react";
import { isClipboardEditor, isEditableTarget } from "@/lib/editable-target";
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
        function ignore(event: Event, clipboardCommand = false) {
            const ownsInput = clipboardCommand && current.current.clipboard === "native" ? isClipboardEditor : editing;
            return event.defaultPrevented || ownsInput(event.target) || ownsInput(document.activeElement) ||
                document.querySelector(".ant-modal-wrap:not([style*='display: none']),.ant-drawer-open");
        }
        let pending: "c" | "v" | undefined;
        const cancelPending = () => { pending = undefined; };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.repeat) return;
            const { execute, clipboard, blocked } = current.current;
            const key = event.key.toLowerCase();
            const command = (event.metaKey || event.ctrlKey) && !event.altKey;
            const clipboardCommand = command && (key === "c" || key === "v");
            if (ignore(event, clipboardCommand)) return;
            let id: ActionId | undefined;
            if (key === "escape") id = "escape";
            else if (blocked) return;
            else if (key === "delete" || key === "backspace") id = "delete";
            else if (command) {
                if (key === "z") id = event.shiftKey ? "redo" : "undo";
                if (key === "y") id = "redo";
                if (key === "a") id = "selectAll";
                if (key === "s") id = "save";
                if (clipboardCommand && window.getSelection()?.isCollapsed !== false) {
                    if (clipboard === "internal") id = key === "c" ? "copy" : "paste";
                    else if (!event.shiftKey) pending = key;
                }
            }
            if (id && execute(id)) event.preventDefault();
        };
        // Let the browser supply external content first. Only synthesize a command
        // when the entire key press finished without a native clipboard event.
        const handleKeyUp = (event: KeyboardEvent) => {
            if (!pending || event.key.toLowerCase() !== pending) return;
            const id = pending === "c" ? "copy" : "paste";
            cancelPending();
            const { execute, clipboard, blocked } = current.current;
            if (clipboard === "native" && !blocked && !event.isComposing && !ignore(event, true) && window.getSelection()?.isCollapsed !== false) execute(id);
        };
        const handleClipboard = (event: ClipboardEvent) => {
            const { execute, clipboard, blocked } = current.current;
            if (clipboard !== "native" || blocked || ignore(event, true) || window.getSelection()?.isCollapsed === false) return;
            if (execute(event.type === "copy" ? "copy" : "paste", event.clipboardData ?? undefined)) event.preventDefault();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", cancelPending);
        // Even a paste consumed by a child control must cancel the keyup fallback.
        window.addEventListener("copy", cancelPending, true);
        window.addEventListener("paste", cancelPending, true);
        window.addEventListener("copy", handleClipboard);
        window.addEventListener("paste", handleClipboard);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", cancelPending);
            window.removeEventListener("copy", cancelPending, true);
            window.removeEventListener("paste", cancelPending, true);
            window.removeEventListener("copy", handleClipboard);
            window.removeEventListener("paste", handleClipboard);
        };
    }, []);
}
