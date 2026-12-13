"use client";

import { useQuery } from "@tanstack/react-query";
import { GitBranch, Library, Users, Menu } from "lucide-react";
import Link from "next/link";
import { useNavigationRoute } from "./use-navigation-route";
import { useEditorNavigation } from "./editor-navigation";
import { useState, type ReactNode } from "react";

import { AppActions } from "@/components/layout/app-actions";
import { AppConfigModal } from "@/components/layout/app-config-modal";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { appPath } from "@/lib/app-path";
import { cn } from "@/lib/utils";
import { useMaterialLibrary } from "./material-library";
import { portalSessionQuery } from "@/services/api/session";

export function AppTopNav() {
    const { section, home } = useNavigationRoute();
    const editorNavigation = useEditorNavigation();
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const library = useMaterialLibrary();
    const session = useQuery(portalSessionQuery);
    const slug = section;
    const activeToolSlug = navigationTools.some((tool) => tool.slug === slug) ? (slug as NavigationToolSlug) : undefined;

    return (
        <>
                <header className="sticky top-0 z-20 h-16 shrink-0 border-b border-stone-200 bg-background/90 backdrop-blur-xl dark:border-stone-800">
                    <div className="flex h-full w-full items-stretch justify-between gap-5 px-4 sm:px-6">
                        <div className="flex min-w-0 items-center">
                            <a
                                href={home.href}
                                onClick={(event) => {
                                    if (home.href === "/" || !editorNavigation || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                    event.preventDefault();
                                    void editorNavigation.navigate(home.href);
                                }}
                                className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-stone-300 px-3 text-sm font-medium text-stone-700 transition hover:border-stone-400 hover:bg-stone-100 hover:text-stone-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 dark:border-stone-700 dark:text-stone-200 dark:hover:border-stone-600 dark:hover:bg-stone-800 dark:hover:text-white"
                            >
                                {home.label}
                            </a>

                            <button
                                type="button"
                                className="ml-3 inline-flex size-8 shrink-0 items-center justify-center text-stone-600 transition hover:text-stone-950 md:hidden dark:text-stone-300 dark:hover:text-white"
                                onClick={() => setMobileNavOpen(true)}
                                aria-label="打开导航菜单"
                                title="导航菜单"
                            >
                                <Menu className="size-5" />
                            </button>

                            <nav className="hide-scrollbar ml-8 hidden h-16 min-w-0 items-center gap-7 overflow-x-auto md:flex">
                                {navigationTools.map((tool) => {
                                    const Icon = tool.icon;
                                    const active = tool.slug === activeToolSlug;
                                    return (
                                        <Link
                                            key={tool.slug}
                                            aria-current={active ? "page" : undefined}
                                            href={appPath(`/${tool.slug}`)}
                                            className={cn(
                                                "relative flex h-16 shrink-0 items-center gap-2 text-sm leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-px",
                                                active
                                                    ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100"
                                                    : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
                                            )}
                                        >
                                            <Icon className="size-4" />
                                            <span className="truncate">{tool.label}</span>
                                        </Link>
                                    );
                                })}
                                <TopMaterialButton active={library.open} onClick={library.toggle}>
                                    <Library className="size-4" />
                                    素材库
                                </TopMaterialButton>
                                <Link
                                    href={appPath("/workflows")}
                                    aria-current={section === "workflows" ? "page" : undefined}
                                    className={cn(
                                        "relative flex h-16 shrink-0 items-center gap-2 text-sm leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-px",
                                        section === "workflows"
                                            ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100"
                                            : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
                                    )}
                                >
                                    <GitBranch className="size-4" />
                                    自动化流程
                                </Link>
                                <Link
                                    href={appPath("/shared-canvas")}
                                    aria-current={section === "shared-canvas" ? "page" : undefined}
                                    className={cn(
                                        "relative flex h-16 shrink-0 items-center gap-2 text-sm leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-px",
                                        section === "shared-canvas"
                                            ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100"
                                            : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
                                    )}
                                >
                                    <Users className="size-4" />
                                    共享画布
                                </Link>
                            </nav>
                        </div>

                        <div className="my-auto flex h-9 min-w-0 items-center justify-end gap-2 justify-self-end whitespace-nowrap">
                            {session.data?.user.displayName ? (
                                <span className="max-w-32 truncate text-sm text-stone-600 dark:text-stone-300" title={session.data.user.displayName}>
                                    {session.data.user.displayName}
                                </span>
                            ) : null}
                            <AppActions />
                        </div>
                    </div>
                </header>

            <MobileNavDrawer
                open={mobileNavOpen}
                activeToolSlug={activeToolSlug}
                onClose={() => setMobileNavOpen(false)}
                onToggleMaterials={library.toggle}
                materialsOpen={library.open}
                workflowActive={section === "workflows"}
                sharedCanvasActive={section === "shared-canvas"}
            />
            <AppConfigModal />
        </>
    );
}

function TopMaterialButton({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
    return (
        <button
            type="button"
            className={cn(
                "relative flex h-16 shrink-0 items-center gap-2 text-sm leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-px",
                active ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100" : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
            )}
            aria-expanded={active}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
