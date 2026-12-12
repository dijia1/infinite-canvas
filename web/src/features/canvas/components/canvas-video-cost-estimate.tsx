"use client";

import { useEffect, useState } from "react";

import { CanvasCostEstimate } from "@/components/canvas/canvas-cost-estimate";
import { estimateVideoAmount } from "@/lib/video-config";
import { useVideoResourceManager } from "./canvas-video-content";

export type VideoCostReference = { mediaId?: string; duration?: number };

const formatSeconds = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const hasDuration = (duration: number | undefined): duration is number => typeof duration === "number" && Number.isFinite(duration) && duration > 0;

export function CanvasVideoCostEstimate({ price, outputSeconds, references, count = 1 }: {
    price?: string;
    count?: number;
    outputSeconds: number;
    references: VideoCostReference[];
}) {
    const manager = useVideoResourceManager();
    const unresolvedIDs = references.flatMap(({ mediaId, duration }) => mediaId && !hasDuration(duration) ? [mediaId] : []);
    const key = JSON.stringify([...new Set(unresolvedIDs)].sort());
    const [lookup, setLookup] = useState<{ key: string; durations: Map<string, number | undefined> }>();

    useEffect(() => {
        const ids: string[] = JSON.parse(key);
        if (!manager || !ids.length) return;
        const leases = ids.map((id) => ({ id, lease: manager.acquire(id) }));
        let active = true;
        void Promise.all(leases.map(async ({ id, lease }): Promise<[string, number | undefined]> => {
            try {
                return [id, (await lease.getAccess()).duration];
            } catch {
                return [id, undefined];
            }
        })).then((durations) => {
            if (active) setLookup({ key, durations: new Map(durations) });
        });
        return () => {
            active = false;
            for (const { lease } of leases) lease.release();
        };
    }, [manager, key]);

    const durations = references.map(({ mediaId, duration }) => hasDuration(duration)
        ? duration
        : mediaId && lookup?.key === key ? lookup.durations.get(mediaId) : undefined);
    const estimate = estimateVideoAmount(price, outputSeconds, durations, count);
    return (
        <CanvasCostEstimate
            kind="video"
            count={count}
            estimate={estimate}
            detail={estimate && estimate.referenceSeconds > 0 ? `${outputSeconds} 秒成片 + ${formatSeconds.format(estimate.referenceSeconds)} 秒参考` : undefined}
            pending={manager && unresolvedIDs.length > 0 && lookup?.key !== key ? "正在读取参考视频时长…" : undefined}
        />
    );
}
