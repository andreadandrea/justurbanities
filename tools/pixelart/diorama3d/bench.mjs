// Headless benchmark: node bench.mjs <webDir> [playwright-core path]
// webDir must contain atlas.png + atlas.json (see ../make_atlas.py). Writes bundle + results JSON there.
// NOTE: headless Chrome here uses SwiftShader (CPU rasteriser). Absolute GPU times are NOT representative of devices;
// what the numbers do show reliably is draw calls, triangles, memory and how cost scales with pixel count / sprites.
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import path from "node:path";

const webDir = path.resolve(process.argv[2]);
const require = createRequire(path.join(webDir, "../package.json"));
const { chromium } = require("playwright-core");
await build({ entryPoints: [new URL("./bench-entry.js", import.meta.url).pathname], bundle: true, minify: true, format: "esm",
  outfile: path.join(webDir, "bench.bundle.js"), nodePaths: [path.join(webDir, "../node_modules")], logLevel: "error" });
await build({ entryPoints: [new URL("./diorama.js", import.meta.url).pathname], bundle: true, minify: true, format: "esm",
  outfile: path.join(webDir, "diorama.bundle.js"), nodePaths: [path.join(webDir, "../node_modules")], logLevel: "error" });
const raw = readFileSync(path.join(webDir, "diorama.bundle.js"));
const bundle = { minKB: +(raw.length / 1024).toFixed(1), gzipKB: +(gzipSync(raw).length / 1024).toFixed(1) };

writeFileSync(path.join(webDir, "index.html"), `<!doctype html><meta charset=utf-8><script type=module src=bench.bundle.js></script>`);
const types = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".json": "application/json" };
const srv = createServer((q, r) => {
  const f = path.join(webDir, q.url === "/" ? "index.html" : decodeURIComponent(q.url.split("?")[0]));
  try { statSync(f); r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); r.end(readFileSync(f)); }
  catch { r.writeHead(404); r.end(); }
}).listen(0);
const port = srv.address().port;

const browser = await chromium.launch({ executablePath: process.env.CHROME || "/opt/pw-browsers/chromium", headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-precise-memory-info"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__bench);
const base = { w: 1280, h: 720, px: 3, npcs: 8, shadows: false, postFullRes: false, dither: false, outlines: true };
const scen3d = [
  ["default px3 / 8 npc", {}],
  ["px1", { px: 1 }], ["px2", { px: 2 }], ["px4", { px: 4 }],
  ["64 npc", { npcs: 64 }], ["256 npc", { npcs: 256 }], ["1024 npc", { npcs: 1024 }],
  ["shadows on", { shadows: true }], ["dither on", { dither: true }],
  ["post at FULL res (naive)", { postFullRes: true }], ["post at FULL res px2", { postFullRes: true, px: 2 }],
  ["mobile 390x844 px2", { w: 390, h: 844, px: 2 }],
];
const results = { bundle, three: [], canvas2d: [], errors };
for (const [name, o] of scen3d) {
  const r = await page.evaluate((opt) => window.__bench.run3d(opt), { ...base, ...o });
  results.three.push({ name, ...r }); console.log(name.padEnd(28), JSON.stringify({ rt: r.rt, submit: r.submitMs, frame: r.frameMs, calls: r.info.calls, tris: r.info.triangles }));
}
for (const n of [8, 64, 256, 1024]) {
  const r = await page.evaluate((a) => window.__bench.run2d(a), { w: 1280, h: 720, n });
  results.canvas2d.push(r); console.log("canvas2d", JSON.stringify(r));
}
// screenshots of the final frame for visual verification
for (const [file, o] of [["shot_px3.png", {}], ["shot_px2_dither.png", { px: 2, dither: true }], ["shot_px4.png", { px: 4 }], ["shot_mobile.png", { w: 390, h: 844, px: 2 }]]) {
  const url = await page.evaluate((opt) => window.__bench.shot(opt), { ...base, ...o });
  writeFileSync(path.join(webDir, file), Buffer.from(url.split(",")[1], "base64"));
}
await browser.close(); srv.close();
writeFileSync(path.join(webDir, "bench-results.json"), JSON.stringify(results, null, 1));
console.log("bundle", bundle, "errors", errors.slice(0, 5));
