import { useEffect, useState } from "react";
import { ArrowUpFromLine, Columns3, Hand, Image, ImageOff, Images, LoaderCircle, MousePointer2, PanelTop, Redo2, RotateCcw, Scan, SlidersHorizontal, Star, Tags, Trash2, Type, Undo2, Video } from "lucide-react";
import { CanvasDock, CanvasToolButton, CanvasToolGroup } from "@/components/canvas/canvas-tools";
import { CanvasConnectionHandle, CanvasInputBadge, CanvasInputChip, CanvasNodeFrame, CanvasResizeHandles } from "@/components/canvas/canvas-node-primitives";
import { CanvasMediaUploadStatus } from "@/components/canvas/canvas-media-upload-status";
import { CanvasMediaError } from "@/components/canvas/canvas-media-error";
import { CanvasReadyImage } from "@/components/canvas/canvas-ready-image";
import { CanvasConfigModelSelect } from "@/components/canvas/canvas-config-model-select";
import { MaterialCard } from "@/features/canvas/components/material-card";
import { MaterialBatchBar } from "@/features/canvas/components/material-batch-bar";
import { useMaterialSelection } from "@/features/canvas/hooks/use-material-selection";
import { canvasThemes } from "@/lib/canvas-theme";
import { resizeCanvasNode } from "@/lib/canvas-resize";
import { useThemeStore } from "@/stores/use-theme-store";
import { models, PictureActions, pictures } from "./scene";

type Props = { readOnly: boolean };

function Buttons({ readOnly }: Props) {
    const [starred, setStarred] = useState(true);
    const [deleted, setDeleted] = useState(false);
    if (deleted) return <CanvasToolButton title="恢复示例" label="恢复示例" icon={<Undo2 size={16} />} onClick={() => setDeleted(false)} />;
    const locked = readOnly ? "当前为只读模式" : undefined;
    return (
        <div className="demo-row">
            <CanvasToolButton title="收藏" icon={<Star size={17} fill={starred ? "#fbbf24" : "none"} />} active={starred} disabled={readOnly} hint={locked} onClick={() => setStarred(!starred)} />
            <CanvasToolButton title="重做" disabled hint="暂无可重做的操作" icon={<Redo2 size={17} />} />
            <CanvasToolButton title="上传中" icon={<ArrowUpFromLine size={17} />} loading />
            <CanvasToolButton title="删除示例" icon={<Trash2 size={17} />} danger disabled={readOnly} hint={locked} onClick={() => setDeleted(true)} />
        </div>
    );
}

function Dock({ readOnly }: Props) {
    const [tool, setTool] = useState("移动");
    return (
        <CanvasDock label="示例工具栏">
            <CanvasToolGroup label="导航">
                <CanvasToolButton title="移动" active={readOnly || tool === "移动"} icon={<Hand size={16} />} onClick={() => setTool("移动")} />
            </CanvasToolGroup>
            <CanvasToolGroup label="插入">
                {(
                    [
                        ["文本", Type],
                        ["图片", Image],
                        ["视频", Video],
                    ] as const
                ).map(([title, Icon]) => (
                    <CanvasToolButton key={title} title={title} active={!readOnly && tool === title} icon={<Icon size={16} />} disabled={readOnly} hint={readOnly ? "当前为只读模式" : undefined} onClick={() => setTool(title)} />
                ))}
            </CanvasToolGroup>
        </CanvasDock>
    );
}

