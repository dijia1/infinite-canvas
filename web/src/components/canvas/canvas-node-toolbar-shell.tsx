"use client";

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
