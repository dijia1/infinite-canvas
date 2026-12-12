import { useRef, useState } from "react";
import { Segmented, Switch } from "antd";
import { CircleDot, Eraser, Group, Grid2x2, Hand, Home, Image as ImageIcon, Info, Palette, Redo2, Settings2, Square, Trash2, Type, Undo2, Upload, Video } from "lucide-react";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

import { CanvasDock, CanvasToolButton, CanvasToolGroup } from "./canvas-tools";

export function CanvasToolbar({
    readOnly = false,
    homeLabel,
    onHome,
    selectedCount,
    canUndo,
    canRedo,
    backgroundMode,
    showImageInfo,
    onAddImage,
    onAddVideo,
    onAddText,
    onAddConfig,
    onAddFrame,
    onUndo,
    onRedo,
    onUpload,
    onDelete,
    onClear,
    onDeselect,
    onBackgroundModeChange,
    onShowImageInfoChange,
}: {
    readOnly?: boolean;
    homeLabel: string;
    onHome: () => void;
    selectedCount: number;
    canUndo: boolean;
    canRedo: boolean;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddText: () => void;
    onAddConfig: () => void;
    onAddFrame?: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onDelete: () => void;
    onClear: () => void;
    onDeselect: () => void;
    onBackgroundModeChange?: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange?: (show: boolean) => void;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const [panelX, setPanelX] = useState(0);
    const locked = readOnly ? "当前为只读模式" : undefined;
    const editing = { disabled: readOnly, hint: locked };

    return (
        <div ref={wrapRef} className="pointer-events-none absolute bottom-5 z-50 flex justify-center" style={{ left: 300, right: 16 }}>
            <CanvasDock label="画布工具栏">
                <CanvasToolGroup label="导航">
                    <CanvasToolButton title={homeLabel} icon={<Home className="size-4.5" />} onClick={onHome} />
                </CanvasToolGroup>
                <CanvasToolGroup label="操作">
                    <CanvasToolButton title="移动/选择" icon={<Hand className="size-4.5" />} active={!selectedCount} onClick={onDeselect} />
                    <CanvasToolButton title="撤销" icon={<Undo2 className="size-4.5" />} disabled={readOnly || !canUndo} hint={locked || (!canUndo ? "暂无可撤销的操作" : undefined)} onClick={onUndo} />
                    <CanvasToolButton title="重做" icon={<Redo2 className="size-4.5" />} disabled={readOnly || !canRedo} hint={locked || (!canRedo ? "暂无可重做的操作" : undefined)} onClick={onRedo} />
                </CanvasToolGroup>
                <CanvasToolGroup label="添加节点">
                    <CanvasToolButton {...editing} title="文本" icon={<Type className="size-4.5" />} onClick={onAddText} />
                    <CanvasToolButton {...editing} title="图片" icon={<ImageIcon className="size-4.5" />} onClick={onAddImage} />
                    <CanvasToolButton {...editing} title="视频" icon={<Video className="size-4.5" />} onClick={onAddVideo} />
                    <CanvasToolButton {...editing} title="生成配置" icon={<Settings2 className="size-4.5" />} onClick={onAddConfig} />
                    {onAddFrame && <CanvasToolButton {...editing} title="包裹框" icon={<Group className="size-4.5" />} onClick={onAddFrame} />}
                    <CanvasToolButton {...editing} title="上传图片" icon={<Upload className="size-4.5" />} onClick={onUpload} />
                    <CanvasToolButton
                        title="画布外观"
                        icon={<Palette className="size-4.5" />}
                        disabled={!onBackgroundModeChange}
                        hint={!onBackgroundModeChange ? locked : undefined}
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
                    {!!selectedCount && <CanvasToolButton {...editing} danger title="删除选中" icon={<Trash2 className="size-4.5" />} onClick={onDelete} />}
                    <CanvasToolButton {...editing} danger title="清空画布" icon={<Eraser className="size-4.5" />} onClick={onClear} />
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
