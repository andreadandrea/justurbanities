#!/usr/bin/env python3
"""Pixel-art pipeline for Justurbanities reference sheets (numpy + Pillow only).

Stages (each is a pure function so it can be unit-tested and re-run deterministically):

  1. recognise   find the figures in a reference-sheet panel (paper-colour mask, hole filling,
                 split by empty columns) -> list of RGBA cut-outs, left to right
  2. pixelise    premultiplied area downscale to a fixed sprite height, shared palette
                 (k-means in OKLab), 1px ink outline, speckle clean-up, bottom-centre anchor
  3. animate     idle / walk frames derived from the directional stills (bob, foot lift, stride shear)
  4. export      frame PNGs named like the game's animations.json (char_<id>_walk_down_01 ...)

Usage:
  python tools/pixelart/pixelart.py characters --id samir --out out/ [--height 48] [--colors 24]
  python tools/pixelart/pixelart.py scene --src sheet.jpeg --box x0,y0,x1,y1 --out out/scene.png

Nothing here touches src/ or public/: outputs go wherever --out points.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass

import numpy as np
from PIL import Image

# --------------------------------------------------------------------------------------
# colour: sRGB <-> OKLab (vectorised)
# --------------------------------------------------------------------------------------

def _srgb_to_lin(c: np.ndarray) -> np.ndarray:
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _lin_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055) * 255.0


def rgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    lin = _srgb_to_lin(rgb.astype(np.float64))
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    l = np.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = np.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = np.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return np.stack(
        [
            0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
        ],
        axis=-1,
    )


def oklab_to_rgb(lab: np.ndarray) -> np.ndarray:
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    lin = np.stack(
        [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
        ],
        axis=-1,
    )
    return np.clip(np.rint(_lin_to_srgb(lin)), 0, 255).astype(np.uint8)


# --------------------------------------------------------------------------------------
# small morphology helpers (no scipy)
# --------------------------------------------------------------------------------------

def _shift(mask: np.ndarray, dy: int, dx: int) -> np.ndarray:
    out = np.zeros_like(mask)
    h, w = mask.shape
    ys, yd = (slice(0, h - dy), slice(dy, h)) if dy >= 0 else (slice(-dy, h), slice(0, h + dy))
    xs, xd = (slice(0, w - dx), slice(dx, w)) if dx >= 0 else (slice(-dx, w), slice(0, w + dx))
    out[yd, xd] = mask[ys, xs]
    return out


def dilate(mask: np.ndarray, r: int = 1) -> np.ndarray:
    out = mask.copy()
    for _ in range(r):
        n = out.copy()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n |= _shift(out, dy, dx)
        out = n
    return out


def erode(mask: np.ndarray, r: int = 1) -> np.ndarray:
    return ~dilate(~mask, r)


def close(mask: np.ndarray, r: int = 2) -> np.ndarray:
    return erode(dilate(mask, r), r)


def open_(mask: np.ndarray, r: int = 1) -> np.ndarray:
    return dilate(erode(mask, r), r)


def fill_holes(mask: np.ndarray, max_area: int = 2200) -> np.ndarray:
    """Fill background pockets enclosed by the mask, but only *wide, small* ones.

    White sneakers and light hoodies leave small wide pockets inside their outlines (fill them);
    the gap between the legs is a tall thin pocket (keep it transparent, otherwise it turns into a
    solid white stripe in the sprite).
    """
    from collections import deque

    h, w = mask.shape
    outside = np.zeros_like(mask)
    outside[0, :] = ~mask[0, :]
    outside[-1, :] = ~mask[-1, :]
    outside[:, 0] = ~mask[:, 0]
    outside[:, -1] = ~mask[:, -1]
    free = ~mask
    for _ in range(h + w):
        grown = dilate(outside, 1) & free
        if np.array_equal(grown, outside):
            break
        outside = grown
    pockets = free & ~outside
    out = mask.copy()
    seen = np.zeros_like(mask)
    for y, x in zip(*np.where(pockets)):
        if seen[y, x]:
            continue
        comp = []
        q = deque([(y, x)])
        seen[y, x] = True
        while q:
            cy, cx = q.popleft()
            comp.append((cy, cx))
            for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                if 0 <= ny < h and 0 <= nx < w and pockets[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        ys = [c[0] for c in comp]
        xs = [c[1] for c in comp]
        bh, bw = max(ys) - min(ys) + 1, max(xs) - min(xs) + 1
        if len(comp) <= max_area and bh < 2.2 * bw:
            for cy, cx in comp:
                out[cy, cx] = True
    return out


# --------------------------------------------------------------------------------------
# 1. recognise
# --------------------------------------------------------------------------------------

@dataclass
class Figure:
    rgba: np.ndarray  # H x W x 4, uint8, tight bbox
    x0: int           # position inside the source crop (for debugging)


def paper_colour(rgb: np.ndarray) -> np.ndarray:
    """The sheet paper: median of the brightest quarter of pixels."""
    flat = rgb.reshape(-1, 3).astype(np.float64)
    lum = flat @ np.array([0.299, 0.587, 0.114])
    sel = flat[lum >= np.quantile(lum, 0.75)]
    return np.median(sel, axis=0)


def foreground_mask(rgb: np.ndarray, threshold: float = 46.0) -> np.ndarray:
    paper = paper_colour(rgb)
    diff = np.abs(rgb.astype(np.float64) - paper).max(axis=-1)
    m = diff > threshold
    m = close(m, 1)
    m = fill_holes(m)
    return open_(m, 1)


def split_merged(counts: np.ndarray, segs: list, min_width: int) -> list:
    """Two touching views (e.g. 3/4-back + back) come out as one over-wide segment: split it at its thinnest column."""
    widths = sorted(b - a + 1 for a, b in segs)
    typical = widths[len(widths) // 2] if len(widths) > 2 else widths[0]
    out = []
    for a, b in segs:
        w = b - a + 1
        if w > 1.6 * typical and w >= 2 * min_width:
            lo, hi = a + int(0.3 * w), a + int(0.7 * w)
            cut = lo + int(np.argmin(counts[lo : hi + 1]))
            out += [[a, cut - 1], [cut + 1, b]]
        else:
            out.append([a, b])
    return out


def split_figures(mask: np.ndarray, min_gap: int = 3, min_width: int = 35) -> list[tuple[int, int]]:
    counts = mask.sum(axis=0)
    # relative threshold: thin bridges (bag straps, touching elbows) count as valleys
    cols = counts > max(3, 0.06 * counts.max())
    segs: list[list[int]] = []
    start = None
    last_on = -999
    for x, on in enumerate(cols):
        if on:
            if start is None:
                start = x
            elif x - last_on > min_gap:
                segs.append([start, last_on])
                start = x
            last_on = x
    if start is not None:
        segs.append([start, last_on])
    segs = [s for s in segs if s[1] - s[0] + 1 >= min_width]
    if not segs:
        return []
    segs = split_merged(counts, segs, min_width)
    # drop partial neighbours: keep figures at least 55% as tall as the tallest
    heights = [int(mask[:, a : b + 1].any(axis=1).sum()) for a, b in segs]
    tall = max(heights)
    return [(a, b) for (a, b), h in zip(segs, heights) if h >= 0.55 * tall]


def keep_main_components(mask: np.ndarray, min_frac: float = 0.03) -> np.ndarray:
    """Drop detached specks (ground shadows, dust) smaller than ``min_frac`` of the biggest blob."""
    from collections import deque

    h, w = mask.shape
    seen = np.zeros_like(mask)
    comps: list[list[tuple[int, int]]] = []
    for y, x in zip(*np.where(mask)):
        if seen[y, x]:
            continue
        comp = []
        q = deque([(y, x)])
        seen[y, x] = True
        while q:
            cy, cx = q.popleft()
            comp.append((cy, cx))
            for ny in (cy - 1, cy, cy + 1):
                for nx in (cx - 1, cx, cx + 1):
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
        comps.append(comp)
    if not comps:
        return mask
    biggest = max(len(c) for c in comps)
    out = np.zeros_like(mask)
    for c in comps:
        if len(c) >= min_frac * biggest:
            for cy, cx in c:
                out[cy, cx] = True
    return out


def looks_like_figure(seg_mask: np.ndarray, box_h: int) -> bool:
    """A character is a standing, compact silhouette; a photo strip is a thin full-height slab."""
    rows = np.where(seg_mask.any(axis=1))[0]
    cols = np.where(seg_mask.any(axis=0))[0]
    h, w = rows[-1] - rows[0] + 1, cols[-1] - cols[0] + 1
    fill = seg_mask.sum() / float(h * w)
    if w < 0.12 * h:                     # too thin even for a person seen from the side
        return False
    if fill > 0.85:                      # silhouettes are sparse (<=0.81); a photo strip is a solid rectangle (>=0.88)
        return False
    return True


def recognise(sheet: Image.Image, box: tuple[int, int, int, int], threshold: float = 46.0,
              cuts: list[int] | None = None) -> list[Figure]:
    """Find the standing figures of a turnaround panel.

    ``cuts`` (absolute x on the sheet) forces the split points when figures overlap (wheelchairs).
    """
    crop = sheet.convert("RGB").crop(box)
    rgb = np.asarray(crop)
    mask = foreground_mask(rgb, threshold)
    if cuts:
        edges = [0] + [c - box[0] for c in cuts] + [mask.shape[1]]
        segs = [(a, b - 1) for a, b in zip(edges[:-1], edges[1:])]
    else:
        segs = split_figures(mask)
    figs: list[Figure] = []
    for a, b in segs:
        sub = keep_main_components(mask[:, a : b + 1])
        if not sub.any() or (not cuts and not looks_like_figure(sub, mask.shape[0])):
            continue
        rows = np.where(sub.any(axis=1))[0]
        cols = np.where(sub.any(axis=0))[0]
        y0, y1, x0, x1 = int(rows[0]), int(rows[-1]), int(cols[0]), int(cols[-1])
        alpha = (sub[y0 : y1 + 1, x0 : x1 + 1] * 255).astype(np.uint8)
        rgba = np.dstack([rgb[y0 : y1 + 1, a + x0 : a + x1 + 1], alpha])
        figs.append(Figure(rgba=rgba, x0=a + x0))
    return figs


# --------------------------------------------------------------------------------------
# 2. pixelise
# --------------------------------------------------------------------------------------

def downscale(rgba: np.ndarray, target_h: int) -> np.ndarray:
    """Premultiplied area downscale so cut-out edges do not pick up paper-coloured halos."""
    h, w = rgba.shape[:2]
    target_w = max(1, round(w * target_h / h))
    a = rgba[..., 3:4].astype(np.float64) / 255.0
    pm = np.dstack([rgba[..., :3].astype(np.float64) * a, a * 255.0]).astype(np.float32)
    chans = []
    for c in range(4):
        im = Image.fromarray(pm[..., c], mode="F").resize((target_w, target_h), Image.BOX)
        chans.append(np.asarray(im))
    out = np.stack(chans, axis=-1)
    alpha = out[..., 3:4] / 255.0
    rgb = np.where(alpha > 1e-4, out[..., :3] / np.maximum(alpha, 1e-4), 0)
    keep = (alpha[..., 0] >= 0.5)
    res = np.zeros((target_h, target_w, 4), np.uint8)
    res[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    res[..., 3] = np.where(keep, 255, 0)
    return res


def punch(rgba: np.ndarray, sat: float = 1.22, contrast: float = 1.12) -> np.ndarray:
    """Pixel art reads better with a punchier mid-range than the soft watercolour source."""
    out = rgba.copy()
    op = rgba[..., 3] > 0
    lab = rgb_to_oklab(rgba[op][:, :3])
    lab[:, 1:] *= sat
    lab[:, 0] = np.clip((lab[:, 0] - 0.55) * contrast + 0.55, 0, 1)
    out[op, :3] = oklab_to_rgb(lab)
    return out


def kmeans_palette(pixels_rgb: np.ndarray, k: int, seed: int = 7, iters: int = 14) -> np.ndarray:
    """Chroma-weighted k-means in OKLab -> k sRGB colours. Deterministic (seeded, k-means++ init).

    Plain k-means spends its centres on big flat areas (trousers, jacket). Weighting by chroma keeps
    small, saturated regions (skin, bag, accents) alive in the palette.
    """
    rng = np.random.default_rng(seed)
    lab = rgb_to_oklab(pixels_rgb)
    if len(lab) > 60000:
        lab = lab[rng.choice(len(lab), 60000, replace=False)]
    wgt = 1.0 + 8.0 * np.hypot(lab[:, 1], lab[:, 2])
    centres = [lab[rng.choice(len(lab), p=wgt / wgt.sum())]]
    for _ in range(1, k):
        d2 = np.min(((lab[:, None, :] - np.array(centres)[None]) ** 2).sum(-1), axis=1) * wgt
        centres.append(lab[rng.choice(len(lab), p=d2 / d2.sum())] if d2.sum() > 0 else lab[0])
    c = np.array(centres)
    for _ in range(iters):
        idx = np.argmin(((lab[:, None, :] - c[None]) ** 2).sum(-1), axis=1)
        for j in range(k):
            sel = idx == j
            if sel.any():
                c[j] = np.average(lab[sel], axis=0, weights=wgt[sel])
    return oklab_to_rgb(c)


def apply_palette(rgba: np.ndarray, palette: np.ndarray) -> np.ndarray:
    out = rgba.copy()
    opaque = rgba[..., 3] > 0
    lab = rgb_to_oklab(rgba[opaque][:, :3])
    plab = rgb_to_oklab(palette)
    idx = np.argmin(((lab[:, None, :] - plab[None]) ** 2).sum(-1), axis=1)
    out[opaque, :3] = palette[idx]
    return out


def remove_speckles(rgba: np.ndarray) -> np.ndarray:
    """Drop opaque pixels with no opaque 4-neighbour (stray single pixels)."""
    a = rgba[..., 3] > 0
    n = np.zeros(a.shape, np.int8)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        n += _shift(a, dy, dx).astype(np.int8)
    out = rgba.copy()
    out[a & (n == 0), 3] = 0
    return out


INK = np.array([29, 26, 34], np.uint8)


def add_outline(rgba: np.ndarray, ink: np.ndarray = INK) -> np.ndarray:
    """1px outside outline (4-connected) so sprites read on busy, vivid ground."""
    h, w = rgba.shape[:2]
    pad = np.zeros((h + 2, w + 2, 4), np.uint8)
    pad[1:-1, 1:-1] = rgba
    a = pad[..., 3] > 0
    edge = dilate(a, 1) & ~a
    pad[edge, :3] = ink
    pad[edge, 3] = 255
    return pad


def place(rgba: np.ndarray, size: int = 64) -> np.ndarray:
    """Bottom-centre anchor on a fixed square canvas (stable pivot across frames)."""
    h, w = rgba.shape[:2]
    canvas = np.zeros((size, size, 4), np.uint8)
    if h > size - 1 or w > size:  # never crash on an over-sized figure: crop around the centre
        top = max(0, h - (size - 1))
        left = max(0, (w - size) // 2)
        rgba = rgba[top : top + size - 1, left : left + size]
        h, w = rgba.shape[:2]
    x = (size - w) // 2
    y = size - h - 1
    canvas[y : y + h, x : x + w] = rgba
    return canvas


def pixelise_set(figs: list[Figure], height: int = 48, colors: int = 24, size: int = 64):
    small = [punch(downscale(f.rgba, height)) for f in figs]
    opaque_px = np.concatenate([s[s[..., 3] > 0][:, :3] for s in small])
    palette = kmeans_palette(opaque_px, colors)
    out = []
    for s in small:
        s = apply_palette(s, palette)
        s = remove_speckles(s)
        s = add_outline(s)
        out.append(place(s, size))
    return out, palette


# --------------------------------------------------------------------------------------
# 3. animate (derived from directional stills; see docs/PIXEL_ART_3D_FEASIBILITY.md for limits)
# --------------------------------------------------------------------------------------

def _bbox(rgba: np.ndarray):
    ys, xs = np.where(rgba[..., 3] > 0)
    return ys.min(), ys.max(), xs.min(), xs.max()


def _move(rgba: np.ndarray, rows: slice, cols: slice, dy: int, dx: int) -> np.ndarray:
    out = rgba.copy()
    region = rgba[rows, cols].copy()
    out[rows, cols] = 0
    h, w = out.shape[:2]
    r0, r1 = rows.start + dy, rows.stop + dy
    c0, c1 = cols.start + dx, cols.stop + dx
    rs0, cs0 = max(r0, 0), max(c0, 0)
    rs1, cs1 = min(r1, h), min(c1, w)
    src = region[rs0 - r0 : region.shape[0] - (r1 - rs1), cs0 - c0 : region.shape[1] - (c1 - cs1)]
    dst = out[rs0:rs1, cs0:cs1]
    mask = src[..., 3] > 0
    dst[mask] = src[mask]
    out[rs0:rs1, cs0:cs1] = dst
    return out


def walk_cycle(still: np.ndarray, view: str) -> list[np.ndarray]:
    """4 frames: contact, passing(up), contact, passing(up). view: 'front'|'back'|'side'."""
    y0, y1, x0, x1 = _bbox(still)
    hip = y0 + int(0.56 * (y1 - y0 + 1))
    cx = (x0 + x1) // 2
    h, w = still.shape[:2]
    frames = [still.copy()]
    for k in (1, 2, 3):
        f = still
        if view in ("front", "back"):
            if k in (1, 3):
                # lift one foot 2px, bob the whole body 1px
                cols = slice(x0, cx + 1) if k == 1 else slice(cx + 1, x1 + 1)
                f = _move(f, slice(y0 + int(0.82 * (y1 - y0)), y1 + 1), cols, -2, 0)
                f = _move(f, slice(0, h), slice(0, w), -1, 0)
        else:
            stride = {1: 2, 2: 0, 3: -2}[k]
            if k == 2:
                f = still
            else:
                f = still.copy()
                # shear the lower body: legs scissor around the hip
                lower = still[hip : y1 + 1]
                rows = lower.shape[0]
                f[hip : y1 + 1] = 0
                for r in range(rows):
                    dx = int(round(stride * (r + 1) / rows))
                    row = lower[r]
                    xs = np.where(row[:, 3] > 0)[0]
                    if len(xs) == 0:
                        continue
                    nx = np.clip(xs + dx, 0, w - 1)
                    f[hip + r, nx] = row[xs]
                f = _move(f, slice(0, h), slice(0, w), -1, 0)
        frames.append(f)
    return frames


def idle_breath(still: np.ndarray) -> list[np.ndarray]:
    y0, y1, x0, x1 = _bbox(still)
    h, w = still.shape[:2]
    chest = y0 + int(0.5 * (y1 - y0))
    b = _move(still, slice(0, chest), slice(0, w), 1, 0)
    # fill the 1px seam the move creates at the chest line
    seam = still[chest].copy()
    b[chest][seam[:, 3] > 0] = seam[seam[:, 3] > 0]
    return [still.copy(), b]


def mirror(rgba: np.ndarray) -> np.ndarray:
    return rgba[:, ::-1].copy()


# --------------------------------------------------------------------------------------
# 4. export
# --------------------------------------------------------------------------------------

DEFAULT_BOXES = {
    # (x0, y0, x1, y1) of the TURNAROUND panel figures on the 1535x1024 sheets
    "default": (445, 52, 1040, 408),
    "anna": (525, 52, 1045, 408),
    "ben": (490, 40, 1085, 345),  # wheelchair user, 4 views (front, 3/4, side, back)
    "gwen": (445, 52, 1075, 408),   # wider panel; the two back views touch -> see CUTS
    "ruben": (445, 52, 1085, 408),  # the back view extends past the default right edge
}

# overlapping figures (wheelchairs, wide props) need manual split columns (absolute x on the sheet)
CUTS = {
    "ben": [645, 785, 920],
}



def load_boxes(path: str | None) -> dict:
    if path and os.path.exists(path):
        return {**DEFAULT_BOXES, **json.load(open(path))}
    return dict(DEFAULT_BOXES)


def shift(img: np.ndarray, dy: int = 0, dx: int = 0) -> np.ndarray:
    """Move a sprite by whole pixels inside its canvas (transparent fill)."""
    out = np.zeros_like(img)
    h, w = img.shape[:2]
    ys, xs = slice(max(0, dy), h + min(0, dy)), slice(max(0, dx), w + min(0, dx))
    yd, xd = slice(max(0, -dy), h + min(0, -dy)), slice(max(0, -dx), w + min(0, -dx))
    out[ys, xs] = img[yd, xd]
    return out


def head_bob(img: np.ndarray, dy: int, split: float = 0.38) -> np.ndarray:
    """Move only the upper body (head/shoulders) by dy px: a 1 px nod reads as speaking/working at 3x."""
    rows = np.where(img[..., 3].any(axis=1))[0]
    top, bottom = int(rows[0]), int(rows[-1])
    cut = top + int((bottom - top) * split)
    out = img.copy()
    out[:cut] = 0
    out[:cut] = shift(img, dy)[:cut]
    out[cut:] = np.where(out[cut:, :, 3:4] > 0, out[cut:], img[cut:])
    return out


def expression_frames(front: np.ndarray) -> dict[str, np.ndarray]:
    """Frames animations.json also references (talk/interact/tool/stressed). Derived from the front idle:
    a 1 px nod for talk/interact (2 frames), still for tool, a 1 px slump for stressed."""
    nod = head_bob(front, 1)
    return {
        # NPC naming (animations.json: idle_front / talk_front / interaction)
        "idle_front_01": front,
        "interaction_front_01": front,
        # playable naming
        "talk_front_01": front, "talk_front_02": nod,
        "interact_front_01": front, "interact_front_02": nod,
        "tool_front_01": front,
        "stressed_front_01": head_bob(front, 1, 0.5),
    }


def build_character(char_id: str, sheet_path: str, box, height: int, colors: int, size: int = 64):
    sheet = Image.open(sheet_path)
    figs = recognise(sheet, tuple(box), cuts=CUTS.get(char_id))
    if len(figs) < 3:
        raise RuntimeError(f"{char_id}: recognised {len(figs)} figures in {box}; adjust the box")
    stills, palette = pixelise_set(figs, height, colors, size)
    # 5 views: front, 3/4 front, side(left), 3/4 back, back  ->  use front/side/back
    front, side, back = stills[0], stills[2 if len(stills) > 2 else 1], stills[-1]
    dirs = {"down": front, "left": side, "right": mirror(side), "up": back}
    views = {"down": "front", "left": "side", "right": "side", "up": "back"}
    frames: dict[str, np.ndarray] = {}
    for d, still in dirs.items():
        frames[f"idle_{d}_01"] = still
        for i, f in enumerate(walk_cycle(still, views[d]), 1):
            frames[f"walk_{d}_{i:02d}"] = f
    frames.update(expression_frames(front))
    return frames, palette, stills


def save_frames(char_id: str, frames: dict[str, np.ndarray], out_dir: str) -> int:
    os.makedirs(out_dir, exist_ok=True)
    total = 0
    for name, arr in frames.items():
        p = os.path.join(out_dir, f"char_{char_id}_{name}.png")
        Image.fromarray(arr, "RGBA").save(p, optimize=True)
        total += os.path.getsize(p)
    return total


def contact_sheet(frames: dict[str, np.ndarray], scale: int = 4, bg=(214, 190, 150)) -> Image.Image:
    order = [f"walk_{d}_{i:02d}" for d in ("down", "left", "right", "up") for i in range(1, 5)]
    n = 4
    size = next(iter(frames.values())).shape[0]
    cell = size * scale
    sheet = Image.new("RGBA", (cell * n, cell * 4), bg + (255,))
    for i, name in enumerate(order):
        im = Image.fromarray(frames[name], "RGBA").resize((cell, cell), Image.NEAREST)
        sheet.alpha_composite(im, ((i % n) * cell, (i // n) * cell))
    return sheet


# --------------------------------------------------------------------------------------
# scene / environment pixelisation
# --------------------------------------------------------------------------------------

def pixelise_scene(src: Image.Image, box, width: int = 160, colors: int = 28, dither: bool = True) -> Image.Image:
    crop = src.convert("RGB").crop(tuple(box))
    h = max(1, round(crop.height * width / crop.width))
    small = np.asarray(crop.resize((width, h), Image.BOX)).astype(np.float64)
    # mild contrast/saturation lift: pixel art reads better with a punchier mid-range
    lab = rgb_to_oklab(small)
    lab[..., 1:] *= 1.18
    lab[..., 0] = np.clip((lab[..., 0] - 0.5) * 1.08 + 0.5, 0, 1)
    rgb = oklab_to_rgb(lab)
    palette = kmeans_palette(rgb.reshape(-1, 3), colors, seed=11)
    plab = rgb_to_oklab(palette)
    flat = rgb_to_oklab(rgb.reshape(-1, 3))
    d = ((flat[:, None, :] - plab[None]) ** 2).sum(-1)
    order = np.argsort(d, axis=1)
    i1, i2 = order[:, 0], order[:, 1]
    if dither:
        bayer = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) / 16.0
        thr = np.tile(bayer, (h // 4 + 1, width // 4 + 1))[:h, :width].reshape(-1)
        d1 = np.sqrt(d[np.arange(len(d)), i1])
        d2 = np.sqrt(d[np.arange(len(d)), i2])
        frac = d1 / np.maximum(d1 + d2, 1e-9)  # 0 = exactly colour1
        use2 = (frac > 0.30) & (thr < (frac - 0.30) / 0.4)
        idx = np.where(use2, i2, i1)
    else:
        idx = i1
    return Image.fromarray(palette[idx].reshape(h, width, 3), "RGB")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("characters", help="reference sheet -> pixel-art frames for one character")
    c.add_argument("--id", required=True)
    c.add_argument("--assets", default="public/assets/characters")
    c.add_argument("--out", required=True)
    c.add_argument("--height", type=int, default=48)
    c.add_argument("--colors", type=int, default=24)
    c.add_argument("--boxes", help="JSON {id:[x0,y0,x1,y1]} overrides")
    c.add_argument("--box", help="x0,y0,x1,y1 override for this character")

    s = sub.add_parser("scene", help="pixelise an environment crop")
    s.add_argument("--src", required=True)
    s.add_argument("--box", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--width", type=int, default=160)
    s.add_argument("--colors", type=int, default=28)

    a = ap.parse_args(argv)
    if a.cmd == "characters":
        boxes = load_boxes(a.boxes)
        box = [int(v) for v in a.box.split(",")] if a.box else boxes.get(a.id, boxes["default"])
        sheet = os.path.join(a.assets, a.id, "references", f"{a.id}_reference_sheet.jpeg")
        frames, palette, stills = build_character(a.id, sheet, box, a.height, a.colors)
        total = save_frames(a.id, frames, os.path.join(a.out, a.id))
        contact_sheet(frames).save(os.path.join(a.out, f"{a.id}_walk_sheet.png"))
        print(json.dumps({"id": a.id, "frames": len(frames), "bytes": total, "palette": len(palette)}))
    else:
        im = pixelise_scene(Image.open(a.src), [int(v) for v in a.box.split(",")], a.width, a.colors)
        os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
        im.save(a.out, optimize=True)
        print(json.dumps({"out": a.out, "size": im.size, "bytes": os.path.getsize(a.out)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
