"""Composite the Blender body frames with the browser effects layer → build/frames/<clip>/<frame>.png"""
import os, sys, json
from PIL import Image
body, fx, out = sys.argv[1:4]
meta = json.load(open(os.path.join(out, "meta.json")))
n = 0
for c in meta["clips"]:
    d = os.path.join(out, c["id"]); os.makedirs(d, exist_ok=True)
    for i in range(c["frames"]):
        f = f"{i:03d}.png"; bp = os.path.join(body, c["id"], f)
        if not os.path.exists(bp): sys.exit(f"missing Blender frame {bp} — run scripts/blender/rig_render.py first")
        im = Image.open(bp).convert("RGBA"); fp = os.path.join(fx, c["id"], f)
        if os.path.exists(fp): im.alpha_composite(Image.open(fp).convert("RGBA"))
        im.save(os.path.join(d, f)); n += 1
print(f"composited {n} frames (Blender body + effects)")
