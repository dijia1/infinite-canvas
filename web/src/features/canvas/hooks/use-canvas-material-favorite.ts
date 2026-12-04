"use client";

import { useCallback, useEffect, useRef } from "react";
import { useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { canvasMaterialsKey, canvasRevisionKey, fetchCanvasMaterials, isCanvasAccessRevoked, setCanvasMaterialFavorite, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";

type FavoriteChange = { scope: CanvasScope; item: CanvasMaterial; add: boolean };
const favoriteMutationKey = ({ ownerUid, projectId }: CanvasScope) => ["canvas-material-favorite", ownerUid, projectId] as const;

function applyFavoriteChange(materials: CanvasMaterial[], { item, add }: FavoriteChange, favoritesOnly: boolean) {
    if (!favoritesOnly) {
        return materials.map((material) => material.mediaId === item.mediaId && Boolean(material.favorited) !== add
            ? { ...material, favorited: add }
            : material);
    }
    if (!add) return materials.filter((material) => material.mediaId !== item.mediaId);
    if (materials.some((material) => material.mediaId === item.mediaId)) return materials;
    const favorite = { ...item, favorited: true, canRemove: false, registrationMediaId: undefined };
    return [...materials, favorite].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export function useCanvasMaterials(scope: CanvasScope, enabled: boolean, favoritesOnly = false) {
    const [pending] = useMutationState({
        filters: { mutationKey: favoriteMutationKey(scope), status: "pending" },
        select: (mutation) => mutation.state.variables as FavoriteChange,
    });
    // Keep provisional changes outside the query cache so a failed write
    // reveals the latest server list without undoing other updates.
    const pendingChange = pending?.scope.ownerUid === scope.ownerUid && pending.scope.projectId === scope.projectId ? pending : undefined;
    const select = useCallback((materials: CanvasMaterial[]) => pendingChange ? applyFavoriteChange(materials, pendingChange, favoritesOnly) : materials, [pendingChange, favoritesOnly]);
    return useQuery({
        queryKey: canvasMaterialsKey(scope, favoritesOnly),
        queryFn: ({ signal }) => fetchCanvasMaterials(scope, signal, favoritesOnly),
        select,
        enabled,
        retry: false,
    });
}

// Both card menus and the drawer read the same cache. Invalidate it when the
// canvas changes, independent of which of those surfaces is open.
export function useCanvasMaterialCacheSync(scope: CanvasScope, revision?: number, materialsVersion?: string, favoritesVersion?: string) {
    const { ownerUid, projectId } = scope;
    const queryClient = useQueryClient();
    const previous = useRef<{ canvas: string; version: string }>(null);
    useEffect(() => {
        const canvas = JSON.stringify([ownerUid, projectId]);
        const version = JSON.stringify([revision, materialsVersion, favoritesVersion]);
        const last = previous.current;
        previous.current = { canvas, version };
        if (last?.canvas === canvas && last.version !== version) {
            void queryClient.invalidateQueries({ queryKey: canvasMaterialsKey({ ownerUid, projectId }) }, { cancelRefetch: false });
        }
    }, [ownerUid, projectId, revision, materialsVersion, favoritesVersion, queryClient]);
}

export function useCanvasMaterialFavorite(scope: CanvasScope) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const mutationKey = favoriteMutationKey(scope);
    const pending = useIsMutating({ mutationKey }) > 0;
    const { mutate } = useMutation({
        mutationKey,
        mutationFn: ({ scope, item, add }: FavoriteChange) => setCanvasMaterialFavorite(scope, item.id, add),
        onSuccess: async (_, change) => {
            // A list request started before the write may still carry the old value.
            await queryClient.cancelQueries({ queryKey: canvasMaterialsKey(change.scope) });
            for (const favoritesOnly of [false, true]) {
                queryClient.setQueryData<CanvasMaterial[]>(canvasMaterialsKey(change.scope, favoritesOnly),
                    (materials) => materials && applyFavoriteChange(materials, change, favoritesOnly));
            }
        },
        onError: (error) => {
            void message.error(error.message);
        },
        onSettled: (_, _error, change) => {
            void queryClient.invalidateQueries({ queryKey: canvasMaterialsKey(change.scope) }, { cancelRefetch: false });
            void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(change.scope) });
        },
    });
    return { pending, change: (item: CanvasMaterial, add: boolean) => {
        if (!queryClient.isMutating({ mutationKey })) mutate({ scope, item, add });
    } };
}

export type CanvasCardFavoriteAction = { label: string; favorited?: boolean; onClick?: () => void };

export function useCanvasCardFavorite(scope: CanvasScope, materialID: string | undefined, canAddFavorite?: boolean, favoritesVersion?: string, waitingForSave = false): CanvasCardFavoriteAction | undefined {
    const enabled = Boolean(materialID && (canAddFavorite || favoritesVersion) && !waitingForSave);
    const materials = useCanvasMaterials(scope, enabled);
    const { pending, change } = useCanvasMaterialFavorite(scope);

    if (!materialID) return;
    if (waitingForSave && canAddFavorite) return { label: "等待画布保存后收藏" };
    if (!enabled) return;
    if (materials.isError && (!materials.data || isCanvasAccessRevoked(materials.error))) return { label: "收藏状态加载失败" };
    const item = materials.data?.find((material) => material.id === materialID);
    if (!item) {
        if (materials.isPending || materials.isFetching) return { label: "正在读取收藏状态…" };
        return;
    }
    if (!canAddFavorite && !item.favorited) return;
    return {
        label: item.favorited ? "取消收藏" : "添加到收藏",
        favorited: item.favorited,
        onClick: pending ? undefined : () => change(item, !item.favorited),
    };
}
