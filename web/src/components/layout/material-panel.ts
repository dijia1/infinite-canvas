export type MaterialSource = "canvas" | "private" | "public";

export function materialSource(source: MaterialSource, hasCanvas: boolean): MaterialSource {
    return source === "canvas" && !hasCanvas ? "private" : source;
}

export function materialSources(hasCanvas: boolean) {
    return [
        ...(hasCanvas ? [{ value: "canvas" as const, label: "当前画布" }] : []),
        { value: "private" as const, label: "我的素材" },
        { value: "public" as const, label: "公共素材" },
    ];
}
