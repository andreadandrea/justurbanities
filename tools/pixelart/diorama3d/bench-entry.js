// Browser-side benchmark helpers (bundled by bench.mjs). Exposes window.__bench.
import { createDiorama } from "./diorama.js";

async function run3d(opts, frames = 40, warm = 6) {
  const canvas = document.createElement("canvas");
  canvas.width = opts.w; canvas.height = opts.h;
  document.body.appendChild(canvas);
  const d = await createDiorama(canvas, opts);
  const gl = d.renderer.getContext();
  const px = new Uint8Array(4);
  for (let i = 0; i < warm; i++) d.render(1 / 60);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const submit = [], full = [];
  for (let i = 0; i < frames; i++) {
    const t0 = performance.now();
    d.render(1 / 60);
    const t1 = performance.now();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);   // forces the GPU (here: SwiftShader CPU raster) to finish
    const t2 = performance.now();
    submit.push(t1 - t0); full.push(t2 - t0);
  }
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const out = { opts: { px: opts.px, npcs: opts.npcs, shadows: !!opts.shadows, postFullRes: !!opts.postFullRes, dither: !!opts.dither, w: opts.w, h: opts.h },
    rt: [d.rtW, d.rtH], submitMs: +med(submit).toFixed(2), frameMs: +med(full).toFixed(2), info: d.info() };
  if (performance.memory) out.jsHeapMB = +(performance.memory.usedJSHeapSize / 1048576).toFixed(1);
  window.__last = canvas;
  d.dispose(); canvas.remove();
  return out;
}

async function run2d({ w, h, n, frames = 40, warm = 6 }) {
  const meta = await (await fetch("atlas.json")).json();
  const img = await new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = j; i.src = "atlas.png"; });
  const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h; document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d"); ctx.imageSmoothingEnabled = false;
  const S = meta.cell, scale = 3;
  const sprites = Array.from({ length: n }, (_, i) => ({ x: Math.random() * w, y: 200 + Math.random() * (h - 260), row: i % meta.rows, v: 40 + Math.random() * 60 }));
  const draw = (t) => {
    ctx.fillStyle = "#6b8a47"; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#5c5862"; ctx.fillRect(0, h * 0.45, w, h * 0.12);
    for (let i = 0; i < 40; i++) { ctx.fillStyle = i % 2 ? "#a85a3f" : "#d08a5c"; ctx.fillRect(i * (w / 40), h * 0.2, w / 40 - 4, h * 0.22); }   // "buildings"
    const step = ((t * 8) | 0) % 4;
    for (const s of sprites) { s.x = (s.x + s.v / 60) % w; ctx.drawImage(img, (8 + step) * S, s.row * S, S, S, s.x | 0, s.y | 0, S * scale, S * scale); }
  };
  for (let i = 0; i < warm; i++) draw(i / 60);
  const times = [];
  for (let i = 0; i < frames; i++) { const t0 = performance.now(); draw(i / 60); ctx.getImageData(0, 0, 1, 1); times.push(performance.now() - t0); }
  canvas.remove();
  const med = [...times].sort((a, b) => a - b)[times.length >> 1];
  return { w, h, sprites: n, frameMs: +med.toFixed(2) };
}

// final frame as PNG data URL (read in the same task as the render, so the drawing buffer is still valid)
async function shot(opts, advance = 90) {
  const canvas = document.createElement("canvas"); canvas.width = opts.w; canvas.height = opts.h; document.body.appendChild(canvas);
  const d = await createDiorama(canvas, opts);
  for (let i = 0; i < advance; i++) d.render(1 / 60);
  const url = canvas.toDataURL("image/png");
  d.dispose(); canvas.remove();
  return url;
}

window.__bench = { run3d, run2d, shot };
