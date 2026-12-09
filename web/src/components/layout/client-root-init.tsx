"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { App } from "antd";
import { useQuery } from "@tanstack/react-query";
import { portalSessionQuery } from "@/services/api/session";

import { useCanvasStore } from "@/features/canvas/stores/use-canvas-store";
import { useConfigStore } from "@/stores/use-config-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { setImageStorageScope } from "@/services/image-storage";
import { bootstrapCanvasProjects, retryCanvasBootstrapOnOnline } from "@/services/canvas-project-bootstrap";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const { message } = App.useApp();
    const hydrateCanvas = useCanvasStore((state) => state.hydrate);
    const hydrateAssets = useAssetStore((state) => state.hydrate);
    const loadPublicSettings = useConfigStore((state) => state.loadPublicSettings);
    const pathname = usePathname();
    const hydrationScope = useRef<string | null>(null);
    const session = useQuery(portalSessionQuery);
    const uid = session.isPending ? undefined : session.isError ? "guest" : session.data?.user?.uid || "guest";

    useEffect(() => {
        void loadPublicSettings();
    }, [loadPublicSettings, pathname]);

    useEffect(() => {
        if (uid === undefined) return;
        const canvasScope = hydrationScope.current || useCanvasStore.getState().syncScope;
        if (canvasScope && canvasScope !== uid) {
            // Canvas hydration is one-shot. Recreate the page before another
            // session can bootstrap or import the previous user's local projects.
            window.location.reload();
            return;
        }
        hydrationScope.current = uid;
        let disposed = false;
        let bootstrapRetry: ReturnType<typeof retryCanvasBootstrapOnOnline> | null = null;
        void (async () => {
            setImageStorageScope(uid);
            await Promise.all([hydrateCanvas(uid), hydrateAssets(uid)]);
            if (disposed || uid === "guest") return;

            bootstrapRetry = retryCanvasBootstrapOnOnline(async () => {
                const state = useCanvasStore.getState();
                await bootstrapCanvasProjects({
                    uid,
                    getProjects: () => {
                        const { projects, projectSync } = useCanvasStore.getState();
                        // Only local drafts are import candidates. A stale saved copy must not recreate a server deletion.
                        return projects.filter(({ id }) => projectSync[id]?.serverRevision == null);
                    },
                    recoverLegacyDeletes: async (summaries) => {
                        const count = await state.recoverLegacyDeletes(summaries);
                        if (count && !disposed) message.info(`有 ${count} 张画布之前没有删除成功，已恢复显示。需要删除请重新操作。`);
                    },
                    persistNormalizedProject: state.applyLegacyImageNormalization,
                    adoptImportedProjects: state.adoptImportedProjects,
                    mergeProjectSummaries: state.mergeProjectSummaries,
                    isCurrent: () => !disposed && useCanvasStore.getState().syncScope === uid,
                    startSync: state.startSync,
                }).catch((error) => {
                    useCanvasStore.getState().markBootstrapUnavailable(uid, error);
                    throw error;
                });
            });
            if (disposed) bootstrapRetry.dispose();
            else {
                useCanvasStore.getState().setBootstrapRetry(() => bootstrapRetry?.attempt() || Promise.resolve());
                void bootstrapRetry.attempt();
            }
        })();

        return () => {
            disposed = true;
            bootstrapRetry?.dispose();
            useCanvasStore.getState().setBootstrapRetry(null);
        };
    }, [hydrateAssets, hydrateCanvas, message, uid]);

    return <>{children}</>;
}
