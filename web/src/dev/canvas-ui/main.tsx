import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { ConfigProvider, Modal, Switch, message } from "antd";
import zhCN from "antd/locale/zh_CN";
import { Check, CodeXml, Copy, Layers, LayoutGrid, Menu, Moon, Search, Sun, X } from "lucide-react";
import { getAntThemeConfig } from "@/lib/app-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { Scene } from "./scene";
import { examples } from "./examples";

type Example = (typeof examples)[number];
const groups = [...new Set(examples.map((item) => item.group))];

function Details({ item, readOnly, onClose }: { item: Example; readOnly: boolean; onClose: () => void }) {
    const [copied, setCopied] = useState(false);
    const [messages, holder] = message.useMessage();
    const code = useRef<HTMLElement>(null);
    async function copy() {
        try {
            await navigator.clipboard.writeText(item.source);
            setCopied(true);
        } catch {
            window.getSelection()?.selectAllChildren(code.current!);
            messages.info("已选中代码，请手动复制");
        }
    }
    const Demo = item.render;
    return (
        <Modal open centered width={760} footer={null} title={item.title} onCancel={onClose}>
            {holder}
            <div className="demo-sample detail">
                <Demo readOnly={readOnly} />
            </div>
            <div className="demo-code">
                <header>
                    <span>调用示例</span>
                    <button onClick={copy}>
                        {copied ? <Check size={14} /> : <Copy size={14} />}
                        {copied ? "已复制" : "复制代码"}
                    </button>
                </header>
                <pre>
                    <code ref={code}>{item.source}</code>
                </pre>
            </div>
        </Modal>
    );
}

function Gallery() {
    const theme = useThemeStore((state) => state.theme);
    const dark = theme === "dark";
    const [readOnly, setReadOnly] = useState(false);
    const [search, setSearch] = useState("");
    const [detail, setDetail] = useState<Example>();
    const [navOpen, setNavOpen] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const main = useRef<HTMLElement>(null);
    const query = search.trim().toLowerCase();
    const filtered = examples.filter((item) => [item.title, item.source, item.group].some((value) => value.toLowerCase().includes(query)));
    useEffect(() => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = theme;
    }, [dark, theme]);
    useEffect(() => {
        function shortcut(event: KeyboardEvent) {
            if (event.key === "/" && !detail && event.target !== input.current && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                setNavOpen(true);
                requestAnimationFrame(() => input.current?.focus());
            }
            if (event.key === "Escape") setNavOpen(false);
        }
        window.addEventListener("keydown", shortcut);
        return () => window.removeEventListener("keydown", shortcut);
    }, [detail]);

    function overview() {
        setSearch("");
        setNavOpen(false);
        main.current?.scrollTo(0, 0);
    }

    return (
        <ConfigProvider locale={zhCN} theme={getAntThemeConfig(dark)}>
            <div className="demo-layout" data-open={navOpen}>
                {navOpen && <button aria-label="收起导航" className="demo-scrim" onClick={() => setNavOpen(false)} />}
                <aside>
                    <div className="demo-brand">
                        <span>
                            <Layers size={20} strokeWidth={2.2} />
                        </span>
                        画布组件库
                    </div>
                    <div className="demo-search">
                        <Search size={16} />
                        <input
                            type="search"
                            ref={input}
                            aria-label="搜索组件"
                            placeholder="搜索组件"
                            value={search}
                            onChange={(event) => {
                                setSearch(event.target.value);
                                main.current?.scrollTo(0, 0);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") setNavOpen(false);
                            }}
                        />
                        {search ? (
                            <button aria-label="清空搜索" onClick={overview}>
                                <X size={14} />
                            </button>
                        ) : (
                            <kbd>/</kbd>
                        )}
                    </div>
                    <nav>
                        <button aria-current={!detail && !query ? "page" : undefined} onClick={overview}>
                            <LayoutGrid size={16} />
                            组件总览
                        </button>
                        {groups.map((group) => {
                            const list = filtered.filter((item) => item.group === group);
                            return (
                                list.length > 0 && (
                                    <section key={group}>
                                        <h3>{group}</h3>
                                        {list.map((item) => (
                                            <button
                                                key={item.name}
                                                aria-current={detail === item ? "page" : undefined}
                                                onClick={() => {
                                                    setDetail(item);
                                                    setNavOpen(false);
                                                }}
                                            >
                                                <item.icon size={16} />
                                                {item.title}
                                            </button>
                                        ))}
                                    </section>
                                )
                            );
                        })}
                        {!filtered.length && <p>未找到组件</p>}
                    </nav>
                </aside>
                <main ref={main}>
                    <div className="demo-content">
                        <header className="demo-heading">
                            <button className="demo-menu" aria-label="展开导航" onClick={() => setNavOpen(true)}>
                                <Menu size={20} />
                            </button>
                            <h1>{query ? "搜索结果" : "组件总览"}</h1>
                            <div className="demo-readonly">
                                <label htmlFor="readonly">只读模式</label>
                                <Switch id="readonly" aria-label="只读模式" checked={readOnly} onChange={setReadOnly} size="small" />
                            </div>
                            <div className="demo-toggle">
                                <button aria-label="浅色" aria-pressed={!dark} onClick={() => useThemeStore.setState({ theme: "light" })}>
                                    <Sun size={16} />
                                </button>
                                <button aria-label="深色" aria-pressed={dark} onClick={() => useThemeStore.setState({ theme: "dark" })}>
                                    <Moon size={16} />
                                </button>
                            </div>
                        </header>
                        {!query && <Scene readOnly={readOnly} />}
                        <h2>
                            {query ? "“" + search + "”" : "组件示例"}
                            <span>{filtered.length}</span>
                        </h2>
                        <div className="demo-grid">
                            {filtered.map((item) => (
                                <article key={item.name}>
                                    <div className="demo-sample">
                                        <item.render readOnly={readOnly} />
                                    </div>
                                    <button className="demo-caption" aria-label={item.title + "调用示例"} onClick={() => setDetail(item)}>
                                        <span>
                                            {item.title}
                                            <small>{item.name}</small>
                                        </span>
                                        <CodeXml size={17} />
                                    </button>
                                </article>
                            ))}
                        </div>
                        {!filtered.length && (
                            <div className="demo-empty">
                                未找到相关组件<button onClick={overview}>查看全部</button>
                            </div>
                        )}
                    </div>
                </main>
            </div>
            {detail && <Details item={detail} readOnly={readOnly} onClose={() => setDetail(undefined)} />}
        </ConfigProvider>
    );
}

createRoot(document.getElementById("root")!).render(<Gallery />);
