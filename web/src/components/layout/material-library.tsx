"use client";

import { createContext, memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { CanvasMaterialPanel, type CanvasMaterialBinding } from "@/features/canvas/components/canvas-material-panel";
import { MyAssetsPanel } from "@/features/canvas/components/asset-picker-modal";
import { PublicImagePanel } from "@/features/canvas/components/public-image-drawer";
import { MaterialDrawer } from "@/features/canvas/components/material-drawer";
import { materialSource, type MaterialSource } from "./material-panel";

type LibraryContext = {
    open: boolean;
    canvasOpen: boolean;
    toggle: () => void;
    close: () => void;
    register: (canvas: CanvasMaterialBinding) => () => void;
};
const Context = createContext<LibraryContext | null>(null);

export function useMaterialLibrary() {
    const library = useContext(Context);
    if (!library) throw new Error("素材库需要挂载在用户页面内");
    return library;
}

// Only the mounted editor or authorized viewer supplies canvas-specific actions.
export const CanvasMaterialRegistration = memo(function CanvasMaterialRegistration({
    scope, favoritesVersion, canAddFavorite, referencedIDs, onLocate, onDragAsset, onAccessRevoked,
}: CanvasMaterialBinding) {
    const { register } = useMaterialLibrary();
    // Panning changes the locate callback. Keep the current viewport without re-registering the library.
    const locate = useRef(onLocate);
    useLayoutEffect(() => { locate.current = onLocate; }, [onLocate]);
    useLayoutEffect(() => register({
        scope, favoritesVersion, canAddFavorite, referencedIDs, onDragAsset, onAccessRevoked,
        onLocate: id => locate.current(id),
    }), [register, scope, favoritesVersion, canAddFavorite, referencedIDs, onDragAsset, onAccessRevoked]);
    return null;
});

export function MaterialLibraryProvider({ children }: { children: ReactNode }) {
    const path = usePathname();
    const [canvas, setCanvas] = useState<CanvasMaterialBinding>();
    const [panel, setPanel] = useState({ path, open: false, source: "canvas" as MaterialSource });
    if (panel.path !== path) setPanel({ path, open: false, source: "canvas" });
    const source = materialSource(panel.source, !!canvas);
    const register = useCallback((binding: CanvasMaterialBinding) => {
        setCanvas(binding);
        return () => setCanvas(current => current === binding ? undefined : current);
    }, []);
    const close = useCallback(() => setPanel(current => ({ ...current, open: false })), []);
    const value = useMemo(() => ({
        open: panel.open, canvasOpen: panel.open && source === "canvas", register, close,
        toggle: () => setPanel(current => ({ ...current, open: !current.open })),
    }), [panel.open, source, register, close]);

    return <Context.Provider value={value}>
        {children}
        <MaterialDrawer key={path} open={panel.open} hasCanvas={!!canvas} source={source} onClose={close}
            onSource={source => setPanel(current => ({ ...current, source }))}>
            {view => <>
                {canvas && <CanvasMaterialPanel key={JSON.stringify([canvas.scope.ownerUid, canvas.scope.projectId])}
                    {...canvas} {...view} open={value.canvasOpen} />}
                <MyAssetsPanel {...view} open={panel.open && source === "private"} />
                <PublicImagePanel {...view} open={panel.open && source === "public"} />
            </>}
        </MaterialDrawer>
    </Context.Provider>;
}
