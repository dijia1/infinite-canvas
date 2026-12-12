"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type ListEvent = PointerEvent<HTMLDivElement>;
type SelectionRect = { left: number; top: number; width: number; height: number };

export function useMaterialSelection(category: string, items?: readonly { id: string }[]) {
    const { selectionStroke, selectionFill } = canvasThemes[useThemeStore((state) => state.theme)].canvas;
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [box, setBox] = useState<SelectionRect>();
    const boxDrag = useRef<{ x: number; y: number; base: Set<string>; moved: boolean } | null>(null);

    useEffect(() => {
        boxDrag.current = null;
        setBox(undefined);
        setSelected(previous => previous.size ? new Set() : previous);
    }, [category]);

    useEffect(() => {
        if (!items) return;
        setSelected(previous => {
            if (!previous.size) return previous;
            const available = new Set(items.map(item => item.id));
            const next = new Set([...previous].filter(id => available.has(id)));
            return next.size === previous.size ? previous : next;
        });
    }, [items]);

    const toggle = (id: string) => setSelected(previous => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });

    const beginBox = (event: ListEvent) => {
        const { currentTarget, target } = event;
        // Dropdowns render in a portal, but React still bubbles their pointer events here.
        if (event.button !== 0 || !(target instanceof Element) || !currentTarget.contains(target) || target.closest("[data-material-card], button, a, input, .ant-pagination, .ant-input-affix-wrapper")) return;
        boxDrag.current = { x: event.clientX, y: event.clientY, base: event.metaKey || event.ctrlKey ? selected : new Set(), moved: false };
        currentTarget.setPointerCapture(event.pointerId);
    };
    const moveBox = (event: ListEvent) => {
        const drag = boxDrag.current;
        if (!drag) return;
        const host = event.currentTarget;
        const left = Math.min(drag.x, event.clientX), right = Math.max(drag.x, event.clientX);
        const top = Math.min(drag.y, event.clientY), bottom = Math.max(drag.y, event.clientY);
        if (!drag.moved && right - left < 4 && bottom - top < 4) return;
        drag.moved = true;
        const bounds = host.getBoundingClientRect();
        setBox({ left: left - bounds.left + host.scrollLeft, top: top - bounds.top + host.scrollTop, width: right - left, height: bottom - top });
        const next = new Set(drag.base);
        for (const card of host.querySelectorAll<HTMLElement>("[data-material-card]")) {
            const id = card.dataset.materialCard;
            if (!id) continue;
            const rect = card.getBoundingClientRect();
            if (rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top) next.add(id);
        }
        setSelected(next);
    };
    const endBox = (event: ListEvent) => {
        const drag = boxDrag.current;
        if (!drag) return;
        boxDrag.current = null;
        setBox(undefined);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (!drag.moved) setSelected(drag.base);
    };

    return {
        selected, toggle, clear: () => setSelected(new Set()),
        deselect: (ids: ReadonlySet<string>) => setSelected(previous => new Set([...previous].filter(id => !ids.has(id)))),
        listProps: { onPointerDown: beginBox, onPointerMove: moveBox, onPointerUp: endBox, onPointerCancel: endBox },
        selectionBox: box ? <div aria-hidden className="pointer-events-none absolute z-10 border" style={{ ...box, borderColor: selectionStroke, background: selectionFill }} /> : null,
    };
}
