export type DownloadState = {
    phase: "reading" | "waiting" | "completed" | "cancelled";
    total: number;
    processed: number;
    issued: number;
    failed: number;
    skipped: number;
    currentFilename?: string;
    error?: string;
};

function waitForDownload(ms: number, signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
        signal.addEventListener("abort", abort, { once: true });
    });
}

export type DownloadQueueTiming = {
    now?: () => number;
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export function createDownloadQueue<Target extends { filename: string }>(prepare: (target: Target, signal: AbortSignal) => Promise<() => void>, fallbackError: string,
    { now = () => performance.now(), wait = waitForDownload }: DownloadQueueTiming = {}) {
    let state: DownloadState | null = null;
    let controller: AbortController | null = null;
    let lastIssued = -Infinity;
    let failedTargets: Target[] = [];
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach(listener => listener());
    const publish = (patch: Partial<DownloadState>) => { state = { ...state!, ...patch }; notify(); };

    const start = async (targets: readonly Target[], skipped = 0) => {
        if (controller || (!targets.length && !skipped)) return false;
        if (!targets.length) {
            failedTargets = [];
            state = { phase: "completed", total: 0, processed: 0, issued: 0, failed: 0, skipped };
            notify();
            return true;
        }
        const snapshot = targets.map(target => ({ ...target }));
        const current = new AbortController(); controller = current; failedTargets = [];
        state = { phase: "reading", total: snapshot.length, processed: 0, issued: 0, failed: 0, skipped }; notify();
        try {
            for (const target of snapshot) {
                current.signal.throwIfAborted();
                publish({ phase: "reading", currentFilename: target.filename });
                try {
                    const issue = await prepare(target, current.signal);
                    current.signal.throwIfAborted();
                    publish({ phase: "waiting" });
                    // Pace the browser's downloads across retries and consecutive batches.
                    const remaining = 200 - (now() - lastIssued);
                    if (remaining > 0) await wait(Math.ceil(remaining) + 1, current.signal);
                    current.signal.throwIfAborted();
                    issue(); lastIssued = now();
                    publish({ processed: state!.processed + 1, issued: state!.issued + 1 });
                } catch (error) {
                    if (current.signal.aborted) throw error;
                    failedTargets.push(target);
                    publish({ processed: state!.processed + 1, failed: state!.failed + 1, error: `${target.filename}：${error instanceof Error ? error.message : fallbackError}` });
                }
            }
            controller = null; publish({ phase: "completed", currentFilename: undefined });
        } catch (error) {
            controller = null;
            if (!current.signal.aborted) throw error;
            publish({ phase: "cancelled", currentFilename: undefined });
        }
        return true;
    };
    return {
        start,
        retry: () => start(failedTargets),
        cancel: () => controller?.abort(),
        dismiss: () => { if (!controller) { state = null; failedTargets = []; notify(); } },
        getSnapshot: () => state,
        isBusy: () => controller !== null,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
