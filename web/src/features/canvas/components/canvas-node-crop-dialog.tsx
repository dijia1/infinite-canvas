"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Alert, Button, Modal, Select } from "antd";
import { Check, X } from "lucide-react";

import { cropAspectPresets, fitCropAspect, imageCropPixels, moveImageCrop, resizeImageCrop, type CropHandle, type ImageCropRect } from "../utils/canvas-image-crop";

const handles: CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const defaultCrop = { x: 0.12, y: 0.12, width: 0.76, height: 0.76 };
const aspectOptions = [{ value: "free", label: "自由比例" }, { value: "locked", label: "锁定当前比例" }, ...cropAspectPresets.map(({ label }) => ({ value: label, label }))];

export function CanvasNodeCropDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (crop: ImageCropRect) => void }) {
    const boxRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ pointerId: number; x: number; y: number; crop: ImageCropRect; box: DOMRect; ratio?: number; handle?: CropHandle } | null>(null);
    const [crop, setCrop] = useState(defaultCrop);
    const [aspect, setAspect] = useState("free");
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [imageFailed, setImageFailed] = useState(false);
    const preset = cropAspectPresets.find((option) => option.label === aspect);
    const ratio = preset && image ? (preset.width * image.height) / (preset.height * image.width) : aspect === "locked" ? crop.width / crop.height : undefined;
    const cropPixels = image ? imageCropPixels(crop, image, preset) : null;

    const selectAspect = (value: string) => {
        setAspect(value);
        const next = cropAspectPresets.find(({ label }) => label === value);
        if (image && next) setCrop((current) => fitCropAspect(current, (next.width * image.height) / (next.height * image.width)));
    };

    const startDrag = (event: ReactPointerEvent, handle?: CropHandle) => {
        const box = boxRef.current?.getBoundingClientRect();
        if (!image || !box?.width || !box.height || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, crop, box, ratio, handle };
    };
    const moveDrag = (event: ReactPointerEvent) => {
        const start = drag.current;
        if (event.pointerId !== start?.pointerId) return;
        const dx = (event.clientX - start.x) / start.box.width;
        const dy = (event.clientY - start.y) / start.box.height;
        setCrop(start.handle ? resizeImageCrop(start.crop, dx, dy, start.handle, start.ratio) : moveImageCrop(start.crop, dx, dy));
    };
    const endDrag = (event: ReactPointerEvent) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
    };

    return (
        <Modal title="裁剪图片" open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={780} centered destroyOnHidden>
            <div className="space-y-4">
                <div className="flex justify-center">
                    <div ref={boxRef} className="relative inline-block max-w-full touch-none overflow-hidden rounded-lg bg-black select-none" onPointerMove={moveDrag} onLostPointerCapture={endDrag}>
                        <img
                            src={dataUrl}
                            alt=""
                            className="block max-h-[62vh] max-w-full opacity-90"
                            draggable={false}
                            onLoad={({ currentTarget }) => {
                                setImage({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight });
                                setImageFailed(false);
                            }}
                            onError={() => {
                                setImage(null);
                                setImageFailed(true);
                            }}
                        />
                        <CropMask crop={crop} />
                        <div className="absolute cursor-move border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3),0_0_28px_rgba(0,0,0,.28)]" style={cropStyle(crop)} onPointerDown={(event) => startDrag(event)}>
                            <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/50" />
                            <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/50" />
                            <div className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/50" />
                            <div className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/50" />
                            {handles.map((handle) => (
                                <button key={handle} type="button" className="absolute size-3 rounded-full border border-black bg-white" style={handleStyle(handle)} onPointerDown={(event) => startDrag(event, handle)} aria-label="调整裁剪框" />
                            ))}
                        </div>
                    </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2">
                    <div className="flex flex-wrap items-center gap-3 text-sm opacity-80">
                        <span>裁剪尺寸 {cropPixels ? `${cropPixels.width} x ${cropPixels.height}` : "未知"}</span>
                        <span>比例 {cropPixels ? formatRatio(cropPixels.width, cropPixels.height) : "未知"}</span>
                        {image ? (
                            <span>
                                原图 {image.width} x {image.height}
                            </span>
                        ) : null}
                    </div>
                    <Select aria-label="裁剪比例" className="w-36" value={aspect} options={aspectOptions} disabled={!image} onChange={selectAspect} />
                </div>

                {imageFailed ? <Alert type="error" showIcon title="原图加载失败，请关闭后重试" /> : null}
                <div className="flex items-center justify-end gap-2">
                    <Button onClick={() => setCrop(ratio ? fitCropAspect(defaultCrop, ratio) : defaultCrop)}>重置</Button>
                    <Button icon={<X className="size-4" />} onClick={onClose}>
                        取消
                    </Button>
                    <Button type="primary" disabled={!cropPixels} icon={<Check className="size-4" />} onClick={() => cropPixels && onConfirm(cropPixels)}>
                        确认裁剪
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function CropMask({ crop }: { crop: ImageCropRect }) {
    return (
        <>
            <div className="absolute inset-x-0 top-0 bg-black/55" style={{ height: `${crop.y * 100}%` }} />
            <div className="absolute inset-x-0 bottom-0 bg-black/55" style={{ height: `${(1 - crop.y - crop.height) * 100}%` }} />
            <div className="absolute bg-black/55" style={{ left: 0, top: `${crop.y * 100}%`, width: `${crop.x * 100}%`, height: `${crop.height * 100}%` }} />
            <div className="absolute bg-black/55" style={{ right: 0, top: `${crop.y * 100}%`, width: `${(1 - crop.x - crop.width) * 100}%`, height: `${crop.height * 100}%` }} />
        </>
    );
}

function cropStyle(crop: ImageCropRect) {
    return { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` };
}

function handleStyle(handle: CropHandle) {
    const top = handle.includes("n") ? "-6px" : handle.includes("s") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    const left = handle.includes("w") ? "-6px" : handle.includes("e") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    return { top, left, cursor: `${handle}-resize` };
}

function formatRatio(width: number, height: number) {
    const divisor = gcd(width, height);
    return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

function gcd(a: number, b: number): number {
    return b ? gcd(b, a % b) : Math.max(1, a);
}
