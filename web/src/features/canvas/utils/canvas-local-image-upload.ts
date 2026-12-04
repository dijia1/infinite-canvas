import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../types";

export function isLocalImageUploadNode(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Image && !node.metadata?.mediaId && Boolean(node.metadata?.localUploadState && node.metadata.storageKey);
}

export function excludeLocalUploadNodes<Document extends { nodes: CanvasNodeData[]; connections: CanvasConnection[] }>(document: Document): Document {
    const excludedNodeIds = new Set(document.nodes.filter(isLocalImageUploadNode).map((node) => node.id));
    if (!excludedNodeIds.size) return document;
    return {
        ...document,
        nodes: document.nodes.filter((node) => !excludedNodeIds.has(node.id)),
        connections: document.connections.filter((connection) => !excludedNodeIds.has(connection.fromNodeId) && !excludedNodeIds.has(connection.toNodeId)),
    };
}
