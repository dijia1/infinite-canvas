import type { estimateTaskCost } from "@/lib/generation-cost";

const formatCost = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function CanvasCostEstimate({ estimate, count, kind, detail, pending }: {
    estimate: ReturnType<typeof estimateTaskCost>;
    count: number;
    kind: "image" | "video";
    detail?: string;
    pending?: string;
}) {
    return (
        <div className="mt-4 border-t border-current/15 pt-3 text-xs" role="status">
            {estimate ? (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span>{kind === "image" ? "单张" : "单条"}预估 ¥{formatCost.format(estimate.amount)}</span>
                    {count > 1 && <span>合计 ¥{formatCost.format(estimate.total)}</span>}
                    {detail && <span className="opacity-70">{detail}</span>}
                </div>
            ) : pending || "暂无法预估费用"}
        </div>
    );
}
