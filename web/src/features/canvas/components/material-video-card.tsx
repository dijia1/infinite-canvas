"use client";

import { Video } from "lucide-react";
import { useCallback, useState, type MouseEvent } from "react";
import { getVideoMediaAccess } from "@/services/api/video-media";
import type { VideoAsset } from "@/stores/use-asset-store";
import { MaterialCard, type MaterialSelection } from "./material-card";
import { PRIVATE_VIDEO_DRAG_TYPE } from "./material-image-drag";
import { useMaterialMediaPreview } from "./use-material-media-preview";

export type MaterialVideoPreview = { title: string; mediaId: string };
type Props = { asset: VideoAsset; onPreview: (preview: MaterialVideoPreview) => void; selection?: MaterialSelection; onContextMenu: (event: MouseEvent) => void };

export function MaterialVideoCard(props: Props) {
    const [attempt, setAttempt] = useState(0);
    return <VideoCardPreview key={`${props.asset.id}:${attempt}`} {...props} onRetry={() => setAttempt(value => value + 1)} />;
}

function VideoCardPreview({ asset, onPreview, onContextMenu, onRetry, selection }: Props & { onRetry: () => void }) {
    const mediaId = typeof asset.metadata?.mediaId === "string" ? asset.metadata.mediaId : "";
    const loadAccess = useCallback(async () => {
        const access = await getVideoMediaAccess(mediaId);
        if (!access.previewUrl) throw new Error("视频封面暂不可用，请重试");
        return access;
    }, [mediaId]);
    const { ref, url, error, loading } = useMaterialMediaPreview({ identity: asset.id, mediaId, enabled: Boolean(mediaId), loadAccess });
    const [decodeFailed, setDecodeFailed] = useState(false);
    const failed = Boolean(error) || decodeFailed;
    return (
        <MaterialCard ref={ref} id={asset.id} title={asset.title} landscape selection={selection} data-material-video
            previewLabel={`预览视频 ${asset.title}`} hint={`${asset.title} · 点击播放，拖入画布使用；右键管理`}
            duration={asset.data.duration ?? 0}
            retry={failed ? { label: `重试封面 ${asset.title}`, run: onRetry } : undefined}
            onDragStart={mediaId ? event => {
                event.dataTransfer.effectAllowed = "copyMove";
                event.dataTransfer.setData(PRIVATE_VIDEO_DRAG_TYPE, JSON.stringify({ assetId: asset.id }));
            } : undefined}
            onPreview={() => { if (mediaId) onPreview({ title: asset.title, mediaId }); }}
            onContextMenu={onContextMenu}
        >
            {url && !failed ? <img src={url} alt={asset.title} draggable={false} className="size-full object-cover" onError={() => setDecodeFailed(true)} /> : <div className={`flex size-full items-center justify-center bg-stone-800 text-stone-300 ${loading ? "animate-pulse" : ""}`}><Video className="size-5" /></div>}
        </MaterialCard>
    );
}
