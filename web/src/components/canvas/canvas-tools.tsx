"use client";

import { Tooltip } from "antd";
import { LoaderCircle } from "lucide-react";
import type { CSSProperties, MouseEventHandler, ReactNode } from "react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasToolButtonProps = {
    title: string;
    icon: ReactNode;
    label?: string;
    hint?: string;
    active?: boolean;
    disabled?: boolean;
    loading?: boolean;
    danger?: boolean;
    onClick?: MouseEventHandler<HTMLButtonElement>;
};

// Keep the wrapper interactive so disabled controls can still explain why.
export function CanvasToolButton({ title, icon, label, hint, active, disabled, loading, danger, onClick, floating }: CanvasToolButtonProps & { floating?: boolean }) {
    const blocked = Boolean(disabled || loading);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const style = {
        "--tool-hover": floating ? "#f0f0f1" : theme.toolbar.itemHover,
        "--tool-active": floating ? "#eeeeef" : theme.toolbar.activeBg,
        color: danger ? (floating ? "#c62828" : theme.toolbar.danger) : floating ? "#242529" : active ? theme.toolbar.activeText : theme.toolbar.item,
    } as CSSProperties;
    return (
        <Tooltip title={hint || title} placement="top" trigger={["hover", "focus"]} mouseEnterDelay={0.2} zIndex={1070}>
            <span
                className="inline-flex shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-blue-500"
                tabIndex={blocked && hint ? 0 : undefined}
                onMouseDown={(event) => {
                    if (event.button === 0) event.stopPropagation();
                }}
                onPointerDown={(event) => {
                    if (event.button === 0) event.stopPropagation();
                }}
                onClick={(event) => event.stopPropagation()}
            >
                <button
                    type="button"
                    disabled={blocked}
                    aria-label={title}
                    aria-description={hint}
                    aria-busy={loading || undefined}
                    aria-pressed={active}
                    onClick={onClick}
                    style={style}
                    className={`group/tool inline-flex cursor-pointer items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-blue-500 disabled:pointer-events-none disabled:opacity-45 ${floating ? "h-12 px-1.5" : "h-8"}`}
                >
                    <span
                        className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg transition-colors group-hover/tool:bg-(--tool-hover) ${active ? "bg-(--tool-active)" : ""} ${floating ? "h-9 min-w-9" : "h-8 min-w-8 text-sm"} ${label ? "px-2.5" : ""}`}
                    >
                        {loading ? <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> : icon}
                        {label && <span>{label}</span>}
                        {label && hint && !blocked && <span className="opacity-65">{hint}</span>}
                    </span>
                </button>
            </span>
        </Tooltip>
    );
}

export function CanvasToolGroup({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div role="group" aria-label={label} className="canvas-tool-group flex shrink-0 items-center gap-1">
            {children}
        </div>
    );
}

export function CanvasDock({ label, children }: { label: string; children: ReactNode }) {
    const { toolbar } = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <div
            role="group"
            aria-label={label}
            data-canvas-no-zoom
            className="thin-scrollbar pointer-events-auto flex h-14 max-w-full items-center gap-1 overflow-x-auto rounded-xl border px-2 backdrop-blur [&>*]:shrink-0"
            style={{ background: toolbar.panel, borderColor: toolbar.border, color: toolbar.item, boxShadow: toolbar.shadow, "--tool-divider": toolbar.border } as CSSProperties}
            onPointerDown={(event) => {
                if (event.button === 0) event.stopPropagation();
            }}
            onMouseDown={(event) => {
                if (event.button === 0) event.stopPropagation();
            }}
        >
            {children}
        </div>
    );
}
