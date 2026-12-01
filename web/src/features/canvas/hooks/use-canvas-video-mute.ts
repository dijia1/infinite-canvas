"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getCanvasVideoMute, getVideoMediaAccess, startCanvasVideoMute, VideoMediaRequestError, type CanvasVideoMuteTask } from "@/services/api/video-media";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { useCanvasStore } from "../stores/use-canvas-store";
import { replaceNodeWithUploadedVideo } from "../utils/canvas-generation-utils";

type MuteMedia = NonNullable<CanvasVideoMuteTask["result"]>;

export function applyCanvasVideoMuteResult(node: CanvasNodeData, media: MuteMedia): CanvasNodeData {
    const originalId = node.metadata?.mediaId;
    if (media.mediaId === originalId) {
        return { ...node, metadata: { ...node.metadata, videoMuteRequestId: undefined, videoHasAudio: false } };
    }
    return switchCanvasVideoSound(node, media, originalId, media.mediaId);
}

function switchCanvasVideoSound(node: CanvasNodeData, media: MuteMedia, originalId: string | undefined, mutedId: string): CanvasNodeData {
    return replaceNodeWithUploadedVideo(node, node.title, {
        mediaId: media.mediaId, naturalWidth: media.width || undefined, naturalHeight: media.height || undefined,
        duration: media.duration, bytes: media.bytes, mimeType: "video/mp4", status: "success",
        content: undefined, storageKey: undefined, assetId: undefined, mediaExpiresAt: undefined,
        videoMode: undefined, sourceDraftTaskId: undefined, videoTaskIssue: undefined,
        videoOriginalMediaId: originalId, videoMutedMediaId: mutedId, videoHasAudio: media.mediaId !== mutedId,
    });
}

export function sameCanvasHistoryNodes(left: CanvasNodeData[], right: CanvasNodeData[]): boolean {
    return left === right || (left.length === right.length && left.every((node, index) => {
        const other = right[index];
        if (node === other) return true;
        if (node.metadata?.videoMuteRequestId === other.metadata?.videoMuteRequestId ||
            node.id !== other.id || node.type !== other.type || node.title !== other.title ||
            node.position !== other.position || node.width !== other.width || node.height !== other.height) return false;
        const { videoMuteRequestId: _left, ...fields } = node.metadata ?? {};
        const { videoMuteRequestId: _right, ...otherFields } = other.metadata ?? {};
        const keys = Object.keys(fields) as Array<keyof typeof fields>;
        return keys.length === Object.keys(otherFields).length && keys.every((key) => fields[key] === otherFields[key]);
    }));
}

// A history snapshot can restore media, but only the current pending operation
// is allowed to survive an unrelated undo or redo.
export function restoreCanvasVideoMuteMarkers(snapshot: CanvasNodeData[], current: CanvasNodeData[]): CanvasNodeData[] {
    const active = new Map(current.filter((node) => node.metadata?.videoMuteRequestId).map((node) => [node.id, node]));
    let changed = false;
    const restored = snapshot.map((node) => {
        const previous = active.get(node.id)?.metadata;
        const requestId = previous?.mediaId === node.metadata?.mediaId ? previous?.videoMuteRequestId : undefined;
        if (requestId === node.metadata?.videoMuteRequestId) return node;
        changed = true;
        return { ...node, metadata: { ...node.metadata, videoMuteRequestId: requestId } };
    });
    return changed ? restored : snapshot;
}

