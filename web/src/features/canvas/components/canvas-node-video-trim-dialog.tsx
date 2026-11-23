"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button, InputNumber, Modal, Slider, Spin } from "antd";
import { Play } from "lucide-react";
import { appApiPath } from "@/lib/app-path";
import { getVideoMediaAccess, type VideoTrimRange } from "@/services/api/video-media";

export function CanvasNodeVideoTrimDialog({ mediaId, onClose, onConfirm }: {
    mediaId: string;
    onClose: () => void;
    onConfirm: (range: VideoTrimRange, signal: AbortSignal) => Promise<void>;
}) {
    const video = useRef<HTMLVideoElement>(null);
    const operation = useRef<AbortController | null>(null);
    const previewEnd = useRef<number | null>(null);
    const [source, setSource] = useState("");
    const [duration, setDuration] = useState(0);
    const [range, setRange] = useState<[number, number]>([0, 0]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [start, end] = range;
    const ready = end > start && duration > 0;

    useEffect(() => {
        const controller = new AbortController();
        void getVideoMediaAccess(mediaId, controller.signal).then(({ url: result }) => {
            if (controller.signal.aborted) return;
            if (result) setSource(result);
            else setError("找不到原视频");
        }).catch(() => {
            if (!controller.signal.aborted) setError("无法打开原视频，请关闭后重试");
        });
        return () => {
            controller.abort();
            operation.current?.abort();
        };
    }, [mediaId]);

    const changeRange = (next: [number, number], seekTo: number) => {
        setRange(next);
        previewEnd.current = null;
        if (video.current) {
            video.current.pause();
            video.current.currentTime = seekTo;
        }
    };

    const playRange = () => {
        const player = video.current;
        if (!player || !ready) return;
        player.currentTime = start;
        previewEnd.current = end;
        void player.play().catch(() => {
            previewEnd.current = null;
            setError("无法播放选中片段");
        });
    };

    const confirm = async () => {
        if (operation.current || !ready || !source) return;
        const controller = new AbortController();
        operation.current = controller;
        video.current?.pause();
        setError("");
        setBusy(true);
        try {
            await onConfirm({ startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) }, controller.signal);
        } catch (cause) {
            if (!controller.signal.aborted) {
                setError(cause instanceof Error ? cause.message : "截取失败，请重试");
            }
        } finally {
            operation.current = null;
            if (!controller.signal.aborted) setBusy(false);
        }
    };

    return (
        <Modal
            centered
            open
            title="截取视频"
            width={720}
            mask={{ closable: false }}
            okText={busy ? "截取中" : "确认截取"}
            cancelText="取消"
            okButtonProps={{ disabled: !ready, loading: busy }}
            onOk={() => void confirm()}
            onCancel={onClose}
        >
            <div className="space-y-4">
                {source ? (
                    <video
                        ref={video}
                        src={appApiPath(source)}
                        controls
                        playsInline
                        preload="metadata"
                        className="mx-auto block max-h-[52vh] max-w-full rounded-lg bg-black"
                        onLoadedMetadata={({ currentTarget }) => {
                            const length = Math.floor(currentTarget.duration * 1000) / 1000;
                            if (Number.isFinite(length) && length > 0) {
                                setDuration(length);
                                setRange([0, length]);
                            } else setError("无法读取原视频时长");
                        }}
                        onError={() => {
                            setDuration(0);
                            setError("原视频加载失败，请关闭后重试");
                        }}
                        onTimeUpdate={({ currentTarget }) => {
                            if (previewEnd.current !== null && currentTarget.currentTime >= previewEnd.current) {
                                currentTarget.pause();
                                currentTarget.currentTime = previewEnd.current;
                                previewEnd.current = null;
                            }
                        }}
                    />
                ) : !error ? <div className="grid min-h-36 place-items-center"><Spin /></div> : null}
                {duration > 0 ? (
                    <div className="space-y-2">
                        <Slider
                            range
                            min={0}
                            max={duration}
                            step={0.001}
                            value={range}
                            disabled={busy}
                            ariaLabelForHandle={["片段起点", "片段终点"]}
                            tooltip={{ formatter: (value) => value === undefined ? "" : `${value.toFixed(3)} 秒` }}
                            onChange={([nextStart, nextEnd]) => changeRange([nextStart, nextEnd], nextStart !== start ? nextStart : nextEnd)}
                        />
                        <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-2">开始
                                <InputNumber aria-label="开始时间（秒）" min={0} max={end} value={start} step={0.1} precision={3} suffix="秒" disabled={busy}
                                    onChange={(value) => { if (value !== null && value >= 0 && value <= end) changeRange([value, end], value); }} />
                            </label>
                            <label className="flex items-center gap-2">结束
                                <InputNumber aria-label="结束时间（秒）" min={start} max={duration} value={end} step={0.1} precision={3} suffix="秒" disabled={busy}
                                    onChange={(value) => { if (value !== null && value >= start && value <= duration) changeRange([start, value], value); }} />
                            </label>
                            <Button disabled={!ready || busy} icon={<Play className="size-4" />} onClick={playRange}>播放片段</Button>
                            <span className="ml-auto text-sm tabular-nums opacity-70">片段 {(end - start).toFixed(3)} 秒</span>
                        </div>
                    </div>
                ) : null}
                {error ? <Alert type="error" showIcon title={error} /> : null}
            </div>
        </Modal>
    );
}
