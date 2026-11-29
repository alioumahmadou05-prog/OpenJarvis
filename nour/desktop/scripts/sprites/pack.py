"""Pack rendered clips into WebP sprite sheets + atlas.json (v2).

Per state: <state>.webp (its loop) and <state>-tx.webp (its in-clip and out-clips stacked).
All frames are cropped to one shared box so every frame keeps the same size and position.
"""
import json, os, sys, math, shutil
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
meta = json.load(open(os.path.join(src, "meta.json")))
FW, FH = meta["frame"]["w"], meta["frame"]["h"]
x0, y0, x1, y1 = FW, FH, 0, 0
for c in meta["clips"]:
    for i in range(c["frames"]):
        bb = Image.open(os.path.join(src, c["id"], f"{i:03d}.png")).getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
        if bb: x0, y0, x1, y1 = min(x0, bb[0]), min(y0, bb[1]), max(x1, bb[2]), max(y1, bb[3])
x0, y0 = max(0, x0 - 2), max(0, y0 - 2); x1, y1 = min(FW, x1 + 2), min(FH, y1 + 2)
fw, fh = x1 - x0, y1 - y0
shutil.rmtree(dst, ignore_errors=True); os.makedirs(dst)
atlas = {"version": 2, "frame": {"w": fw, "h": fh}, "states": meta["states"], "clips": {}, "mouth": None}
# chunked sheets: at most CHUNK frames per image, so decoding / GPU upload of any one sheet is small
CHUNK = 16
cells_of = {}                     # clip id -> [[sheet, cell], ...]
sheets = []                       # (name, [(clip id, frame)])
groups = {}
for c in meta["clips"]:
    groups.setdefault(c["state"] + ("" if c["kind"] == "loop" else "-tx"), []).append(c)
# frames that ARE the neutral pose (end of every out-clip, start/end of one-shots) share idle's first
# frame, so hand-overs are pixel-identical even with lossy compression
import numpy as np
def raw(cid, i): return np.asarray(Image.open(os.path.join(src, cid, f"{i:03d}.png")).convert("RGBA"), dtype=np.int16)
NEUTRAL = raw("idle.loop", 0); alias = {}
for c in meta["clips"]:
    if c["id"] == "idle.loop": continue
    for i in ([0, c["frames"] - 1] if c["kind"] != "in" else []):
        if float(np.abs(raw(c["id"], i) - NEUTRAL).mean()) < 0.15: alias[(c["id"], i)] = True
for base, clips in groups.items():
    flat = [(c["id"], i) for c in clips for i in range(c["frames"]) if (c["id"], i) not in alias]
    for k in range(0, len(flat), CHUNK):
        name = f"{base}-{k // CHUNK}.webp"; part = flat[k:k + CHUNK]; sheets.append((name, part))
        for cell, (cid, i) in enumerate(part): cells_of.setdefault(cid, []).append([name, cell])
total = 0
COLS = 4
for name, part in sheets:
    rows = math.ceil(len(part) / COLS)
    img = Image.new("RGBA", (COLS * fw, rows * fh), (0, 0, 0, 0))
    for cell, (cid, i) in enumerate(part):
        im = Image.open(os.path.join(src, cid, f"{i:03d}.png")).convert("RGBA").crop((x0, y0, x1, y1))
        img.paste(im, ((cell % COLS) * fw, (cell // COLS) * fh))
    out = os.path.join(dst, name); img.save(out, "WEBP", quality=84, method=6, alpha_quality=100); total += os.path.getsize(out)
for (cid, i) in sorted(alias, key=lambda k: (k[0], k[1])):
    cells_of.setdefault(cid, [])
for c in meta["clips"]:
    own = iter(cells_of.get(c["id"], []))
    cells = [cells_of["idle.loop"][0] if (c["id"], i) in alias else next(own) for i in range(c["frames"])]
    e = {"state": c["state"], "kind": c["kind"], "frames": c["frames"], "fps": c["fps"], "cols": COLS, "cells": cells}
    if c["kind"] == "out": e["exit"] = c["exit"]
    if c.get("mouthAnchors"): e["mouthAnchors"] = [[round(a[0] - x0, 1), round(a[1] - y0, 1), a[2]] for a in c["mouthAnchors"]]
    atlas["clips"][c["id"]] = e
m = meta["mouth"]; mw, mh = m["w"], m["h"]
ms = Image.new("RGBA", (mw * len(m["order"]), mh), (0, 0, 0, 0))
for i, k in enumerate(m["order"]):
    ms.paste(Image.open(os.path.join(src, "_mouth", f"{k}.png")).convert("RGBA").resize((mw, mh), Image.LANCZOS), (i * mw, 0))
ms.save(os.path.join(dst, "mouth.webp"), "WEBP", quality=95, method=6, alpha_quality=100)
atlas["mouth"] = {"sheet": "mouth.webp", "w": mw, "h": mh, "scale": m["scale"], "cx": m["cx"], "cy": m["cy"], "visemes": m["order"]}
json.dump(atlas, open(os.path.join(dst, "atlas.json"), "w"))
print(f"{len(alias)} neutral frames shared · packed {len(sheets)} sheets (≤{CHUNK} frames each), {total / 1048576:.1f} MB, frame {fw}x{fh}")
