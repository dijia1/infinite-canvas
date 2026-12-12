"use client";

import { LoaderCircle, RefreshCw } from "lucide-react";

type RetryProps = {
    onRetry: () => void;
    busy?: boolean;
    retryLabel?: string;
};

export function CanvasRetryButton({ onRetry, busy, retryLabel = "重试" }: RetryProps) {
    return (
        <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded border border-current/50 px-1.5 py-0.5 hover:bg-current/10 focus-visible:outline-2 disabled:opacity-60"
            disabled={busy}
            aria-busy={busy || undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onRetry();
            }}
        >
            {busy ? <LoaderCircle className="size-3 motion-safe:animate-spin" /> : <RefreshCw className="size-3" />}
            {busy ? "重试中…" : retryLabel}
        </button>
    );
}

const placementStyles = {
    cover: "inset-0 flex-col bg-stone-100 text-stone-600 dark:bg-stone-900 dark:text-stone-300",
    bottom: "inset-x-2 bottom-2 rounded bg-stone-100/90 text-stone-600 dark:bg-stone-900/90 dark:text-stone-300",
    top: "inset-x-2 top-2 rounded bg-black/80 text-white",
};

export function CanvasMediaError({ message, placement = "cover", ...retry }: RetryProps & { message: string; placement?: keyof typeof placementStyles }) {
    return (
        <div
            role="alert"
            className={`absolute flex items-center justify-center gap-2 p-2 text-center text-xs ${placementStyles[placement]}`}
            onMouseDown={(event) => {
                if (placement === "top") event.stopPropagation();
            }}
            onPointerDown={(event) => {
                if (placement === "top") event.stopPropagation();
            }}
        >
            <span className="min-w-0 break-words">{message}</span>
            <CanvasRetryButton {...retry} />
        </div>
    );
}
