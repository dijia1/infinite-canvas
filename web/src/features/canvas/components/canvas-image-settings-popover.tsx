"use client";

import { CanvasCostEstimate } from "@/components/canvas/canvas-cost-estimate";
import { estimateTaskCost } from "@/lib/generation-cost";
import { CanvasSettingsPopover, type CanvasSettingsPlacement } from "@/components/canvas/canvas-settings-popover";
import type { CanvasSettingsTriggerProps } from "@/components/canvas/canvas-settings-select";

import { ImageSettingsPanel, imageBackgroundLabel, imageOutputFormatLabel, imageQualityLabel, imageResolutionLabel, imageSizeLabel } from "@/components/image-settings-panel";
import { imageOptionsForConfig, schemaOptionString, type ImageRequestOptions } from "@/lib/image-request-schema";
import { resolveSelectedModel } from "@/lib/model-selection";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { useConfigStore } from "@/stores/use-config-store";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onProviderOptionsChange?: (options: ImageRequestOptions) => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
    maxCount?: number;
    compact?: boolean;
} & Pick<CanvasSettingsTriggerProps, "buttonIcon">;

export function CanvasImageSettingsPopover({ config, onConfigChange, onProviderOptionsChange, onOpenChange, buttonClassName, placement = "topLeft", maxCount = 15, buttonIcon, compact = false }: CanvasImageSettingsPopoverProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const aiStatus = useConfigStore((state) => state.status);
    const selectedImageModel = resolveSelectedModel(aiStatus?.imageModels, config.imageProviderId, aiStatus?.defaultImageModelId);
    const schema = selectedImageModel?.imageRequestSchema || (config.imageProviderType === aiStatus?.imageProviderType ? aiStatus?.imageRequestSchema : undefined);
    const options = imageOptionsForConfig(schema, config);
    const quality = schemaOptionString(options, "quality") || config.quality || "auto";
    const count = Math.max(1, Math.min(maxCount, Math.floor(Math.abs(Number(config.count)) || 1)));
    const resolution = schemaOptionString(options, "resolution") || config.resolution;
    const price = schema?.fields.find(field => field.key === "resolution")?.options?.find(option => option.value === resolution)?.price;
    const activeSize = schemaOptionString(options, "size") || config.size || "auto";

    return (
        <CanvasSettingsPopover
            summary={imageSettingsSummary(config, schema, options, quality, activeSize, count, compact)}
            buttonClassName={buttonClassName || "!h-8 !max-w-[180px] !justify-start !rounded-full !px-2.5"}
            buttonIcon={buttonIcon}
            placement={placement}
            onOpenChange={onOpenChange}
        >
            <ImageSettingsPanel config={config} schema={schema} maxCount={maxCount} onConfigChange={(key, value) => onConfigChange(key, value)} onProviderOptionsChange={onProviderOptionsChange} theme={theme} className="space-y-4" />
            {schema && <CanvasCostEstimate kind="image" count={count} estimate={estimateTaskCost(price, count)} />}
        </CanvasSettingsPopover>
    );
}

function imageSettingsSummary(config: AiConfig, schema: import("@/lib/image-request-schema").ImageRequestSchema | undefined, options: ImageRequestOptions, quality: string, size: string, count: number, compact = false) {
    if (compact) {
        const resolution = imageResolutionLabel(schemaOptionString(options, "resolution") || config.resolution);
        const format = schema && !schema.fields.some((field) => field.key === "outputFormat")
            ? ""
            : imageOutputFormatLabel(schemaOptionString(options, "outputFormat") || config.outputFormat);
        return [resolution, format].filter(Boolean).join(" · ");
    }
	if (!schema) return [imageQualityLabel(quality), imageSizeLabel(size), imageResolutionLabel(config.resolution), imageOutputFormatLabel(config.outputFormat), imageBackgroundLabel(config.background), `${count} 张`].filter(Boolean).join(" · ");
	const fields = schema.fields
		.map((field) => {
			const value = options[field.key];
			if (value === undefined) return "";
			if (typeof value === "boolean") return `${field.label}${value ? "开" : "关"}`;
			return field.options?.find((item) => item.value === value)?.label || String(value);
		})
		.filter(Boolean);
	return [...fields, `${count} 张`].join(" · ");
}
