import type { ReactNode } from "react";
import { Compass, Focus, HelpCircle } from "lucide-react";
import { useState } from "react";
import { Modal, Tooltip } from "antd";

import { CanvasDock, CanvasToolButton } from "./canvas-tools";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasZoomControlsProps = {
    frameShortcuts?: boolean;
    viewing?: boolean;
    scale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
};

export function CanvasZoomControls({ frameShortcuts = false, viewing = false, scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap }: CanvasZoomControlsProps) {
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];

    return (
        <div className="absolute bottom-5 left-5 z-50" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <CanvasDock label="视图控制">
                <CanvasToolButton title={isMiniMapOpen ? "关闭小地图" : "打开小地图"} active={isMiniMapOpen} icon={<Compass className="size-4" />} onClick={onToggleMiniMap} />
                <CanvasToolButton title="重置视图" icon={<Focus className="size-4" />} onClick={onReset} />
                <Tooltip title="放大/缩小画布">
                    <input
                        type="range"
                        min="5"
                        max="500"
                        step="1"
                        value={Math.round(scale * 100)}
                        className="w-24"
                        style={{ accentColor: theme.node.activeStroke }}
                        onChange={(event) => onScaleChange(Number(event.target.value) / 100)}
                        aria-label="放大/缩小画布"
                    />
                </Tooltip>
                <span className="w-10 text-right text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {Math.round(scale * 100)}%
                </span>
                <CanvasToolButton title="快捷键" active={shortcutsOpen} icon={<HelpCircle className="size-4" />} onClick={() => setShortcutsOpen(true)} />
            </CanvasDock>
            <Modal title="快捷键" open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-3 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut label={viewing ? "空白处拖动" : "中键 / 空格 + 空白处拖动"} value="平移视图" />
                    <Shortcut label="滚轮" value="缩放画布" />
                    {!viewing ? (
                        <>
                            <Shortcut label="空白处左键拖动" value="框选多个节点" />
                            <Shortcut label="Ctrl + 空白处划线" value="切断连线" />
                            <Shortcut label="Ctrl / Cmd + Z" value="撤销（Shift + Z 重做）" />
                            <Shortcut label="Shift / Ctrl / Cmd + 点击" value="追加选择节点" />
                            <Shortcut label="Ctrl / Cmd + C / V" value="复制 / 粘贴节点" />
                            {frameShortcuts ? <Shortcut label="Alt + 拖动" value="移出所属包裹框" /> : null}
                            <Shortcut label="Delete / Backspace" value="删除选中" />
                        </>
                    ) : null}
                </div>
            </Modal>
        </div>
    );
}

function Shortcut({ label, value }: { label: ReactNode; value: string }) {
    return (
        <div className="flex items-center justify-between gap-4">
            <span className="text-base font-medium">{label}</span>
            <span className="opacity-60">{value}</span>
        </div>
    );
}
