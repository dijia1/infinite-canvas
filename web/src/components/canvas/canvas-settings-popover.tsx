"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Settings2 } from "lucide-react";
import { Button } from "antd";

import { canvasSettingsPanelPosition } from "@/components/canvas/canvas-settings-select";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasSettingsPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";

// The trigger button and the anchored panel shared by the image and video
// settings. The panel follows the button on resize and scroll, and closes on
// a pointer press outside both.
export function CanvasSettingsPopover({
    summary,
    buttonClassName,
    buttonIcon,
    placement = "topLeft",
    onOpenChange,
    children,
}: {
    summary: ReactNode;
    buttonClassName: string;
    buttonIcon?: ReactNode;
    placement?: CanvasSettingsPlacement;
    onOpenChange?: (open: boolean) => void;
    children: ReactNode;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const updateOpen = (nextOpen: boolean) => {
        setOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
            onOpenChange?.(false);
        };

        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [onOpenChange, open]);

    const panelStyle =
        open && buttonRect
            ? ({
                  position: "fixed",
                  zIndex: 1200,
                  ...canvasSettingsPanelPosition(buttonRect, { width: window.innerWidth, height: window.innerHeight }, placement),
                  background: theme.toolbar.panel,
                  borderRadius: 18,
                  boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
                  overflow: "visible",
                  color: theme.node.text,
              } as const)
            : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button
                    size="small"
                    type="text"
                    className={buttonClassName}
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    icon={buttonIcon ?? <Settings2 className="size-3.5" />}
                    onClick={() => updateOpen(!open)}
                >
                    <span className="truncate">{summary}</span>
                </Button>
            </span>
            {panelStyle
                ? createPortal(
                      <div
                          ref={panelRef}
                          data-canvas-no-zoom
                          data-canvas-settings-popup-root
                          className="canvas-image-settings-popover"
                          style={panelStyle}
                          onPointerDown={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                          onWheel={(event) => event.stopPropagation()}
                      >
                          <div style={{ maxHeight: panelStyle.maxHeight, overflowY: "auto", padding: 18, borderRadius: "inherit" }}>{children}</div>
                      </div>,
                      document.body,
                  )
                : null}
        </>
    );
}
