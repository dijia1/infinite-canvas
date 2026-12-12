import { useRef, useState } from "react";
import { Segmented, Switch } from "antd";
import { CircleDot, Grid2x2, Info, Palette, Square } from "lucide-react";
import type { ActionPlace, ActionItem } from "./canvas-actions";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

import { CanvasDock, CanvasToolButton, CanvasToolGroup } from "./canvas-tools";

function DockButtons({ items }: { items: ActionItem[] }) {
    return items.map(item => <CanvasToolButton key={item.id} title={item.title ?? item.label} icon={<item.icon className="size-4.5" />}
        disabled={item.disabled} active={item.active} danger={item.danger} loading={item.loading} hint={item.disabledReason} onClick={item.onClick} />);
}

export function CanvasToolbar({
    actions, backgroundMode, showImageInfo, onBackgroundModeChange, onShowImageInfoChange,
}: {
    actions: (place: ActionPlace) => ActionItem[];
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    onBackgroundModeChange?: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange?: (show: boolean) => void;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const [panelX, setPanelX] = useState(0);
    return (
        <div ref={wrapRef} className="pointer-events-none absolute bottom-5 z-50 flex justify-center" style={{ left: 300, right: 16 }}>
            <CanvasDock label="画布工具栏">
                <CanvasToolGroup label="导航">
                    <DockButtons items={actions("navigation")} />
                </CanvasToolGroup>
                <CanvasToolGroup label="操作">
                    <DockButtons items={actions("history")} />
                </CanvasToolGroup>
                <CanvasToolGroup label="添加节点">
                    <DockButtons items={actions("insert")} />
                    <CanvasToolButton
                        title="画布外观"
                        icon={<Palette className="size-4.5" />}
                        disabled={!onBackgroundModeChange}
                        hint={!onBackgroundModeChange ? "当前为只读模式" : undefined}
                        active={appearanceOpen && !!onBackgroundModeChange}
                        onClick={(event) => {
                            const box = event.currentTarget.getBoundingClientRect();
                            const wrap = wrapRef.current!.getBoundingClientRect();
                            setPanelX(Math.max(124, Math.min(wrap.width - 124, box.left - wrap.left + box.width / 2)));
                            setAppearanceOpen((value) => !value);
                        }}
                    />
                </CanvasToolGroup>
                <CanvasToolGroup label="删除">
                    <DockButtons items={actions("remove")} />
                </CanvasToolGroup>
            </CanvasDock>

            {appearanceOpen && onBackgroundModeChange ? (
                <div
                    className="pointer-events-auto absolute bottom-[72px] z-30 w-[248px] -translate-x-1/2 rounded-xl border p-2.5 shadow-xl backdrop-blur"
                    style={{ left: panelX || "50%", background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    <div className="px-1 pb-2 text-sm font-medium opacity-65">画布外观</div>
                    <div className="px-1 pb-1.5 text-[11px] font-medium opacity-50">网格样式</div>
                    <Segmented
                        className="w-full !p-1 [&_.ant-segmented-group]:!flex [&_.ant-segmented-item]:!min-h-8 [&_.ant-segmented-item]:!flex-1 [&_.ant-segmented-item-label]:!min-h-8 [&_.ant-segmented-item-label]:!leading-8"
                        value={backgroundMode}
                        onChange={(value) => onBackgroundModeChange(value as CanvasBackgroundMode)}
                        options={[
                            {
                                value: "dots",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <CircleDot className="size-4" />点
                                    </span>
                                ),
                            },
                            {
                                value: "lines",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <Grid2x2 className="size-4" />线
                                    </span>
                                ),
                            },
                            {
                                value: "blank",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <Square className="size-4" />
                                        空白
                                    </span>
                                ),
                            },
                        ]}
                    />
                    {onShowImageInfoChange ? (
                        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg px-1.5 py-1">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium opacity-65">
                                <Info className="size-3.5" />
                                图片信息
                            </span>
                            <Switch size="small" checked={showImageInfo} onChange={onShowImageInfoChange} />
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