function Frame({ readOnly }: Props) {
    const { node } = canvasThemes[useThemeStore((state) => state.theme)];
    const [box, setBox] = useState({ position: { x: 40, y: 22 }, width: 144, height: 66 });
    return (
        <div className="relative h-[110px] w-56 select-none touch-none">
            <div className="absolute" style={{ left: box.position.x, top: box.position.y, width: box.width, height: box.height }}>
                <CanvasNodeFrame selected={!readOnly} className="grid place-items-center" style={{ background: node.panel, borderColor: node.stroke, color: node.muted }}>
                    <span style={{ font: "12px monospace" }}>
                        {box.width} × {box.height}
                    </span>
                    {(["left", "right"] as const).map((side) => (
                        <CanvasConnectionHandle key={side} nodeWidth={box.width} nodeHeight={box.height} side={side} visible={!readOnly} />
                    ))}
                    {!readOnly && (
                        <CanvasResizeHandles
                            onPointerDown={(event, corner) => {
                                if (event.button !== 0) return;
                                const handle = event.currentTarget;
                                handle.setPointerCapture(event.pointerId);
                                const x = box.position.x + (corner.includes("left") ? 0 : box.width);
                                const y = box.position.y + (corner.includes("top") ? 0 : box.height);
                                handle.onpointermove = (move) => {
                                    const delta = {
                                        x: Math.round(Math.max(12 - x, Math.min(212 - x, move.clientX - event.clientX))),
                                        y: Math.round(Math.max(10 - y, Math.min(100 - y, move.clientY - event.clientY))),
                                    };
                                    setBox(resizeCanvasNode({ ...box.position, width: box.width, height: box.height, corner }, delta, { width: 100, height: 44 }));
                                };
                                handle.onlostpointercapture = () => {
                                    handle.onpointermove = null;
                                };
                            }}
                        />
                    )}
                </CanvasNodeFrame>
            </div>
        </div>
    );
}

function Inputs() {
    const { node } = canvasThemes[useThemeStore((state) => state.theme)];
    const style = { borderColor: node.stroke, color: node.text };
    return (
        <div className="relative flex gap-2 -translate-y-4">
            <CanvasInputChip label="提示词" value="1 个" style={style} />
            <CanvasInputChip label="参考图" value="2 张" style={style} />
            <CanvasInputBadge label="图 1" />
        </div>
    );
}

function Models({ readOnly }: Props) {
    const [value, setValue] = useState("gemini");
    return (
        <div className="w-52">
            <CanvasConfigModelSelect disabled={readOnly} value={value} options={models} onChange={setValue} />
        </div>
    );
}

function ImageDemo() {
    const [index, setIndex] = useState(1);
    return (
        <button aria-label="切换示例图" className="demo-photo" onClick={() => setIndex(1 - index)}>
            <CanvasReadyImage src={pictures[index]} alt="山湖风景" className="object-cover" />
        </button>
    );
}

function Upload({ readOnly }: Props) {
    const [progress, setProgress] = useState<number | null>(64);
    const [running, setRunning] = useState(false);
    useEffect(() => {
        if (!running || progress === null) return;
        const timer = setTimeout(
            () => {
                if (progress === 100) {
                    setProgress(null);
                    setRunning(false);
                } else {
                    setProgress(progress + 5);
                }
            },
            progress === 100 ? 600 : 100,
        );
        return () => clearTimeout(timer);
    }, [progress, running]);
    return (
        <div className="demo-photo">
            <CanvasReadyImage src={pictures[0]} alt="上传示例图" className="object-cover" />
            {progress !== null && (
                <CanvasMediaUploadStatus
                    stage={progress === 100 ? "verifying" : "uploading"}
                    progress={progress}
                    onCancel={
                        readOnly
                            ? undefined
                            : () => {
                                  setRunning(false);
                                  setProgress(null);
                              }
                    }
                />
            )}
            {!readOnly && !running && (
                <button
                    aria-label="重新演示上传"
                    className="demo-replay"
                    onClick={() => {
                        setProgress(0);
                        setRunning(true);
                    }}
                >
                    <RotateCcw size={14} />
                </button>
            )}
        </div>
    );
}

