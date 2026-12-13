"use client";

import { useState, type DragEvent, type ReactNode } from "react";
import { Segmented } from "antd";
import { materialSources, type MaterialSource } from "@/components/layout/material-panel";
import { DEFAULT_MATERIAL_THUMBNAIL_STAGE } from "./material-folder-ui";
import { MaterialDrawerToolbar, MaterialThumbnailControl, type MaterialUploadAction } from "./material-drawer-toolbar";

export type MaterialViewProps = {
    open: boolean;
    renderHeader: (upload?: MaterialUploadAction) => ReactNode;
    footer: ReactNode;
    thumbnailStage: number;
};

type Props = {
    open: boolean;
    hasCanvas: boolean;
    source: MaterialSource;
    onSource: (source: MaterialSource) => void;
    onClose: () => void;
    children: (view: Omit<MaterialViewProps, "open">) => ReactNode;
};

// A file dropped outside the upload view must not navigate away from the editor.
function ignoreFileDrop(event: DragEvent) {
    if (event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "none";
    }
}

export function MaterialDrawer({ open, hasCanvas, source, onSource, onClose, children }: Props) {
    const [thumbnailStage, setThumbnailStage] = useState(DEFAULT_MATERIAL_THUMBNAIL_STAGE);
    // The active view owns drag and paste handling from the title down to the slider.
    const renderHeader = (upload?: MaterialUploadAction) => <div className={`shrink-0 space-y-2 px-4 pt-3 ${source === "public" ? "border-b border-stone-200 pb-3 dark:border-stone-800" : "pb-2"}`}>
        <MaterialDrawerToolbar upload={upload} onClose={onClose} />
        <Segmented block aria-label="素材库分类" options={materialSources(hasCanvas)} value={source} onChange={onSource} />
    </div>;

    const footer = <MaterialThumbnailControl thumbnailStage={thumbnailStage} onThumbnailStageChange={setThumbnailStage} />;
    const ignoreFiles = source === "canvas" ? undefined : ignoreFileDrop;
    return <aside aria-label="素材库" aria-hidden={!open} inert={!open} data-canvas-no-zoom
        onDragOverCapture={ignoreFiles} onDropCapture={ignoreFiles}
        className={`fixed top-16 bottom-0 left-0 z-[90] flex w-[min(26rem,calc(100vw-2rem))] flex-col border-r border-stone-200 bg-background/95 shadow-2xl backdrop-blur-xl transition-[translate,opacity] duration-200 ease-out dark:border-stone-800 ${open ? "translate-x-0 opacity-100" : "pointer-events-none -translate-x-full opacity-0"}`}>
        {children({ renderHeader, footer, thumbnailStage })}
    </aside>;
}
