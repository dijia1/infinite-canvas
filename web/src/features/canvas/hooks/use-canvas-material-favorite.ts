"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { canvasMaterialsKey, canvasRevisionKey, fetchCanvasMaterials, isCanvasAccessRevoked, setCanvasMaterialFavorite, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";

type FavoriteChange = { scope: CanvasScope; item: CanvasMaterial; add: boolean };
const favoriteMutationKey = ({ ownerUid, projectId }: CanvasScope) => ["canvas-material-favorite", ownerUid, projectId] as const;

function usePendingFavoriteChanges(scope: CanvasScope) {
    return useMutationState({
        filters: { mutationKey: favoriteMutationKey(scope), status: "pending" },
        select: (mutation) => mutation.state.variables as FavoriteChange,
    });
}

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
    const pending = usePendingFavoriteChanges(scope);
    // Keep provisional changes outside the query cache so a failed write
    // reveals the latest server list without undoing other updates.
    const { ownerUid, projectId } = scope;
    const select = useCallback((materials: CanvasMaterial[]) => pending.reduce((items, change) =>
        change.scope.ownerUid === ownerUid && change.scope.projectId === projectId ? applyFavoriteChange(items, change, favoritesOnly) : items,
    materials), [favoritesOnly, ownerUid, pending, projectId]);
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
    const { ownerUid, projectId } = scope;
    const mutationKey = useMemo(() => favoriteMutationKey({ ownerUid, projectId }), [ownerUid, projectId]);
    const pending = usePendingFavoriteChanges(scope);
    const pendingMediaIds = useMemo(() => new Set(pending.map(({ item }) => item.mediaId)), [pending]);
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
    const change = useCallback((item: CanvasMaterial, add: boolean) => {
        const alreadyPending = queryClient.isMutating({
            mutationKey,
            predicate: (mutation) => (mutation.state.variables as FavoriteChange).item.mediaId === item.mediaId,
        });
        if (!alreadyPending) mutate({ scope: { ownerUid, projectId }, item, add });
    }, [mutate, mutationKey, ownerUid, projectId, queryClient]);
    return { pendingMediaIds, change };
}

export type CanvasCardFavoriteAction = { label: string; favorited?: boolean; onClick?: () => void };

export function useCanvasCardFavorites(scope: CanvasScope, hasMedia: boolean, canAddFavorite?: boolean, favoritesVersion?: string, waitingForSave = false): (materialId: string | undefined) => CanvasCardFavoriteAction | undefined {
    const enabled = Boolean(hasMedia && (canAddFavorite || favoritesVersion));
    const { data, error, isError, isPending, isFetching } = useCanvasMaterials(scope, enabled && !waitingForSave);
    const { pendingMediaIds, change } = useCanvasMaterialFavorite(scope);

    return useMemo(() => {
        if (!enabled) return () => undefined;

        const waiting = { label: "等待画布保存后收藏" };
        const unavailable = isError && (!data || isCanvasAccessRevoked(error));
        const fallback = waitingForSave && canAddFavorite ? waiting
            : unavailable ? { label: "收藏状态加载失败" }
            : isPending || isFetching ? { label: "正在读取收藏状态…" } : undefined;
        const actions = new Map<string, CanvasCardFavoriteAction>();
        if (!unavailable) {
            for (const item of data ?? []) {
                if (!canAddFavorite && !item.favorited) continue;
                actions.set(item.id, {
                    label: waitingForSave ? waiting.label : item.favorited ? "取消收藏" : "添加到收藏",
                    favorited: item.favorited,
                    onClick: pendingMediaIds.has(item.mediaId) || waitingForSave ? undefined : () => change(item, !item.favorited),
                });
            }
        }
        return (materialId: string | undefined) => materialId ? actions.get(materialId) ?? fallback : undefined;
    }, [canAddFavorite, change, data, enabled, error, isError, isFetching, isPending, pendingMediaIds, waitingForSave]);
}
