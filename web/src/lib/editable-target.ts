export function isEditableTarget(target: EventTarget | null) {
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

export function isClipboardEditor(target: EventTarget | null) {
    if (target instanceof HTMLInputElement) {
        if (target.type === "range" || target.type === "radio" || target.type === "checkbox") return false;
        // A closed Ant Design Select keeps focus on an empty read-only input.
        if (target.readOnly && !target.value && target.getAttribute("role") === "combobox" && target.getAttribute("aria-expanded") === "false") return false;
    }
    return isEditableTarget(target) || target instanceof HTMLSelectElement;
}
