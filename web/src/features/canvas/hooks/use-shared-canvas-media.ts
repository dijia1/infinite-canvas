import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { canvasMediaRefreshAt, canvasMaterialAccess, fetchCanvasGraphMedia, isCanvasAccessRevoked, type CanvasScope } from "@/services/api/shared-canvas";
import type { VideoMediaAccess } from "@/services/api/video-media";

type Entry = { access: VideoMediaAccess; refreshAt: number };

export async function refreshGraphMedia(previous: ReadonlyMap<string, Entry>, ids: ReadonlySet<string>, fetch: (ids: string[]) => Promise<Map<string, VideoMediaAccess>>, now = Date.now()) {
    const entries = new Map<string, Entry>();
    const missing: string[] = [];
    for (const id of ids) {
        const entry = previous.get(id);
        if (entry && entry.refreshAt > now) entries.set(id, entry);
        else missing.push(id);
    }
    if (missing.length) {
        const batch = await fetch(missing);
        for (const [id, access] of batch) {
            entries.set(id, { access, refreshAt: canvasMediaRefreshAt(access, now) });
        }
    }
    return entries;
}

export function canvasGraphMediaRefreshDelay(entries: ReadonlyMap<string, Entry> | undefined, now = Date.now()) {
    let next = Infinity;
    for (const item of entries?.values() ?? []) next = Math.min(next, item.refreshAt);
    return Number.isFinite(next) ? Math.max(5000, next - now) : false;
}

// The keyed viewer owns this cache. A document revision can move hundreds
// of nodes without changing a single signed URL.
export function useSharedCanvasMedia(scope: CanvasScope, ids: ReadonlySet<string>, deny: () => void) {
    const signature = useMemo(() => JSON.stringify([...ids].sort()), [ids]);
    const cache = useRef(new Map<string, Entry>());
    const { data, error, refetch, isFetching, isPending } = useQuery({
        queryKey: ["shared-canvas-graph-media", scope.ownerUid, scope.projectId, signature],
        queryFn: async ({ signal }) => {
            const next = await refreshGraphMedia(cache.current, ids, batch => fetchCanvasGraphMedia(scope, batch, signal));
            signal.throwIfAborted();
            cache.current = next;
            return next;
        },
        gcTime: 0,
        placeholderData: previous => previous,
        staleTime: Infinity,
        refetchOnWindowFocus: "always",
        retry: (count, error) => count < 1 && !isCanvasAccessRevoked(error),
        refetchInterval: ({ state }) => canvasGraphMediaRefreshDelay(state.data),
    });
    useEffect(() => {
        if (isCanvasAccessRevoked(error)) deny();
    }, [error, deny]);
    const retry = useCallback((id: string) => {
        const next = new Map(cache.current);
        next.delete(id);
        cache.current = next;
        void refetch();
    }, [refetch]);
    const loadAccess = useCallback(async (id: string, signal?: AbortSignal, refresh?: boolean) => {
        signal?.throwIfAborted();
        const cached = cache.current.get(id);
        if (!refresh && cached && cached.refreshAt > Date.now()) return cached.access;
        return canvasMaterialAccess(scope, id, false, signal);
    }, [scope]);
    return { entries: data ?? cache.current, loading: isFetching || isPending, retry, loadAccess };
}
