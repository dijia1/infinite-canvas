"use client";

import type { ActionItem } from "@/components/canvas/canvas-actions";
import { CanvasNodeToolbarShell, CanvasNodeActions } from "@/components/canvas/canvas-node-toolbar-shell";
import type { CanvasNodeData, ViewportTransform } from "../types";

type CanvasNodeHoverToolbarProps = {
    node: CanvasNodeData | null;
    items: ActionItem[];
    viewport: ViewportTransform;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
};

export function CanvasNodeHoverToolbar({ node, items, viewport, onKeep, onLeave }: CanvasNodeHoverToolbarProps) {
    if (!node || !items.length) return null;
    const left = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const top = viewport.y + node.position.y * viewport.k - 14;
    return (
        <CanvasNodeToolbarShell
            key={node.id}
            style={{ left, top }}
            onMouseEnter={() => onKeep(node.id)}
            onMouseLeave={onLeave}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <CanvasNodeActions items={items} />
        </CanvasNodeToolbarShell>
    );
}
