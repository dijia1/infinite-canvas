import { VideoQueryTransientError } from "@/services/api/video";
import { ImageQueryTransientError } from "@/services/api/image";

export function createTaskObservations(sessionScope: () => string | undefined, hasNode: (id: string) => boolean) {
    const taskOperations = new Set<{ controller: AbortController; scope: string | undefined; nodeId: string }>();
    const beginTaskOperation = (nodeId: string) => {
        const operation = { controller: new AbortController(), scope: sessionScope(), nodeId };
        taskOperations.add(operation);
        return operation;
    };
    const stopTaskObservations = (all = false) => {
        const scope = sessionScope();
        for (const operation of taskOperations) {
            if (all || operation.scope !== scope || !hasNode(operation.nodeId)) {
                operation.controller.abort();
                taskOperations.delete(operation);
            }
        }
    };
    const finishTaskOperation = (operation: ReturnType<typeof beginTaskOperation>) => taskOperations.delete(operation);
    return { beginTaskOperation, finishTaskOperation, stopTaskObservations };
}

export const waitForTask = (signal: AbortSignal, delay: number) =>
    new Promise<void>((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, delay);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) {
            signal.removeEventListener("abort", abort);
            abort();
        }
    });
export const queryTask = async <T,>(query: () => Promise<T>, signal: AbortSignal, retryDelay = 12_000): Promise<T> => {
    for (let retry = 0; ; retry++) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        try {
            return await query();
        } catch (error) {
            if (!(error instanceof VideoQueryTransientError || error instanceof ImageQueryTransientError) || retry >= 3 || signal.aborted) throw error;
            await waitForTask(signal, retryDelay * (retry + 1));
        }
    }
};
