"use client";

import { Drawer } from "antd";
import { GitBranch, Library, Users } from "lucide-react";
import Link from "next/link";

import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { appPath } from "@/lib/app-path";
import { cn } from "@/lib/utils";

type MobileNavDrawerProps = {
    open: boolean;
    activeToolSlug?: NavigationToolSlug;
    onClose: () => void;
    onToggleMaterials: () => void;
    materialsOpen: boolean;
    workflowActive: boolean;
    sharedCanvasActive?: boolean;
};

export function MobileNavDrawer({ open, activeToolSlug, onClose, onToggleMaterials, materialsOpen, workflowActive, sharedCanvasActive }: MobileNavDrawerProps) {
    return (
        <Drawer title="导航" placement="left" size={280} open={open} onClose={onClose} className="md:hidden">
            <div className="space-y-1">
                {navigationTools.map((tool) => {
                    const Icon = tool.icon;
                    const active = tool.slug === activeToolSlug;
                    return (
                        <Link
                            key={tool.slug}
                            aria-current={active ? "page" : undefined}
                            href={appPath(`/${tool.slug}`)}
                            onClick={onClose}
                            className={cn(
                                "flex items-center gap-3 rounded-lg px-3 py-3 text-base transition",
                                active ? "bg-stone-100 font-medium text-stone-950 dark:bg-stone-800 dark:text-stone-100" : "text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-100",
                            )}
                        >
                            <Icon className="size-5" />
                            <span>{tool.label}</span>
                        </Link>
                    );
                })}
                <button
                    type="button"
                    aria-expanded={materialsOpen}
                    onClick={() => {
                        onClose();
                        onToggleMaterials();
                    }}
                    className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-base transition",
                        materialsOpen ? "bg-stone-100 font-medium text-stone-950 dark:bg-stone-800 dark:text-stone-100" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800")}
                >
                    <Library className="size-5" />
                    <span>素材库</span>
                </button>
                <Link
                    href={appPath("/workflows")}
                    aria-current={workflowActive ? "page" : undefined}
                    onClick={onClose}
                    className={cn(
                        "flex items-center gap-3 rounded-lg px-3 py-3 text-base transition",
                        workflowActive ? "bg-stone-100 font-medium text-stone-950 dark:bg-stone-800 dark:text-stone-100" : "text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-100",
                    )}
                >
                    <GitBranch className="size-5" />
                    <span>自动化流程</span>
                </Link>
                <Link
                    href={appPath("/shared-canvas")}
                    aria-current={sharedCanvasActive ? "page" : undefined}
                    onClick={onClose}
                    className={cn(
                        "flex items-center gap-3 rounded-lg px-3 py-3 text-base transition",
                        sharedCanvasActive ? "bg-stone-100 font-medium text-stone-950 dark:bg-stone-800 dark:text-stone-100" : "text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-100",
                    )}
                >
                    <Users className="size-5" />
                    <span>共享画布</span>
                </Link>
            </div>
        </Drawer>
    );
}
