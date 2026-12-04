import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "../types";

export type CanvasImageNodeWithReference = CanvasNodeData & {
    type: CanvasNodeType.Image;
    metadata: CanvasNodeMetadata;
};

export function hasCanvasImage(node: CanvasNodeData | null | undefined): node is CanvasImageNodeWithReference {
    return node?.type === CanvasNodeType.Image && [node.metadata?.mediaId, node.metadata?.publicImageId, node.metadata?.storageKey, node.metadata?.content].some((value) => Boolean(value?.trim()));
}
