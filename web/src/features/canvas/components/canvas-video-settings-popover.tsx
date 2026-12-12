"use client";

import { CanvasSettingsPopover, type CanvasSettingsPlacement } from "@/components/canvas/canvas-settings-popover";
import { CanvasSettingsSelect, type CanvasSettingsTriggerProps } from "@/components/canvas/canvas-settings-select";

import { VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { billableVideoReferences } from "@/lib/video-config";
import { resolveSelectedModel } from "@/lib/model-selection";
import { useThemeStore } from "@/stores/use-theme-store";
import { useConfigStore, type AiConfig } from "@/stores/use-config-store";
import { CanvasVideoCostEstimate, type VideoCostReference } from "./canvas-video-cost-estimate";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    outputCount?: number;
    referenceVideos?: VideoCostReference[];
    onOutputCountChange?: (count: number) => void;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
} & CanvasSettingsTriggerProps;

export function CanvasVideoSettingsPopover({ config, onConfigChange, outputCount, referenceVideos = [], onOutputCountChange, buttonClassName, placement = "topLeft", buttonIcon, formatSummary = (summary) => summary }: CanvasVideoSettingsPopoverProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const schema = useConfigStore(({ status }) => resolveSelectedModel(status?.videoModels, config.videoProviderId, status?.defaultVideoModelId)?.videoRequestSchema);
    const price = schema?.resolutions.find((option) => option.value === config.vquality)?.price;

    return (
        <CanvasSettingsPopover
            summary={formatSummary(
                `${config.videoMode === "draft" ? "样片 · " : config.videoMode === "final" ? "正式片 · " : ""}${videoResolutionLabel(config.vquality)} · ${videoSizeLabel(config.videoSize || "")} · ${videoSecondsLabel(config.videoSeconds)}${outputCount !== undefined ? ` · ${outputCount} 个` : ""}`,
            )}
            buttonClassName={buttonClassName || "!h-8 !max-w-[170px] !justify-start !rounded-full !px-2.5"}
            buttonIcon={buttonIcon}
            placement={placement}
        >
            <VideoSettingsPanel config={config} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-4" />
            {outputCount !== undefined && onOutputCountChange ? (
                <div className="mt-4 space-y-2">
                    <div className="text-xs" style={{ color: theme.node.muted }}>
                        生成数量
                    </div>
                    <CanvasSettingsSelect
                        aria-label="生成数量"
                        value={String(outputCount)}
                        options={Array.from({ length: 9 }, (_, index) => ({ value: String(index + 1), label: `${index + 1} 个` }))}
                        onChange={(value) => onOutputCountChange(Number(value))}
                    />
                </div>
            ) : null}
            {schema && (
                <CanvasVideoCostEstimate
                    price={price}
                    outputSeconds={Number(config.videoSeconds || schema.defaultDuration)}
                    references={billableVideoReferences(schema, referenceVideos)}
                    count={outputCount}
                />
            )}
        </CanvasSettingsPopover>
    );
}
