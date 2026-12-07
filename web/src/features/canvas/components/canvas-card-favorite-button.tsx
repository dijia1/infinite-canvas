"use client";

import { Star } from "lucide-react";
import type { CanvasCardFavoriteAction } from "../hooks/use-canvas-material-favorite";

export function CanvasCardFavoriteButton({ action }: { action: CanvasCardFavoriteAction }) {
    return <button type="button" aria-label={action.label} aria-pressed={Boolean(action.favorited)} title={action.label}
        aria-disabled={!action.onClick}
        className="absolute right-4 top-4 z-30 grid size-8 place-items-center rounded-md bg-black/65 text-white hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-white aria-disabled:opacity-65"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") event.stopPropagation(); }}
        onClick={(event) => {
            event.stopPropagation();
            action.onClick?.();
        }}>
        <Star aria-hidden className={action.favorited ? "size-4 fill-current text-amber-300" : "size-4"} />
    </button>;
}
