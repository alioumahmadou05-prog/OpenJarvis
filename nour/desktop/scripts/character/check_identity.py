"""Character identity guard: fails if Nour stops looking like the user's original monkey.

Checks
  1. the shirt text in the character source is exactly "NxxR" (and appears once)
  2. the shipped neutral sprite frame still matches the approved baseline (shape, colours, NxxR area)
  3. the original palette is present: brown fur, skin, black glasses/shirt, white outline and letters
Usage: python3 scripts/character/check_identity.py [--update-baseline]   (exit code 1 on failure)
"""
import json, os, re, sys
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC_TS = os.path.join(ROOT, "src/renderer/character/nour-nx.ts")
ATLAS = os.path.join(ROOT, "assets/sprites/nx")
BASE = os.path.join(ROOT, "assets/character/identity-baseline.png")
PALETTE = {"brown fur": (139, 64, 19), "skin": (247, 182, 130), "black": (12, 10, 8), "white": (251, 251, 251)}
fails = []

# 1. shirt text
ts = open(SRC_TS).read()
texts = re.findall(r'<text class="shirt"[^>]*>([^<]*)</text>', ts)
if texts != ["NxxR"]: fails.append(f"shirt text must be exactly ['NxxR'], found {texts}")

# 2. neutral frame from the shipped sprite sheets
A = json.load(open(os.path.join(ATLAS, "atlas.json")))
c = A["clips"]["idle.loop"]; sheet, n = c["cells"][0]; w, h = A["frame"]["w"], A["frame"]["h"]
im = Image.open(os.path.join(ATLAS, sheet)).convert("RGBA")
x, y = (n % c["cols"]) * w, (n // c["cols"]) * h
frame = im.crop((x, y, x + w, y + h))
if "--update-baseline" in sys.argv:
    frame.save(BASE); print("baseline updated:", BASE); sys.exit(0)
f = np.asarray(frame).astype(float); b = np.asarray(Image.open(BASE).convert("RGBA")).astype(float)
if f.shape != b.shape: fails.append(f"frame size changed {f.shape[:2]} vs baseline {b.shape[:2]}")
else:
    pm = lambda a: a[..., :3] * a[..., 3:] / 255
    diff = float(np.abs(pm(f) - pm(b)).mean())
    sil = float((np.abs((f[..., 3] > 128).astype(int) - (b[..., 3] > 128).astype(int))).mean())
    print(f"neutral frame vs baseline: colour diff {diff:.2f}/255, silhouette change {sil * 100:.2f}%")
    if diff > 3.0: fails.append(f"neutral frame colours drifted from the approved look (diff {diff:.2f} > 3.0)")
    if sil > 0.01: fails.append(f"silhouette changed by {sil * 100:.2f}% (> 1%)")

# 3. palette
op = f[f[..., 3] > 200][:, :3]
for name, col in PALETTE.items():
    share = float((np.linalg.norm(op - np.array(col), axis=1) < 40).mean())
    print(f"  {name:9s} {share * 100:5.1f}% of the body")
    if share < 0.02: fails.append(f"palette colour missing: {name} {col}")

if fails:
    print("IDENTITY CHECK FAILED:\n  - " + "\n  - ".join(fails)); sys.exit(1)
print("identity check passed: original monkey, shirt says exactly NxxR")
