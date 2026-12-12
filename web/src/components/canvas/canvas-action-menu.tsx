"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ActionItem } from "./canvas-actions";

type Props = {
    menu: { x: number; y: number };
    items: ActionItem[];
    label: string;
    closeOnSelect?: boolean;
    onClose: () => void;
};

export function CanvasActionMenu({ menu, items, label, closeOnSelect = true, onClose }: Props) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const bounds = element.getBoundingClientRect();
        element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - bounds.width - 8))}px`;
        element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - bounds.height - 8))}px`;
    }, [menu, items]);
    useEffect(() => {
        const close = () => onClose();
        const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
        // Close before the canvas resets selection and synchronously replaces its listeners.
        const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } };
        window.addEventListener("pointerdown", outside, true);
        window.addEventListener("keydown", key, true);
        window.addEventListener("blur", close);
        return () => { window.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", close); };
    }, [onClose]);
    if (!items.length) return null;
    return createPortal(
        <div ref={ref} role="menu" aria-label={label} className="fixed z-[80] min-w-44 overflow-hidden rounded-xl border py-1 shadow-2xl"
            style={{ left: menu.x, top: menu.y, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()}>
            {items.map(item => (
                <button key={item.id} type="button" role="menuitem" disabled={item.disabled} aria-busy={item.loading}
                    title={item.disabledReason ?? item.title} onClick={() => { if (item.onClick() && closeOnSelect) onClose(); }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:opacity-80 disabled:cursor-default disabled:opacity-50"
                    style={{ color: item.danger ? "#f87171" : undefined }}>
                    {item.loading ? <LoaderCircle className="size-4 animate-spin" /> :
                        <item.icon className={item.active ? "size-4 fill-current text-amber-300" : "size-4"} />}
                    {item.label}
                </button>
            ))}
        </div>, document.body,
    );
}
