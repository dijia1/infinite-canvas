import { clipboardImageFile } from "@/lib/clipboard-image";
import type { SetStateAction } from "react";

import { getNodeSpec } from "../constants";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "../types";
import { isLocalImageUploadNode } from "../utils/canvas-local-image-upload";
import { CANVAS_NODE_CLIPBOARD_TYPE, captureCanvasClipboard, decodeCanvasClipboard, encodeCanvasClipboard, placeCanvasClipboard, type CanvasClipboardGraph } from "../utils/canvas-node-clipboard";

function newNodeId(type: CanvasNodeType) {
    return `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createCanvasNode(type: CanvasNodeType, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getNodeSpec(type);
    return {
        id: newNodeId(type),
        type,
        title: spec.title,
        position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
        width: spec.width,
        height: spec.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

export type CanvasNodeInsertion = (node: CanvasNodeData, options: { openDialog: boolean; dismissMenu?: boolean }) => void;

type NodeEditingOptions = {
    getNodes: () => CanvasNodeData[];
    getCanvasCenter: () => Position;
    createInteractionNode: (type: CanvasNodeType, position: Position) => CanvasNodeData;
    insertNode: CanvasNodeInsertion;
    setNodes: (update: SetStateAction<CanvasNodeData[]>) => void;
    setConnections: (update: SetStateAction<CanvasConnection[]>) => void;
    discardLocalImageUploads: (nodes: CanvasNodeData[]) => void;
    onNodesRemoved: (ids: Set<string>, removed: CanvasNodeData[]) => void;
    warn: (message: string) => void;
};

export function createCanvasNodeEditing(options: NodeEditingOptions) {
    function createNode(type: CanvasNodeType, position = options.getCanvasCenter()) {
        const node = options.createInteractionNode(type, position);
        options.insertNode(node, { openDialog: type !== CanvasNodeType.Text });
    }

    function deleteNodes(ids: ReadonlySet<string>) {
        if (!ids.size) return;
        const current = options.getNodes();
        const allIds = new Set(ids);
        for (const node of current) {
            if (ids.has(node.id)) node.metadata?.batchChildIds?.forEach((id) => allIds.add(id));
        }
        const removed = current.filter((node) => allIds.has(node.id));
        options.discardLocalImageUploads(removed);
        options.setNodes((prev) => {
            const remaining = prev.filter((node) => !allIds.has(node.id));
            return remaining.map((node) => {
                const meta = node.metadata;
                const childIds = meta?.batchChildIds?.filter((id) => !allIds.has(id));
                if (!meta?.isBatchRoot || childIds?.length === meta.batchChildIds?.length) return node;
                const primaryImageId = childIds?.includes(meta.primaryImageId || "") ? meta.primaryImageId : childIds?.[0];
                const primary = remaining.find((item) => item.id === primaryImageId)?.metadata;
                return {
                    ...node,
                    metadata: {
                        ...meta,
                        batchChildIds: childIds,
                        primaryImageId,
                        content: primary?.content || meta.content,
                        naturalWidth: primary?.naturalWidth || meta.naturalWidth,
                        naturalHeight: primary?.naturalHeight || meta.naturalHeight,
                    },
                };
            });
        });
        options.setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
        options.onNodesRemoved(allIds, removed);
    }

    function duplicateNode(id: string) {
        const source = options.getNodes().find((node) => node.id === id);
        if (!source) return;
        if (isLocalImageUploadNode(source)) {
            options.warn("图片正在上传，完成后再复制");
            return;
        }
        options.insertNode({
            ...source,
            id: newNodeId(source.type),
            title: `${source.title} Copy`,
            position: { x: source.position.x + 36, y: source.position.y + 36 },
        }, { openDialog: true });
    }

    return { createNode, deleteNodes, duplicateNode };
}

type ClipboardOptions = {
    scope: string | null;
    isNodeDragging: boolean;
    getGraph: () => CanvasClipboardGraph;
    getSelection: () => ReadonlySet<string>;
    isVideoUploadPending: (id: string) => boolean;
    getCanvasCenter: () => Position;
    insertNode: CanvasNodeInsertion;
    createImageFileNode: (file: File, position: Position) => Promise<unknown>;
    commitPaste: (graph: CanvasClipboardGraph) => void;
    message: { error: (text: string) => void; warning: (text: string) => void; success: (text: string) => void };
};

export function createCanvasClipboardEditing(options: ClipboardOptions) {
    const { scope, message } = options;
    function copy(clipboard: DataTransfer) {
        const selected = options.getSelection();
        if (!scope || !selected.size || options.isNodeDragging) return false;
        const { graph, skipped } = captureCanvasClipboard(options.getGraph(), selected, options.isVideoUploadPending);
        if (!graph.nodes.length) {
            if (skipped) message.warning("请等图片或视频保存后再复制");
            return false;
        }
        try {
            clipboard.setData(CANVAS_NODE_CLIPBOARD_TYPE, encodeCanvasClipboard(graph, scope));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "无法复制画布节点");
            return false;
        }
        if (skipped) message.warning(`已复制 ${graph.nodes.length} 个节点，跳过 ${skipped} 个未保存的素材`);
        else message.success(`已复制 ${graph.nodes.length} 个节点`);
        return true;
    }

    function paste(clipboard: DataTransfer) {
        if (options.isNodeDragging) return false;
        if (clipboard.types.includes(CANVAS_NODE_CLIPBOARD_TYPE)) {
            if (scope) {
                let graph: CanvasClipboardGraph;
                try {
                    graph = placeCanvasClipboard(decodeCanvasClipboard(clipboard.getData(CANVAS_NODE_CLIPBOARD_TYPE), scope), options.getCanvasCenter());
                } catch (error) {
                    message.warning(error instanceof Error ? error.message : "无法粘贴画布节点");
                    return true;
                }
                options.commitPaste(graph);
                message.success(`已粘贴 ${graph.nodes.length} 个节点`);
            }
            return true;
        }
        const image = clipboardImageFile(clipboard.items) || Array.from(clipboard.files).find((file) => file.type.startsWith("image/"));
        if (image) {
            void options.createImageFileNode(image, options.getCanvasCenter()).then(() => message.success("已从剪贴板添加图片"), () => undefined);
            return true;
        }
        const text = clipboard.getData("text/plain").trim();
        if (!text) return false;
        const node = createCanvasNode(CanvasNodeType.Text, options.getCanvasCenter(), { content: text, status: "success" });
        options.insertNode({ ...node, title: text.slice(0, 32) || "剪切板文本" }, { openDialog: true, dismissMenu: true });
        message.success("已从剪贴板添加文本");
        return true;
    }
    return { copy, paste };
}