export function useCanvasVideoMute({ nodes, setNodes, projectId, sessionScope, isReady, getScope, flushDocument, onError }: {
    nodes: CanvasNodeData[];
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    projectId: string;
    sessionScope: string;
    isReady: boolean;
    getScope: () => string;
    flushDocument: () => void;
    onError: (error: string) => void;
}) {
    const [switching, setSwitching] = useState<ReadonlySet<string>>(new Set());
    const [uncertain, setUncertain] = useState<ReadonlySet<string>>(new Set());
    const switches = useRef(new Set<string>());
    const pendingKey = JSON.stringify(nodes.flatMap((node) => {
        const { videoMuteRequestId, mediaId } = node.metadata ?? {};
        return videoMuteRequestId && mediaId ? [{ nodeId: node.id, mediaId, requestId: videoMuteRequestId }] : [];
    }));

    useEffect(() => {
        if (!isReady) return;
        const controller = new AbortController();
        const { signal } = controller;
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const current = () => !signal.aborted && getScope() === sessionScope;
        const schedule = (run: () => Promise<void>, delay: number) => {
            if (!current()) return;
            const timer = setTimeout(() => {
                timers.delete(timer);
                void run();
            }, delay);
            timers.add(timer);
        };
        const pending: { nodeId: string; mediaId: string; requestId: string }[] = JSON.parse(pendingKey);
        for (const operation of pending) {
            const { nodeId, mediaId, requestId } = operation;
            const finish = (result?: MuteMedia, error?: string) => {
                if (!current()) return;
                setNodes((previous) => previous.map((node) => {
                    if (node.id !== nodeId || node.metadata?.mediaId !== mediaId || node.metadata.videoMuteRequestId !== requestId) return node;
                    return result ? applyCanvasVideoMuteResult(node, result) : { ...node, metadata: { ...node.metadata, videoMuteRequestId: undefined } };
                }));
                setUncertain((previous) => {
                    if (!previous.has(requestId)) return previous;
                    const next = new Set(previous);
                    next.delete(requestId);
                    return next;
                });
                if (error) onError(error);
            };
            const run = async () => {
                if (!current()) return;
                try {
                    let task = await getCanvasVideoMute(projectId, requestId, signal);
                    if (!current()) return;
                    if (!task) {
                        flushDocument();
                        const sync = useCanvasStore.getState().projectSync[projectId];
                        if (!sync?.serverRevision || sync.dirty || sync.pending || sync.saving || sync.unknownRequest) {
                            schedule(run, 1500);
                            return;
                        }
                        task = await startCanvasVideoMute(projectId, requestId, { nodeId, mediaId }, signal);
                    }
                    if (!current()) return;
                    if (task.status === "succeeded" && task.result) {
                        finish(task.result);
                        return;
                    }
                    if (task.status === "failed") {
                        finish(undefined, task.error ?? "视频静音失败，请重试");
                        return;
                    }
                    if (task.status === "uncertain") setUncertain((previous) => previous.has(requestId) ? previous : new Set(previous).add(requestId));
                    schedule(run, task.status === "uncertain" ? 12_000 : 3500);
                } catch (error) {
                    if (!current()) return;
                    if (error instanceof VideoMediaRequestError && error.message !== "操作失败") {
                        finish(undefined, error.message);
                    } else {
                        schedule(run, 5000);
                    }
                }
            };
            void run();
        }
        return () => {
            controller.abort();
            timers.forEach(clearTimeout);
        };
    }, [flushDocument, getScope, isReady, onError, pendingKey, projectId, sessionScope, setNodes]);

    const toggle = useCallback(async (node: CanvasNodeData) => {
        if (!isReady || node.type !== CanvasNodeType.Video || getScope() !== sessionScope) return;
        const { mediaId, videoMuteRequestId, videoOriginalMediaId, videoMutedMediaId, videoHasAudio } = node.metadata ?? {};
        if (!mediaId || videoMuteRequestId || switches.current.has(node.id)) return;
        const otherId = mediaId === videoMutedMediaId ? videoOriginalMediaId : videoMutedMediaId;
        if (!otherId) {
            if (videoHasAudio === false) return;
            const requestId = crypto.randomUUID();
            setNodes((previous) => previous.map((item) =>
                item.id === node.id && item.metadata?.mediaId === mediaId && !item.metadata.videoMuteRequestId
                    ? { ...item, metadata: { ...item.metadata, videoMuteRequestId: requestId } }
                    : item,
            ));
            return;
        }
        switches.current.add(node.id);
        setSwitching(new Set(switches.current));
        try {
            const result = await getVideoMediaAccess(otherId);
            if (getScope() !== sessionScope || !useCanvasStore.getState().readyForCanvasMutations || useCanvasStore.getState().blockedProjectSync[projectId]) return;
            setNodes((previous) => previous.map((item) =>
                item.id === node.id && item.metadata?.mediaId === mediaId &&
                item.metadata.videoOriginalMediaId === videoOriginalMediaId && item.metadata.videoMutedMediaId === videoMutedMediaId
                    ? switchCanvasVideoSound(item, result, videoOriginalMediaId, videoMutedMediaId!)
                    : item,
            ));
        } catch (error) {
            if (getScope() === sessionScope) onError(error instanceof VideoMediaRequestError ? error.message : "切换声音失败，请重试");
        } finally {
            switches.current.delete(node.id);
            setSwitching(new Set(switches.current));
        }
    }, [getScope, isReady, onError, projectId, sessionScope, setNodes]);

    const isSwitching = useCallback((id: string) => switches.current.has(id), []);
    return { toggle, switching, uncertain, isSwitching };
}
