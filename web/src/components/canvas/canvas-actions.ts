import { useCallback, useLayoutEffect, useRef } from "react";
import type { LucideIcon } from "lucide-react";

export type ActionId =
    | "download" | "downloadImages" | "downloadVideos" | "sound" | "preview" | "favorite"
    | "edit" | "smaller" | "larger" | "generate" | "retry" | "trim" | "crop" | "mask" | "upload"
    | "duplicate" | "delete" | "copy" | "paste" | "undo" | "redo" | "selectAll" | "escape" | "save"
    | "home" | "deselect" | "addText" | "addImage" | "addVideo" | "addConfig" | "addFrame" | "clear";

export type ActionPlace = "toolbar" | "menu" | "card" | "header" | "shortcut" | "navigation" | "history" | "insert" | "remove";

export interface CanvasAction {
    id: ActionId;
    label: string;
    title?: string;
    shortcut?: string;
    headerLabel?: string;
    icon: LucideIcon;
    places: readonly ActionPlace[];
    visible?: boolean;
    disabledReason?: string;
    loading?: boolean;
    danger?: boolean;
    active?: boolean;
    iconOnly?: boolean;
    run: (clipboard?: DataTransfer) => void | boolean;
}

export type ActionItem = Omit<CanvasAction, "run" | "places" | "visible"> & {
    disabled: boolean;
    onClick: () => boolean;
};

export function actionsAt(actions: CanvasAction[], place: ActionPlace) {
    return actions.filter(action => action.visible !== false && action.places.includes(place));
}

export function runCanvasAction(actions: CanvasAction[], place: ActionPlace, id: ActionId, clipboard?: DataTransfer) {
    const action = actionsAt(actions, place).find(item => item.id === id);
    if (!action || action.disabledReason || action.loading) return false;
    return action.run(clipboard) !== false;
}

// A rendered menu can outlive its selection, node data or edit lease. Only keep the target ID.
export function useCanvasActions<T>(resolve: (target: T, place: ActionPlace) => CanvasAction[]) {
    const current = useRef(resolve);
    useLayoutEffect(() => { current.current = resolve; });
    const execute = useCallback((target: T, place: ActionPlace, id: ActionId, clipboard?: DataTransfer) =>
        runCanvasAction(current.current(target, place), place, id, clipboard), []);
    const items = (target: T, place: ActionPlace): ActionItem[] =>
        actionsAt(resolve(target, place), place).map(({ run, places, visible, ...item }) => ({
            ...item,
            label: place === "header" && item.headerLabel ? item.headerLabel : item.label,
            disabled: Boolean(item.disabledReason || item.loading),
            onClick: () => execute(target, place, item.id),
        }));
    return { items, execute };
}
