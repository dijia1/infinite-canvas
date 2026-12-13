"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { canvasMaterialsKey, canvasRevisionKey, fetchCanvasFavoriteIDs, fetchCanvasMaterials, isCanvasAccessRevoked, setCanvasMaterialFavorite, type CanvasMaterial, type CanvasScope } from "@/services/api/shared-canvas";

type FavoriteItem = CanvasMaterial | Pick<CanvasMaterial, "id">;
type FavoriteChange = { scope: CanvasScope; item: FavoriteItem; add: boolean };
const favoriteMutationKey = ({ ownerUid, projectId }: CanvasScope) => ["canvas-material-favorite", ownerUid, projectId] as const;

function usePendingFavoriteChanges(scope: CanvasScope) {
    return useMutationState({
        filters: { mutationKey: favoriteMutationKey(scope), status: "pending" },
        select: (mutation) => mutation.state.variables as FavoriteChange,
    });
}

function applyFavoriteChange(materials: CanvasMaterial[], { item, add }: FavoriteChange, favoritesOnly: boolean) {
    const matches = (material: CanvasMaterial) => material.id === item.id || ("mediaId" in item && material.mediaId === item.mediaId);
    if (!favoritesOnly) {
        return materials.map((material) => matches(material) && Boolean(material.favorited) !== add
            ? { ...material, favorited: add }
            : material);
    }
    if (!add) return materials.filter((material) => !matches(material));
    if (!("createdAt" in item) || materials.some(matches)) return materials;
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

// Only an open drawer observes changes to the full material list.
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
    const pendingIds = useMemo(() => new Set(pending.map(({ item }) => item.id)), [pending]);
    const { mutate } = useMutation({
        mutationKey,
        // Keep batch changes ordered without sending a request burst for large selections.
        scope: { id: JSON.stringify(mutationKey) },
        mutationFn: ({ scope, item, add }: FavoriteChange) => setCanvasMaterialFavorite(scope, item.id, add),
        onSuccess: async (_, change) => {
            // A list request started before the write may still carry the old value.
            const filter = { queryKey: favoriteIDsKey(change.scope) };
            await Promise.all([
                queryClient.cancelQueries({ queryKey: canvasMaterialsKey(change.scope) }),
                queryClient.cancelQueries(filter),
            ]);
            queryClient.setQueriesData<string[]>(filter, ids => {
                if (!ids || ids.includes(change.item.id) === change.add) return ids;
                return change.add ? [...ids, change.item.id] : ids.filter(id => id !== change.item.id);
            });
            for (const favoritesOnly of [false, true]) {
                queryClient.setQueryData<CanvasMaterial[]>(canvasMaterialsKey(change.scope, favoritesOnly),
                    (materials) => materials && applyFavoriteChange(materials, change, favoritesOnly));
            }
        },
        onError: (error, change) => {
            void queryClient.invalidateQueries({ queryKey: favoriteIDsKey(change.scope) });
            void message.error(error.message);
        },
        onSettled: (_, _error, change) => {
            if (queryClient.isMutating({ mutationKey }) > 1) return;
            void queryClient.invalidateQueries({ queryKey: canvasMaterialsKey(change.scope) }, { cancelRefetch: false });
            void queryClient.invalidateQueries({ queryKey: canvasRevisionKey(change.scope) });
        },
    });
    const change = useCallback((item: FavoriteItem, add: boolean) => {
        const alreadyPending = queryClient.isMutating({
            mutationKey,
            predicate: (mutation) => (mutation.state.variables as FavoriteChange).item.id === item.id,
        });
        if (!alreadyPending) mutate({ scope: { ownerUid, projectId }, item, add });
    }, [mutate, mutationKey, ownerUid, projectId, queryClient]);
    return { pendingIds, pending, change };
}

export type CanvasCardFavoriteAction = { label: string; favorited?: boolean; onClick?: () => void };

const favoriteIDsKey = ({ ownerUid, projectId }: CanvasScope) => ["canvas-favorite-ids", ownerUid, projectId] as const;

export function useCanvasCardFavorites(scope: CanvasScope, hasMedia: boolean, canAddFavorite?: boolean, favoritesVersion?: string, waitingForSave = false, onAccessRevoked?: () => void): (materialId: string | undefined) => CanvasCardFavoriteAction | undefined {
    const enabled = Boolean(hasMedia && (canAddFavorite || favoritesVersion));
    const { data, error, isPending } = useQuery({
        queryKey: [...favoriteIDsKey(scope), favoritesVersion],
        queryFn: ({ signal }) => fetchCanvasFavoriteIDs(scope, signal),
        enabled: enabled && !waitingForSave,
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
    });
    useEffect(() => {
        if (isCanvasAccessRevoked(error)) onAccessRevoked?.();
    }, [error, onAccessRevoked]);
    const { pending, change } = useCanvasMaterialFavorite(scope);
    return useMemo(() => {
        const favorites = new Set(data);
        const changes = new Map(pending.map(({ item, add }) => [item.id, add]));
        const actions = new Map<string, CanvasCardFavoriteAction>();
        return (id?: string) => {
            if (!enabled || !id) return;
            const existing = actions.get(id);
            if (existing) return existing;
            const favorited = changes.get(id) ?? favorites.has(id);
            const disabled = waitingForSave ? "等待画布保存后收藏" : error ? "收藏状态加载失败" : isPending ? "正在读取收藏状态…" : undefined;
            if (!canAddFavorite && !favorited && !disabled) return;
            const action = {
                label: disabled ?? (favorited ? "取消收藏" : "添加到收藏"),
                favorited,
                onClick: disabled || changes.has(id) ? undefined : () => change({ id }, !favorited),
            };
            actions.set(id, action);
            return action;
        };
    }, [canAddFavorite, change, data, enabled, error, isPending, pending, waitingForSave]);
}
