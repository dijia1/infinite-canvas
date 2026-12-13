import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceURL = new URL("./app-top-nav.tsx", import.meta.url);

test("desktop and mobile navigation each have one material library entry", async () => {
    for (const file of [sourceURL, new URL("./mobile-nav-drawer.tsx", import.meta.url)]) {
        const source = await readFile(file, "utf8");
        assert.equal(source.match(/>\s*素材库\s*</g)?.length, 1);
        assert.doesNotMatch(source, /我的素材|公共素材/);
    }
});

test("top navigation uses the route home target and label and shows the directory name", async () => {
    const source = await readFile(sourceURL, "utf8");

    assert.match(source, /const \{ section, home \} = useNavigationRoute\(\)/);
    assert.match(source, /href=\{home\.href\}/);
    assert.match(source, />\s*\{home\.label\}\s*</);
    assert.doesNotMatch(source, /appPath\("\/logo\.svg"\)/);
    assert.match(source, /session\.data\?\.user\.displayName/);
});

test("top navigation replaces management with the workflow library", async () => {
    const source = await readFile(sourceURL, "utf8");

    assert.match(source, /appPath\("\/workflows"\)/);
    assert.match(source, />\s*自动化流程\s*</);
    assert.doesNotMatch(source, />\s*管理\s*</);
});
