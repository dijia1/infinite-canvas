"use client";

import { useEffect } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { canvasMaterialsKey, canvasRevisionKey, fetchCanvasMaterials, setCanvasMaterialFavorite, type CanvasScope } from "@/services/api/shared-canvas";

export function useCanvasMaterials(scope: CanvasScope, enabled: boolean, favoritesOnly = false) {
    return useQuery({
        queryKey: canvasMaterialsKey(scope, favoritesOnly),
        queryFn: ({ signal }) => fetchCanvasMaterials(scope, signal, favoritesOnly),
        enabled,
        retry: false,
    });
}

export function useCanvasMaterialFavorite(scope: CanvasScope) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const mutationKey = ["canvas-material-favorite", scope.ownerUid, scope.projectId];
    const pending = useIsMutating({ mutationKey }) > 0;
    const { mutate } = useMutation({
        mutationKey,
        mutationFn: ({ id, add }: { id: string; add: boolean }) => setCanvasMaterialFavorite(scope, id, add),
        onSuccess: async () => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: canvasMaterialsKey(scope) }),
                queryClient.invalidateQueries({ queryKey: canvasRevisionKey(scope) }),
            ]);
        },
        onError: (error) => message.error(error.message),
    });
    return { pending, change: (id: string, add: boolean) => {
        if (!queryClient.isMutating({ mutationKey })) mutate({ id, add });
    } };
}

export type CanvasCardFavoriteAction = { label: string; onClick?: () => void };

export function useCanvasCardFavorite(scope: CanvasScope, materialID: string | undefined, canAddFavorite?: boolean, favoritesVersion?: string, waitingForSave = false): CanvasCardFavoriteAction | undefined {
    const enabled = Boolean(materialID && (canAddFavorite || favoritesVersion) && !waitingForSave);
    const materials = useCanvasMaterials(scope, enabled);
    const { refetch } = materials;
    const { pending, change } = useCanvasMaterialFavorite(scope);
    useEffect(() => {
        if (enabled) void refetch({ cancelRefetch: false });
    }, [enabled, favoritesVersion, refetch]);

    if (!materialID) return;
    if (waitingForSave && canAddFavorite) return { label: "等待画布保存后收藏" };
    if (!enabled) return;
    if (materials.isError) return { label: "收藏状态加载失败" };
    const item = materials.data?.find((material) => material.id === materialID);
    if (!item) {
        if (materials.isPending || materials.isFetching) return { label: "正在读取收藏状态…" };
        return;
    }
    if (!canAddFavorite && !item.favorited) return;
    return {
        label: item.favorited ? "取消收藏" : "添加到收藏",
        onClick: pending || materials.isFetching ? undefined : () => change(item.id, !item.favorited),
    };
}
