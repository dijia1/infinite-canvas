import type { CanvasBackgroundMode } from "@/lib/canvas-theme";

import type { CanvasMaskResources } from "./image-mask/mask-resources";
import type { CanvasConnection, CanvasNodeData, ViewportTransform } from "./types";

export type CanvasProjectDocument = {
    nodes: CanvasNodeData[];
    maskResources?: CanvasMaskResources;
    connections: CanvasConnection[];
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export type CanvasProject = CanvasProjectDocument & {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    maskResources: CanvasMaskResources;
};
