import { useLayoutEffect, useMemo, useRef } from "react";

import { imageInputLabel } from "@/lib/generation-input-order";

import { generationInputsFromSources, orderedSources, type NodeGenerationInput } from "../components/canvas-node-generation";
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
    incident,
    maskResources,
    nodeById,
    configPreviewImageIds,
    dialogNodeId,
    activeNodeId,
}: {
    nodes: CanvasNodeData[];
    incident: ReadonlyMap<string, CanvasConnection[]>;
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

    const previous = useRef<ReturnType<typeof deriveConfigInputs>>(undefined);
    const derived = useMemo(() => deriveConfigInputs(nodes, nodeById, incident, maskResources, previous.current),
        [nodes, nodeById, incident, maskResources]);
    useLayoutEffect(() => { previous.current = derived; }, [derived]);
    const { configInputsById, configInputPanelMetaById } = derived;
    const promptVideoReferences = useMemo(() => {
        if (!dialogNodeId || nodeById.get(dialogNodeId)?.type !== CanvasNodeType.Video) return;
        return orderedSources(dialogNodeId, nodeById, incident)
            .filter(node => node.type === CanvasNodeType.Video)
            .map(node => ({ mediaId: node.metadata?.mediaId, duration: node.metadata?.duration }));
    }, [dialogNodeId, nodeById, incident]);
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
    return { configInputsById, focusedConfigInputBadges, configInputPanelMetaById, promptVideoReferences };
}

type InputPanel = { summary: ReturnType<typeof getInputSummary>; version: string; revision: number };
type DerivedInputs = {
    sources: Map<string, CanvasNodeData[]>;
    masks: CanvasMaskResources;
    configInputsById: Map<string, NodeGenerationInput[]>;
    configInputPanelMetaById: Map<string, InputPanel>;
};

function inputVersion(inputs: NodeGenerationInput[]) {
    return inputs.map(input => {
        const key = `${input.type}:${input.nodeId}:${input.title}`;
        if (input.type === "video") return `${key}:${input.video?.mediaId ?? ""}:${input.video?.duration ?? ""}`;
        if (input.type === "image") return `${key}:${input.image?.mediaId ?? ""}:${input.image?.storageKey ?? ""}:${input.image?.dataUrl?.length ?? 0}`;
        return `${key}:${input.text || ""}`;
    }).join("|");
}

// Only input data and order matter. Dragging/resizing a source preserves its
// metadata and must not rebuild its consumers' references or cost previews.
export function deriveConfigInputs(nodes: CanvasNodeData[], nodeById: ReadonlyMap<string, CanvasNodeData>, incident: ReadonlyMap<string, CanvasConnection[]>, masks: CanvasMaskResources, previous?: DerivedInputs): DerivedInputs {
    const sources = new Map<string, CanvasNodeData[]>();
    const configInputsById = new Map<string, NodeGenerationInput[]>();
    const configInputPanelMetaById = new Map<string, InputPanel>();
    let changed = false;
    for (const { id, type } of nodes) {
        if (type !== CanvasNodeType.Config) continue;
        const upstream = orderedSources(id, nodeById, incident);
        const last = previous?.sources.get(id);
        if (previous && last && last.length === upstream.length && upstream.every((source, index) => {
            const old = last[index];
            const mask = source.metadata?.maskId;
            return source.id === old.id && source.type === old.type && source.title === old.title && source.metadata === old.metadata
                && (!mask || previous.masks[mask] === masks[mask]);
        })) {
            sources.set(id, last);
            configInputsById.set(id, previous.configInputsById.get(id)!);
            configInputPanelMetaById.set(id, previous.configInputPanelMetaById.get(id)!);
            continue;
        }
        changed = true;
        const inputs = generationInputsFromSources(upstream, masks);
        sources.set(id, upstream);
        configInputsById.set(id, inputs);
        // Equal-length inline images and mask edits can have the same display
        // signature. Invalidate the panel without serializing their payloads.
        const revision = (previous?.configInputPanelMetaById.get(id)?.revision ?? 0) + 1;
        configInputPanelMetaById.set(id, { summary: getInputSummary(inputs), revision, version: revision + ":" + inputVersion(inputs) });
    }
    if (!changed && previous && previous.sources.size === sources.size) return previous;
    return { sources, masks, configInputsById, configInputPanelMetaById };
}
