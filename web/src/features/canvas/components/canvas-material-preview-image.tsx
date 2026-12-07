"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

type ImageView = { scale: number; x: number; y: number };
type ImageBounds = { viewportWidth: number; viewportHeight: number; fittedWidth: number; fittedHeight: number };

const fittedView: ImageView = { scale: 1, x: 0, y: 0 };
const maxScale = 4;

function imageBounds(width: number, height: number, image: HTMLImageElement): ImageBounds | undefined {
    if (!width || !height || !image.naturalWidth || !image.naturalHeight) return;
    const fit = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    return {
        viewportWidth: width,
        viewportHeight: height,
        fittedWidth: image.naturalWidth * fit,
        fittedHeight: image.naturalHeight * fit,
    };
}

function constrainView(view: ImageView, bounds: ImageBounds): ImageView {
    if (view.scale === fittedView.scale) return fittedView;
    // Use the painted image size so the empty space left by object-contain cannot be dragged.
    const limitX = Math.max(0, (bounds.fittedWidth * view.scale - bounds.viewportWidth) / 2);
    const limitY = Math.max(0, (bounds.fittedHeight * view.scale - bounds.viewportHeight) / 2);
    const x = Math.min(limitX, Math.max(-limitX, view.x));
    const y = Math.min(limitY, Math.max(-limitY, view.y));
    return x === view.x && y === view.y ? view : { ...view, x, y };
}

export function CanvasMaterialPreviewImage({ active, src, alt, onLoad, onError }: {
    active: boolean;
    src: string;
    alt: string;
    onLoad: () => void;
    onError: () => void;
}) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
    const [view, setView] = useState(fittedView);
    const [dragging, setDragging] = useState(false);

    useLayoutEffect(() => {
        if (!active) return;
        const viewport = viewportRef.current!;
        const image = imageRef.current!;
        setView(fittedView);
        setDragging(false);

        const wheel = (event: WheelEvent) => {
            const rect = viewport.getBoundingClientRect();
            const bounds = imageBounds(rect.width, rect.height, image);
            if (!bounds || !event.deltaY) return;
            event.preventDefault();
            event.stopPropagation();
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
                : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? rect.height : 1;
            const factor = Math.pow(1.1, -event.deltaY * unit / 100);
            const x = event.clientX - rect.left - rect.width / 2;
            const y = event.clientY - rect.top - rect.height / 2;
            setView((current) => {
                const scale = Math.min(maxScale, Math.max(fittedView.scale, current.scale * factor));
                if (scale === current.scale) return current;
                const ratio = scale / current.scale;
                return constrainView({ scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio }, bounds);
            });
        };
        viewport.addEventListener("wheel", wheel, { passive: false });
        const observer = new ResizeObserver(([entry]) => {
            const bounds = imageBounds(entry.contentRect.width, entry.contentRect.height, image);
            if (bounds) setView((current) => constrainView(current, bounds));
        });
        observer.observe(viewport);
        return () => {
            observer.disconnect();
            viewport.removeEventListener("wheel", wheel);
            const pointerId = drag.current?.pointerId;
            drag.current = null;
            if (pointerId !== undefined && viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
        };
    }, [active, src]);

    const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (view.scale === fittedView.scale || event.pointerType !== "mouse" || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        setDragging(true);
    };

    const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        const previous = drag.current;
        if (event.pointerId !== previous?.pointerId) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const bounds = imageBounds(rect.width, rect.height, imageRef.current!);
        if (!bounds) return;
        const dx = event.clientX - previous.x;
        const dy = event.clientY - previous.y;
        previous.x = event.clientX;
        previous.y = event.clientY;
        setView((current) => constrainView({ ...current, x: current.x + dx, y: current.y + dy }, bounds));
    };

    const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        setDragging(false);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };

    const cursor = dragging ? "cursor-grabbing" : view.scale > fittedView.scale ? "cursor-grab" : "";
    return <div ref={viewportRef} className={`size-full min-h-0 min-w-0 overflow-hidden select-none ${cursor}`}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag}
        onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
        <img ref={imageRef} src={src} alt={alt} draggable={false} className="block size-full object-contain"
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} onLoad={onLoad} onError={onError} />
    </div>;
}
