import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Modal } from "antd";
import { Download, Focus, Image as Picture, Maximize2, Minus, Play, Plus, Settings2, Type } from "lucide-react";
import { CanvasNodeFrame, CanvasConnectionHandle, CanvasInputChip } from "@/components/canvas/canvas-node-primitives";
import { useCanvasActions } from "@/components/canvas/canvas-actions";
import { CanvasActionMenu } from "@/components/canvas/canvas-action-menu";
import { CanvasNodeActions, CanvasNodeToolbarShell } from "@/components/canvas/canvas-node-toolbar-shell";
import { CanvasToolButton } from "@/components/canvas/canvas-tools";
import { CanvasReadyImage } from "@/components/canvas/canvas-ready-image";
import { CanvasConfigModelSelect } from "@/components/canvas/canvas-config-model-select";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { landscape } from "./landscape";

export const pictures = [landscape(false), landscape(true)];
export const models = [
    { id: "gemini", name: "Gemini Nano Banana 3" },
    { id: "seedream", name: "Seedream 5.5" },
];

export function PictureActions({ src }: { src: string }) {
    const [open, setOpen] = useState(false);
    const [menu, setMenu] = useState<{ x: number; y: number }>();
    const { items } = useCanvasActions<void>(() => [
        { id: "preview", label: "查看大图", icon: Maximize2, places: ["toolbar", "menu"], run: () => setOpen(true) },
        { id: "download", label: "下载", title: "下载示例图", icon: Download, places: ["toolbar", "menu"], run: () => {
            const link = document.createElement("a");
            link.href = src;
            link.download = "山湖.svg";
            link.click();
        } },
    ]);
    return (
        <CanvasNodeToolbarShell role="group" aria-label="图片操作" style={{ left: "50%", bottom: "auto", top: -12 }}
            onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>
            <CanvasNodeActions items={items(undefined, "toolbar")} />
            {menu ? <CanvasActionMenu label="图片操作" menu={menu} items={items(undefined, "menu")} onClose={() => setMenu(undefined)} /> : null}
            <Modal open={open} onCancel={() => setOpen(false)} title="山湖" footer={null} centered width={820}>
                <img className="w-full rounded-lg" src={src} alt="山湖风景" />
            </Modal>
        </CanvasNodeToolbarShell>
    );
}

const nodes = [
    { name: "提示词", icon: Type, x: 6, y: 80, w: 214, h: 130 },
    { name: "生成配置", icon: Settings2, x: 304, y: 109, w: 230, h: 162 },
    { name: "生成图片", icon: Picture, x: 618, y: 97, w: 276, h: 158 },
];

