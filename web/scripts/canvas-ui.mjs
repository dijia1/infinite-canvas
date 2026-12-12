// This entry point runs independently of Next, Portal, and the application bootstrap.
import { resolve } from "node:path";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

async function preview() {
    const from = resolve("src/app/globals.css");
    const [bundle, styles, reset, gallery] = await Promise.all([
        Bun.build({
            entrypoints: ["src/dev/canvas-ui/main.tsx"],
            target: "browser",
            format: "iife",
            minify: true,
            define: { "process.env.NODE_ENV": '"production"' },
        }),
        postcss([tailwindcss({ optimize: true })]).process(await Bun.file(from).text(), { from }),
        Bun.file("node_modules/antd/dist/reset.css").text(),
        Bun.file("src/dev/canvas-ui/gallery.css").text(),
    ]);
    if (!bundle.success) throw new AggregateError(bundle.logs, "组件预览构建失败");
    const js = await bundle.outputs[0].text();
    return `<!doctype html>
<html lang="zh-CN" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; img-src data: blob:">
<title>画布组件库 · 无限画布</title>
<style>${reset}\n${styles.css}\n${gallery}</style>
</head>
<body><div id="root"></div><script>${js.replace(/<\/script/gi, "<\\/script")}</script></body>
</html>`;
}

const output = process.argv[2];
if (output) {
    if (!output.endsWith(".html")) throw new Error("请指定 .html 文件路径");
    await Bun.write(output, await preview());
    console.log(resolve(output));
} else {
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 4100,
        async fetch(request) {
            if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
            return new Response(await preview(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
        },
    });
    console.log("画布组件库", server.url.href);
}