function MaterialCards() {
    const selection = useMaterialSelection("sample");
    const [preview, setPreview] = useState<number>();
    return (
        <div className="relative grid w-52 max-w-full select-none grid-cols-2 gap-2 p-4" {...selection.listProps}>
            {selection.selectionBox}
            {pictures.map((src, index) => (
                <MaterialCard key={index} id={String(index)} title={index ? "山湖视频" : "山湖风景"} selection={selection}
                    starred={index === 0} uploader={index ? "小林" : undefined} duration={index ? 6 : undefined} onPreview={() => setPreview(index)}>
                    <img src={src} alt="" draggable={false} className="size-full object-cover" />
                </MaterialCard>
            ))}
            {preview !== undefined && <button type="button" aria-label="关闭素材预览" className="absolute inset-0 z-10" onClick={() => setPreview(undefined)}>
                <img src={pictures[preview]} alt="" className="size-full rounded-lg object-cover" />
            </button>}
        </div>
    );
}

function BatchActions({ readOnly }: Props) {
    const [result, setResult] = useState("");
    if (result) return <button type="button" onClick={() => setResult("")}>{result} · 恢复示例</button>;
    return <div className="w-full max-w-sm bg-background">
        <MaterialBatchBar count={3} downloading={false} onClear={() => setResult("取消选择")} onDownload={() => setResult("下载")}
            onMove={readOnly ? undefined : () => setResult("移动")} onDelete={readOnly ? undefined : () => setResult("删除确认")} />
    </div>;
}

function Retry() {
    const [state, setState] = useState("failed");
    useEffect(() => {
        if (state !== "busy") return;
        const timer = setTimeout(() => setState("ready"), 900);
        return () => clearTimeout(timer);
    }, [state]);
    return (
        <div className="demo-photo">
            {state === "ready" ? (
                <button aria-label="再次模拟失败" className="size-full" onClick={() => setState("failed")}>
                    <CanvasReadyImage src={pictures[1]} alt="重新加载成功" className="object-cover" />
                </button>
            ) : (
                <CanvasMediaError message="素材加载失败" busy={state === "busy"} onRetry={() => setState("busy")} />
            )}
        </div>
    );
}