export function Scene({ readOnly }: { readOnly: boolean }) {
    const { node, canvas } = canvasThemes[useThemeStore((state) => state.theme)];
    const host = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(900);
    const [zoom, setZoom] = useState(100);
    const [selected, setSelected] = useState(2);
    const [model, setModel] = useState(models[0].id);
    const [picture, setPicture] = useState(0);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
        observer.observe(host.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!busy) return;
        const timer = setTimeout(() => {
            setPicture((current) => 1 - current);
            setSelected(2);
            setBusy(false);
        }, 900);
        return () => clearTimeout(timer);
    }, [busy]);

    const compact = width < 690;
    const baseScale = Math.min(1.06, (width - 24) / 1080);
    const scale = compact ? Math.min(1, width / 320) : (baseScale * zoom) / 100;
    const chip = { borderColor: node.stroke, color: node.muted };
    return (
        <section
            aria-label="交互预览"
            ref={host}
            className="demo-scene"
            style={{ minHeight: compact ? undefined : 300 * baseScale + 62, backgroundColor: canvas.background, backgroundImage: `radial-gradient(${canvas.dot} .85px, transparent 1px)`, backgroundSize: `${20 * scale}px ${20 * scale}px` }}
        >
            <div className="demo-bar">
                <strong>
                    <i />
                    交互预览
                </strong>
                {compact ? (
                    <div className="demo-toggle">
                        {nodes.map(({ name }, i) => (
                            <button key={name} aria-pressed={selected === i} onClick={() => setSelected(i)}>
                                {name}
                            </button>
                        ))}
                    </div>
                ) : (
                    <div className="demo-zoom" style={{ background: node.panel, borderColor: node.stroke }}>
                        <CanvasToolButton title="缩小" icon={<Minus size={15} />} disabled={zoom <= 70} onClick={() => setZoom(zoom - 10)} />
                        <span>{zoom}%</span>
                        <CanvasToolButton title="放大" icon={<Plus size={15} />} disabled={zoom >= 120} onClick={() => setZoom(zoom + 10)} />
                        <CanvasToolButton title="重置视图" icon={<Focus size={15} />} onClick={() => setZoom(100)} />
                    </div>
                )}
            </div>
            <div className="demo-stage" style={{ transform: `translate(-50%,-50%) scale(${scale})`, "--canvas-inverse-scale": 1 / scale } as CSSProperties}>
                {!compact && (
                    <svg width="900" height="306" aria-hidden="true" className="absolute inset-0">
                        {nodes.slice(1).map((to, i) => {
                            const from = nodes[i],
                                x = from.x + from.w,
                                y = from.y + from.h / 2,
                                end = to.y + to.h / 2;
                            return <path key={to.name} d={`M${x} ${y} C${x + 44} ${y}, ${to.x - 44} ${end}, ${to.x} ${end}`} fill="none" stroke={i === selected || i + 1 === selected ? "#458aff" : node.faint} strokeWidth={2} />;
                        })}
                    </svg>
                )}
                {nodes.map(({ name, icon: Icon, x, y, w, h }, i) =>
                    compact && selected !== i ? null : (
                        <div key={name} className="absolute" style={{ width: w, height: h, left: compact ? 450 - w / 2 : x, top: compact ? 104 : y }}>
                            <CanvasNodeFrame selected={selected === i} style={{ background: node.panel, borderColor: node.stroke, color: node.text }} onPointerDown={() => setSelected(i)} onFocus={() => setSelected(i)} className="cursor-pointer shadow-lg">
                                {i !== 2 && (
                                    <div className="demo-node-content">
                                        <b>
                                            <Icon size={16} color={i ? "#50aeed" : "#ae89ff"} />
                                            {name}
                                        </b>
                                        {i === 0 ? (
                                            <p>日落时分，远山与松林倒映在平静的湖面上。暖色天空，层叠的山峦。</p>
                                        ) : (
                                            <>
                                                <CanvasConfigModelSelect disabled={readOnly || busy} value={model} options={models} onChange={setModel} />
                                                <div className="flex gap-1">
                                                    <CanvasInputChip style={chip} label="比例" value="16:9" />
                                                    <CanvasInputChip style={chip} label="尺寸" value="2K" />
                                                </div>
                                                <Button block disabled={readOnly} loading={busy} type="primary" size="small" icon={<Play size={13} />} onClick={() => setBusy(true)}>
                                                    {busy ? "生成中" : "模拟生成"}
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                )}
                                {i === 2 && (
                                    <>
                                        <button className="block size-full cursor-pointer" style={{ borderRadius: "inherit", overflow: "hidden" }} aria-label="选中生成图片" onClick={() => setSelected(i)}>
                                            <CanvasReadyImage src={pictures[picture]} alt="山湖风景" className="object-cover" />
                                        </button>
                                        {selected === i && <PictureActions src={pictures[picture]} />}
                                    </>
                                )}
                                {!compact && i > 0 && <CanvasConnectionHandle nodeWidth={w} nodeHeight={h} side="left" visible />}
                                {!compact && i < 2 && <CanvasConnectionHandle nodeWidth={w} nodeHeight={h} side="right" visible />}
                            </CanvasNodeFrame>
                        </div>
                    ),
                )}
            </div>
        </section>
    );
}
