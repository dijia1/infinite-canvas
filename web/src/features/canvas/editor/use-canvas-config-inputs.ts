import { useMemo } from "react";

import { imageInputLabel } from "@/lib/generation-input-order";

import { buildNodeGenerationInputs, type NodeGenerationInput } from "../components/canvas-node-generation";
import type { CanvasMaskResources } from "../image-mask/mask-resources";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../types";
import { getInputSummary } from "../utils/canvas-generation-utils";

type ConfigInputBadge = {
    kind: "image" | "text";
    index: number;
    configNodeId: string;
    label: string;
};

// The inputs of every config node, and the numbered badges of the config
// node that is being previewed, edited or pointed at.
export function useCanvasConfigInputs({
    nodes,
    connections,
    maskResources,
    nodeById,
    configPreviewImageIds,
    dialogNodeId,
    activeNodeId,
}: {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    maskResources: CanvasMaskResources;
    nodeById: Map<string, CanvasNodeData>;
    configPreviewImageIds: Record<string, string[]>;
    dialogNodeId: string | null;
    activeNodeId: string | null;
}) {
    const focusedConfigNodeId = useMemo(() => {
        const previewConfig = Object.keys(configPreviewImageIds).find((id) => nodeById.has(id));
        if (previewConfig) return previewConfig;
        const dialogNode = dialogNodeId ? nodeById.get(dialogNodeId) : null;
        if (dialogNode?.type === CanvasNodeType.Config) return dialogNode.id;
        const activeNode = activeNodeId ? nodeById.get(activeNodeId) : null;
        if (activeNode?.type === CanvasNodeType.Config) return activeNode.id;
        return null;
    }, [activeNodeId, dialogNodeId, nodeById, configPreviewImageIds]);

    const configInputsById = useMemo(() => {
        const map = new Map<string, NodeGenerationInput[]>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Config) return;
            map.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections, maskResources));
        });
        return map;
    }, [connections, nodes, maskResources]);
    const promptVideoReferences = useMemo(() => {
        if (!dialogNodeId || nodeById.get(dialogNodeId)?.type !== CanvasNodeType.Video) return;
        return buildNodeGenerationInputs(dialogNodeId, nodes, connections).flatMap(({ video }) =>
            video ? [{ mediaId: video.mediaId, duration: video.duration }] : [],
        );
    }, [dialogNodeId, nodeById, nodes, connections]);
    const focusedConfigInputBadges = useMemo(() => {
        const map = new Map<string, ConfigInputBadge>();
        if (!focusedConfigNodeId) return map;
        const inputs = configInputsById.get(focusedConfigNodeId) || [];
        let imageIndex = 0;
        let textIndex = 0;
        inputs.forEach((input) => {
            if (input.type === "image") {
                imageIndex += 1;
                map.set(input.nodeId, { kind: "image", index: imageIndex, configNodeId: focusedConfigNodeId, label: imageInputLabel(imageIndex - 1) });
                return;
            }
            if (input.type === "text") {
                textIndex += 1;
                map.set(input.nodeId, { kind: "text", index: textIndex, configNodeId: focusedConfigNodeId, label: `文本 ${textIndex}` });
            }
        });
        return map;
    }, [configInputsById, focusedConfigNodeId]);
    const configInputPanelMetaById = useMemo(() => {
        const map = new Map<string, { summary: { textCount: number; imageCount: number }; version: string }>();
        configInputsById.forEach((inputs, nodeId) => {
            const summary = getInputSummary(inputs);
            const version = inputs.map((input) => {
                const key = `${input.type}:${input.nodeId}:${input.title}`;
                if (input.type === "video") return `${key}:${input.video?.mediaId ?? ""}:${input.video?.duration ?? ""}`;
                if (input.type === "image") return `${key}:${input.image?.storageKey || `inline:${input.image?.dataUrl?.length || 0}`}`;
                return `${key}:${input.text || ""}`;
            }).join("|");
            map.set(nodeId, { summary, version });
        });
        return map;
    }, [configInputsById]);
    return { configInputsById, focusedConfigInputBadges, configInputPanelMetaById, promptVideoReferences };
}
