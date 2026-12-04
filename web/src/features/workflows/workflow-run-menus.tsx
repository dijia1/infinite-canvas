import { Button, Dropdown } from "antd";
import { ChevronDown, Download, Play } from "lucide-react";
import { workflowRunScopeKey } from "./workflow-run-requests";
import type { WorkflowGraph, WorkflowRun, WorkflowRunList, WorkflowRunScope, WorkflowRunScopeState } from "./types";
import { workflowRunScopeLabel, workflowRunStatusText, workflowScopeRestartTarget } from "./workflow-run-state";

type WorkflowRunMenusProps = {
    frames: WorkflowGraph["frames"];
    activeRuns?: WorkflowRunList;
    selectedRun?: WorkflowRun | null;
    unframedRun?: WorkflowRun;
    latestDownloadRuns: WorkflowRun[];
    downloadBusy: boolean;
    canDownloadUnframed: boolean;
    readOnly: boolean;
    scopeStates: ReadonlyMap<string, WorkflowRunScopeState>;
    starting: ReadonlySet<string>;
    pending: ReadonlyMap<string, unknown>;
    runDisabled: (scope: WorkflowRunScope) => boolean;
    startRun: (scope?: WorkflowRunScope) => void;
    openRun: (id: string) => void;
    openHistory: () => void;
    downloadRun: (id: string) => void;
};

export function WorkflowRunMenus({
    frames, activeRuns, selectedRun, unframedRun, latestDownloadRuns, downloadBusy, canDownloadUnframed, readOnly,
    scopeStates, starting, pending, runDisabled, startRun, openRun, openHistory, downloadRun,
}: WorkflowRunMenusProps) {
    const entireWorkflow = { type: "workflow" } as const;
    const workflowKey = workflowRunScopeKey(entireWorkflow);
    const statusRun = selectedRun || unframedRun;
    const frameMenuItems = frames?.map((frame) => {
        const scope = { type: "frame", frameId: frame.id } as const;
        const state = scopeStates.get(workflowRunScopeKey(scope));
        const duplicates = frames.filter((item) => item.name === frame.name);
        const suffix = frame.id.slice(-6);
        const uniqueSuffix = duplicates.filter((item) => item.id.endsWith(suffix)).length === 1;
        const label = duplicates.length < 2 ? frame.name : `${frame.name} · ${uniqueSuffix ? suffix : frame.id}`;
        return { key: frame.id, label: `${label}${state?.activeRunId ? " · 运行中" : ""}`, disabled: runDisabled(scope), onClick: () => startRun(scope) };
    }) ?? [];

    return <>
        {frames?.length ? (
            <Dropdown trigger={["click"]} menu={{ items: latestDownloadRuns.map((run) => ({
                key: run.id, label: workflowRunScopeLabel(run), onClick: () => downloadRun(run.id),
            })) }}>
                <Button type="text" icon={<Download className="size-4" />} loading={downloadBusy} disabled={!latestDownloadRuns.length}>下载 <ChevronDown className="size-3" /></Button>
            </Dropdown>
        ) : (
            <Button type="text" icon={<Download className="size-4" />} loading={downloadBusy} disabled={!canDownloadUnframed} onClick={() => unframedRun && downloadRun(unframedRun.id)}>下载</Button>
        )}
        {activeRuns?.total ? (
            <Dropdown trigger={["click"]} menu={{ items: [
                ...activeRuns.items.map((run) => ({ key: run.id, label: `${workflowRunScopeLabel(run)} · ${workflowRunStatusText(run.status)}`, onClick: () => openRun(run.id) })),
                { key: "history", label: "查看全部运行记录", onClick: openHistory },
            ] }}>
                <Button type="text">{activeRuns.total} 个运行中 <ChevronDown className="size-3" /></Button>
            </Dropdown>
        ) : statusRun ? (
            <Button type="text" onClick={() => openRun(statusRun.id)}>{workflowRunStatusText(statusRun.status)}</Button>
        ) : null}
        {frames?.length ? (
            <Dropdown trigger={["click"]} menu={{ items: [
                ...frameMenuItems,
                { type: "divider" }, { key: "all", label: "运行全部", disabled: runDisabled(entireWorkflow), onClick: () => startRun() },
            ] }}>
                <Button icon={<Play className="size-4" />} disabled={readOnly}>运行 <ChevronDown className="size-3" /></Button>
            </Dropdown>
        ) : (
            <Button icon={<Play className="size-4" />} disabled={runDisabled(entireWorkflow)} loading={starting.has(workflowKey)} onClick={() => startRun()}>
                {pending.has(workflowKey) ? "确认上次运行" : workflowScopeRestartTarget(scopeStates.get(workflowKey)) ? "重新运行" : "运行"}
            </Button>
        )}
    </>;
}
