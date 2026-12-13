"use client";

import { type DragEvent, type MouseEvent, type ReactNode } from "react";
import { Folder } from "lucide-react";
import { createPortal } from "react-dom";

export type MaterialFolder = {
    id: string;
    name: string;
    parentId?: string;
};

export const MATERIAL_THUMBNAIL_COLUMNS = [6, 4, 3, 2] as const;
export const DEFAULT_MATERIAL_THUMBNAIL_STAGE = 1;

export function materialThumbnailColumns(stage: number) {
    return MATERIAL_THUMBNAIL_COLUMNS[Math.max(0, Math.min(MATERIAL_THUMBNAIL_COLUMNS.length - 1, Math.round(stage)))] || MATERIAL_THUMBNAIL_COLUMNS[DEFAULT_MATERIAL_THUMBNAIL_STAGE];
}

export function materialThumbnailGridClass(stage: number) {
    const columns = materialThumbnailColumns(stage);
    return columns === 6 ? "grid-cols-6" : columns === 4 ? "grid-cols-4" : columns === 3 ? "grid-cols-3" : "grid-cols-2";
}

export function folderChildren<T extends MaterialFolder>(folders: T[], parentId?: string) {
    return folders.filter((folder) => (folder.parentId || undefined) === parentId);
}

export function folderBreadcrumbs<T extends MaterialFolder>(folders: T[], folderId?: string) {
    const byID = new Map(folders.map((folder) => [folder.id, folder]));
    const ancestors: T[] = [];
    const visited = new Set<string>();
    let current = folderId ? byID.get(folderId) : undefined;
    while (current && !visited.has(current.id)) {
        ancestors.unshift(current);
        visited.add(current.id);
        current = current.parentId ? byID.get(current.parentId) : undefined;
    }
    return ancestors;
}

export function folderPath<T extends MaterialFolder>(folders: T[], folderId: string) {
    return folderBreadcrumbs(folders, folderId)
        .map((folder) => folder.name)
        .join(" / ");
}

export function MaterialFolderBreadcrumbs({ folders, currentFolderId, onNavigate }: { folders: MaterialFolder[]; currentFolderId?: string; onNavigate: (folderId?: string) => void }) {
    const breadcrumbs = folderBreadcrumbs(folders, currentFolderId);
    return (
        <nav aria-label="素材文件夹路径" className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
            <button type="button" className="rounded px-1 py-0.5 hover:bg-stone-100 hover:text-stone-950 dark:hover:bg-stone-800 dark:hover:text-stone-100" onClick={() => onNavigate(undefined)}>
                根目录
            </button>
            {breadcrumbs.map((folder) => (
                <span key={folder.id} className="contents">
                    <span aria-hidden>/</span>
                    <button type="button" className="max-w-32 truncate rounded px-1 py-0.5 hover:bg-stone-100 hover:text-stone-950 dark:hover:bg-stone-800 dark:hover:text-stone-100" onClick={() => onNavigate(folder.id)}>
                        {folder.name}
                    </button>
                </span>
            ))}
        </nav>
    );
}

export function MaterialContextMenu({ position, children }: { position?: { x: number; y: number }; children: ReactNode }) {
    if (!position || typeof document === "undefined") return null;
    return createPortal(
        <div className="fixed z-[100] min-w-32 overflow-hidden rounded-md border border-stone-200 bg-white py-1 text-sm shadow-lg dark:border-stone-700 dark:bg-stone-900" style={{ left: `min(${position.x}px, 100vw - 9rem)`, top: `min(${position.y}px, 100dvh - 10rem)` }} role="menu">
            {children}
        </div>,
        document.body,
    );
}

export function MaterialMenuItem({ danger = false, disabled, onClick, children }: { danger?: boolean; disabled?: boolean; onClick: () => void | Promise<void>; children: ReactNode }) {
    return (
        <button
            type="button"
            disabled={disabled}
            className={danger ? "block w-full px-3 py-2 text-left text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30" : "block w-full px-3 py-2 text-left hover:bg-stone-50 disabled:opacity-50 dark:hover:bg-stone-800"}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

export function MaterialFolderGrid<T extends MaterialFolder>({
    folders,
    currentFolderId,
    onNavigate,
    onDropImage,
    onFolderContextMenu,
}: {
    folders: T[];
    currentFolderId?: string;
    onNavigate: (folderId?: string) => void;
    onDropImage: (folderId: string, event: DragEvent<HTMLButtonElement>) => void;
    onFolderContextMenu: (folder: T, event: MouseEvent<HTMLButtonElement>) => void;
}) {
    const children = folderChildren(folders, currentFolderId);
    if (!children.length) return null;
    return (
        <div className="grid grid-cols-2 gap-2" aria-label="素材文件夹">
            {children.map(folder => (
                <button key={folder.id} type="button" data-folder-id={folder.id} title={folder.name}
                    className="flex min-h-10 min-w-0 items-center gap-2 rounded-lg border border-stone-200 px-3 text-left text-sm hover:bg-stone-100 dark:border-stone-800 dark:hover:bg-stone-800"
                    onClick={() => onNavigate(folder.id)}
                    onContextMenu={event => onFolderContextMenu(folder, event)}
                    onDragOver={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={event => onDropImage(folder.id, event)}
                >
                    <Folder className="size-4 shrink-0 text-stone-400" aria-hidden />
                    <span className="truncate">{folder.name}</span>
                </button>
            ))}
        </div>
    );
}
