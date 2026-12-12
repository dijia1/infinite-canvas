"use client";

import type { ActionItem } from "./canvas-actions";
import type { HTMLAttributes } from "react";
import { CanvasToolButton, type CanvasToolButtonProps } from "./canvas-tools";

export function CanvasNodeToolbarShell({ children, ...props }: HTMLAttributes<HTMLDivElement>) {
    return (
        <div
            {...props}
            className={`z-[70] flex h-12 -translate-x-1/2 -translate-y-full items-center overflow-visible rounded-[18px] border border-black/10 bg-white text-[15px] text-[#242529] shadow-[0_8px_28px_rgba(15,23,42,.12)] ${props.className || "absolute"}`}
            onMouseDown={(event) => {
                event.stopPropagation();
                props.onMouseDown?.(event);
            }}
            onPointerDown={(event) => {
                if (event.button !== 1) event.stopPropagation();
                props.onPointerDown?.(event);
            }}
        >
            {children}
        </div>
    );
}

export function CanvasNodeToolbarAction(props: CanvasToolButtonProps) {
    return <CanvasToolButton {...props} floating />;
}

export function CanvasNodeActions({ items }: { items: ActionItem[] }) {
    return items.map(item => <CanvasNodeToolbarAction key={item.id}
        title={item.title ?? item.label} label={item.iconOnly ? undefined : item.label}
        icon={<item.icon className="size-4" />} danger={item.danger} loading={item.loading}
        hint={item.disabledReason} disabled={item.disabled} onClick={item.onClick} />);
}
