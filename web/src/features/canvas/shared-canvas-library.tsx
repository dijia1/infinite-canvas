"use client";

import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Spin } from "antd";
import Link from "next/link";
import { appPath } from "@/lib/app-path";
import { fetchSharedCanvases, sharedCanvasListKey, type SharedCanvasSummary } from "@/services/api/shared-canvas";
import { CanvasDeleteProjectsDialog } from "./components/canvas-delete-projects-dialog";
import { CanvasProjectCard } from "./components/canvas-project-card";
import { describeCanvasSummaryCounts } from "./components/canvas-project-card-actions";
import { selectCanvasProjectSummaries, useCanvasStore } from "./stores/use-canvas-store";

export default function SharedCanvasLibrary() {
    const shared = useQuery({ queryKey: sharedCanvasListKey, queryFn: fetchSharedCanvases, refetchInterval: 10_000 });
    const ready = useCanvasStore((state) => state.hydrated && state.readyForCanvasMutations);
    const summaries = useCanvasStore((state) => state.summaries);
    const projects = useCanvasStore((state) => state.projects);
    const projectSync = useCanvasStore((state) => state.projectSync);
    const summariesLoaded = useCanvasStore((state) => state.summariesLoaded);
    const owned = new Map(selectCanvasProjectSummaries({ summaries, projects, projectSync, summariesLoaded }).map((item) => [item.id, item]));
    const items = (shared.data || []).filter((item) => !item.mine || !ready || !summariesLoaded || owned.has(item.id));

    return (
        <main className="h-full overflow-auto bg-background text-foreground">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10">
                <header className="border-b border-stone-200 pb-6 dark:border-stone-800">
                    <p className="text-xs text-stone-500">画布库</p>
                    <h1 className="mt-3 text-3xl font-semibold">共享画布</h1>
                </header>
                {shared.isPending ? <div className="py-28 text-center"><Spin /></div>
                    : shared.isError && !shared.data ? <Alert type="error" showIcon title={shared.error.message} action={<Button onClick={() => void shared.refetch()}>重试</Button>} />
                    : items.length ? (
                        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                            {items.map((item) => item.mine && ready
                                ? <CanvasProjectCard key={JSON.stringify([item.ownerUid, item.id])} project={owned.get(item.id) ?? item} scope={{ ownerUid: item.ownerUid, projectId: item.id }} shared invitation invitedCount={item.viewerCount} />
                                : <SharedCanvasCard key={JSON.stringify([item.ownerUid, item.id])} project={item} />)}
                        </div>
                    ) : <Empty className="py-24" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无共享画布" />}
            </div>
            <CanvasDeleteProjectsDialog sharedIds={new Set(shared.data?.filter((item) => item.mine).map((item) => item.id))} />
        </main>
    );
}

function SharedCanvasCard({ project }: { project: SharedCanvasSummary }) {
    const href = project.mine ? `/canvas/${encodeURIComponent(project.id)}` : `/shared-canvas/${encodeURIComponent(project.ownerUid)}/${encodeURIComponent(project.id)}`;
    return (
        <Link href={appPath(href)} className="flex min-h-44 flex-col justify-between rounded-2xl bg-[#f1eee8] p-5 transition hover:bg-[#ebe6dc] dark:bg-white/5 dark:hover:bg-white/10">
            <div>
                <h2 className="truncate text-xl font-semibold">{project.title}</h2>
                <p className="mt-3 text-sm leading-6 text-stone-600 dark:text-stone-400">{describeCanvasSummaryCounts(project)}</p>
            </div>
            <div className="mt-8 flex min-w-0 flex-col gap-1">
                <p className="text-xs text-stone-500">更新于 {new Date(project.updatedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>
                <p className="truncate text-xs text-stone-700 dark:text-stone-200">{project.ownerName}</p>
            </div>
        </Link>
    );
}