export const examples = [
    {
        title: "工具按钮",
        icon: MousePointer2,
        group: "工具与操作",
        name: "CanvasToolButton",
        render: Buttons,
        source: `import { CanvasToolButton } from "@/components/canvas/canvas-tools";
import { Star } from "lucide-react";

<CanvasToolButton
    title="收藏"
    icon={<Star size={16} />}
    active={starred}
    loading={saving}
    disabled={readOnly}
    hint={readOnly ? "当前为只读模式" : undefined}
    onClick={toggleFavorite}
/>`,
    },
    {
        title: "工具分组",
        icon: Columns3,
        group: "工具与操作",
        name: "CanvasDock",
        render: Dock,
        source: `import { CanvasDock, CanvasToolGroup, CanvasToolButton } from "@/components/canvas/canvas-tools";
import { Type, Video } from "lucide-react";

<CanvasDock label="工具栏">
    <CanvasToolGroup label="添加节点">
        <CanvasToolButton title="文本" icon={<Type size={16} />} onClick={addText} />
        <CanvasToolButton title="视频" icon={<Video size={16} />} onClick={addVideo} />
    </CanvasToolGroup>
</CanvasDock>`,
    },
    {
        title: "节点悬浮栏",
        icon: PanelTop,
        group: "工具与操作",
        name: "CanvasNodeToolbarShell",
        render: () => (
            <div className="relative w-full translate-y-[36px]">
                <PictureActions src={pictures[0]} />
            </div>
        ),
        source: `import { useCanvasActions } from "@/components/canvas/canvas-actions";
import { CanvasActionMenu } from "@/components/canvas/canvas-action-menu";
import { CanvasNodeActions, CanvasNodeToolbarShell } from "@/components/canvas/canvas-node-toolbar-shell";
import { Download } from "lucide-react";

const { items } = useCanvasActions<string>(id => [
    { id: "download", label: "下载", icon: Download,
      places: ["toolbar", "menu"], loading: busy, run: () => download(id) },
]);

<CanvasNodeToolbarShell onContextMenu={openMenu}>
    <CanvasNodeActions items={items(node.id, "toolbar")} />
    {menu && <CanvasActionMenu label="图片操作" menu={menu}
        items={items(node.id, "menu")} onClose={closeMenu} />}
</CanvasNodeToolbarShell>`,
    },
    {
        title: "节点与缩放",
        icon: Scan,
        group: "画布节点",
        name: "CanvasNodeFrame",
        render: Frame,
        source: `import { CanvasNodeFrame, CanvasConnectionHandle, CanvasResizeHandles } from "@/components/canvas/canvas-node-primitives";

<CanvasNodeFrame selected={selected}>
    {content}
    <CanvasConnectionHandle side="right" nodeWidth={width} nodeHeight={height}
        visible={!readOnly} onPointerDown={startConnection} />
    {!readOnly && <CanvasResizeHandles onPointerDown={startResize} />}
</CanvasNodeFrame>`,
    },
    {
        title: "输入标签",
        icon: Tags,
        group: "画布节点",
        name: "CanvasInputChip",
        render: Inputs,
        source: `import { CanvasInputChip, CanvasInputBadge } from "@/components/canvas/canvas-node-primitives";

<div className="relative">
    <CanvasInputChip label="参考图" value="2 张" style={{ borderColor: theme.node.stroke }} />
    <CanvasInputBadge label="图 1" kind="image" />
</div>`,
    },
    {
        title: "模型选择",
        icon: SlidersHorizontal,
        group: "画布节点",
        name: "CanvasConfigModelSelect",
        render: Models,
        source: `import { CanvasConfigModelSelect } from "@/components/canvas/canvas-config-model-select";

<CanvasConfigModelSelect value={modelId} options={models}
    disabled={readOnly} onChange={setModelId} />`,
    },
    {
        title: "素材卡片",
        icon: Images,
        group: "素材反馈",
        name: "MaterialCard",
        render: MaterialCards,
        source: `import { MaterialCard } from "@/features/canvas/components/material-card";
import { useMaterialSelection } from "@/features/canvas/hooks/use-material-selection";

const selection = useMaterialSelection(category, items);
<div className="relative grid grid-cols-4 gap-2 p-4" {...selection.listProps}>
    {selection.selectionBox}
    {items.map(item => <MaterialCard key={item.id} id={item.id}
        title={item.title} selection={selection} onPreview={() => preview(item)}>
        <CanvasMaterialThumbnail item={item} />
    </MaterialCard>)}
</div>`,
    },
    {
        title: "素材批量操作",
        icon: Columns3,
        group: "素材反馈",
        name: "MaterialBatchBar",
        render: BatchActions,
        source: `import { MaterialBatchBar } from "@/features/canvas/components/material-batch-bar";

<MaterialBatchBar count={selected.length} downloading={downloading}
    onClear={selection.clear} onDownload={download}
    onMove={canManage ? openFolderPicker : undefined}
    onDelete={canManage ? confirmDelete : undefined} />`,
    },
    {
        title: "图片预览",
        icon: Image,
        group: "素材反馈",
        name: "CanvasReadyImage",
        render: ImageDemo,
        source: `import { CanvasReadyImage } from "@/components/canvas/canvas-ready-image";

<CanvasReadyImage src={src} alt="山湖风景" className="object-cover" onRetry={reloadImage} />`,
    },
    {
        title: "上传进度",
        icon: LoaderCircle,
        group: "素材反馈",
        name: "CanvasMediaUploadStatus",
        render: Upload,
        source: `import { CanvasMediaUploadStatus } from "@/components/canvas/canvas-media-upload-status";

<CanvasMediaUploadStatus stage="uploading" progress={64} onCancel={cancelUpload} />`,
    },
    {
        title: "失败与重试",
        icon: ImageOff,
        group: "素材反馈",
        name: "CanvasMediaError",
        render: Retry,
        source: `import { CanvasMediaError } from "@/components/canvas/canvas-media-error";

<CanvasMediaError message="素材加载失败" busy={retrying} onRetry={retry} />`,
    },
];
