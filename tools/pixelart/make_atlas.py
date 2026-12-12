#!/usr/bin/env python3
"""Pack pixelised character frames into one atlas (one row per character) + JSON index.

Usage: make_atlas.py --frames DIR --out DIR id1 id2 ...
  DIR/<id>/char_<id>_<anim>_<dir>_<nn>.png  ->  out/atlas.png, out/atlas.json
Column order is fixed so the runtime never needs per-frame names:
  0-3  idle down,left,right,up      4-7 walk down 1-4   8-11 walk left 1-4
  12-15 walk right 1-4              16-19 walk up 1-4
"""
import argparse, json, os
from PIL import Image

ORDER = (
    [f"idle_{d}_01" for d in ("down", "left", "right", "up")]
    + [f"walk_{d}_{i:02d}" for d in ("down", "left", "right", "up") for i in range(1, 5)]
)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--cell", type=int, default=64)
    ap.add_argument("ids", nargs="+")
    a = ap.parse_args()
    cell = a.cell
    atlas = Image.new("RGBA", (cell * len(ORDER), cell * len(a.ids)), (0, 0, 0, 0))
    for r, cid in enumerate(a.ids):
        for c, name in enumerate(ORDER):
            im = Image.open(os.path.join(a.frames, cid, f"char_{cid}_{name}.png")).convert("RGBA")
            atlas.paste(im, (c * cell, r * cell))
    os.makedirs(a.out, exist_ok=True)
    atlas.save(os.path.join(a.out, "atlas.png"), optimize=True)
    json.dump({"cell": cell, "cols": len(ORDER), "rows": len(a.ids), "chars": a.ids, "order": ORDER},
              open(os.path.join(a.out, "atlas.json"), "w"), indent=1)
    print(json.dumps({"atlas": [atlas.width, atlas.height], "bytes": os.path.getsize(os.path.join(a.out, "atlas.png"))}))


if __name__ == "__main__":
    main()
