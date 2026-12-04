import { useMemo } from "react";

import type { CutConnectionState } from "../hooks/use-canvas-interactions";
import { getCanvasRenderDetail } from "../media/canvas-media-policy";
import type { CanvasConnection, CanvasNodeData } from "../types";
import { buildConnectionPathData, getConnectionCurve } from "../utils/canvas-connection-geometry";

// Values derived from the document for rendering. Nothing here changes state.

export function useCanvasBatchLayout(nodes: CanvasNodeData[], nodeById: Map<string, CanvasNodeData>) {
    const batchChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            if (node.metadata?.isBatchRoot) map.set(node.id, node.metadata.batchChildIds?.length || 0);
        });
        return map;
    }, [nodes]);
    const batchMotionById = useMemo(() => {
        const map = new Map<string, { x: number; y: number; index: number }>();
        nodes.forEach((node) => {
            const rootId = node.metadata?.batchRootId;
            if (!rootId) return;
            const root = nodeById.get(rootId);
            const index = root?.metadata?.batchChildIds?.indexOf(node.id) ?? 0;
            const stackX = root ? root.position.x + 34 + index * 14 : node.position.x;
            const stackY = root ? root.position.y + 14 + index * 8 : node.position.y;
            map.set(node.id, { x: stackX - node.position.x, y: stackY - node.position.y, index: Math.max(index, 0) });
        });
        return map;
    }, [nodeById, nodes]);
    return { batchChildCountById, batchMotionById };
}

export function useCanvasConnectionRendering({
    connections,
    visibleConnections,
    nodeById,
    activeNodeId,
    selectedConnectionId,
    cutConnectionState,
    viewportScale,
}: {
    connections: CanvasConnection[];
    visibleConnections: CanvasConnection[];
    nodeById: Map<string, CanvasNodeData>;
    activeNodeId: string | null;
    selectedConnectionId: string | null;
    cutConnectionState: CutConnectionState | null;
    viewportScale: number;
}) {
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        nodeIds.add(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            nodeIds.add(connection.fromNodeId);
            nodeIds.add(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections]);
    const canvasRenderDetail = getCanvasRenderDetail(viewportScale);
    const overviewInteractiveConnectionIds = useMemo(() => {
        const ids = new Set(relatedHighlight.connectionIds);
        if (selectedConnectionId) ids.add(selectedConnectionId);
        cutConnectionState?.connectionIds.forEach((id) => ids.add(id));
        return ids;
    }, [cutConnectionState, relatedHighlight.connectionIds, selectedConnectionId]);
    const overviewConnectionPaths = useMemo(() => {
        if (canvasRenderDetail !== "overview") return new Map<string, string>();
        return new Map(
            connections.flatMap((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                return from && to ? [[connection.id, getConnectionCurve(from, to).pathD] as const] : [];
            }),
        );
    }, [canvasRenderDetail, connections, nodeById]);
    const overviewConnectionPath = useMemo(() => {
        if (canvasRenderDetail !== "overview") return "";
        return buildConnectionPathData(
            visibleConnections.filter((connection) => !overviewInteractiveConnectionIds.has(connection.id)),
            nodeById,
            overviewConnectionPaths,
        );
    }, [canvasRenderDetail, nodeById, overviewConnectionPaths, overviewInteractiveConnectionIds, visibleConnections]);
    const renderedConnections = useMemo(
        () => (canvasRenderDetail === "overview" ? visibleConnections.filter((connection) => overviewInteractiveConnectionIds.has(connection.id)) : visibleConnections),
        [canvasRenderDetail, overviewInteractiveConnectionIds, visibleConnections],
    );
    return { relatedHighlight, canvasRenderDetail, overviewConnectionPath, renderedConnections };
}
