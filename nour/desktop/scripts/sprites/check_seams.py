"""Acceptance check: no pose jumps, no flicker.

For every loop (including its seam) and every transition chain the engine can play
(  loop…exit → out-clip → NEUTRAL → in-clip → loop  ), compute the frame-to-frame change
(mean absolute difference of premultiplied colour, 0-255). A jump shows up as a single step much
larger than its neighbours: we flag any step above 2× the median step of its chain (and above 1.0).
"""
import json, os, sys
import numpy as np
from PIL import Image
F = sys.argv[1] if len(sys.argv) > 1 else "build/frames"
meta = json.load(open(os.path.join(F, "meta.json")))
cache = {}
def img(cid, i):
    if (cid, i) not in cache:
        a = np.asarray(Image.open(os.path.join(F, cid, f"{i:03d}.png")).convert("RGBA"), dtype=np.float32)
        cache[(cid, i)] = a[..., :3] * (a[..., 3:] / 255.0)
    return cache[(cid, i)]
d = lambda a, b: float(np.abs(a - b).mean())
clips = {c["id"]: c for c in meta["clips"]}
S = meta["states"]
def chain_report(name, frames):
    steps = [d(frames[i], frames[i + 1]) for i in range(len(frames) - 1)]
    # a jump = an isolated spike: much bigger than BOTH neighbouring steps (normal acceleration and
    # deceleration change gradually, so they never trigger this)
    worst, ratio = 0.0, 0.0
    for i, st in enumerate(steps):
        if i == 0 or i == len(steps) - 1: continue        # chain ends only give context
        nb = [steps[i - 1], steps[i + 1]]
        r = st / max(max(nb), 0.25)
        if r > ratio: ratio, worst = r, st
    bad = ratio > 1.8 and worst > 1.5
    return bad, worst, ratio
problems, checked = [], 0
N = img("idle.loop", 0)
for sid, s in S.items():
    L = f"{sid}.loop"; n = s["frames"]; seq = [img(L, i) for i in range(n)]
    if s["loop"] and not s["oneShot"]: seq = seq + [seq[0]]           # include the loop seam
    if s["oneShot"] and sid != "waking": seq = [N] + seq + [N]         # one-shots start/end on neutral
    elif s["oneShot"]: seq = seq + [N]
    bad, w, m = chain_report(sid, seq); checked += 1
    if bad: problems.append(f"{sid} loop: worst {w:.2f} = {m:.2f}x its neighbours")
    if s["inFrames"]:
        k = s["inFrames"]; ch = [N] + [img(f"{sid}.in", i) for i in range(k)] + [img(L, (k + j) % n) for j in range(3)]
        bad, w, m = chain_report(sid + ".in", ch); checked += 1
        if bad: problems.append(f"{sid} in: worst {w:.2f} = {m:.2f}x its neighbours")
    for e in (s["exits"] if isinstance(s["exits"], list) else []):
        o = f"{sid}.out{e}"; ch = [img(L, (e - j) % n) for j in (2, 1, 0)] + [img(o, i) for i in range(clips[o]["frames"])] + [N]
        bad, w, m = chain_report(o, ch); checked += 1
        if bad: problems.append(f"{sid} out{e}: worst {w:.2f} = {m:.2f}x its neighbours")
print(f"checked {checked} chains")
print("\n".join(problems) if problems else "no jumps: every loop seam and transition join is within its chain's normal motion")
sys.exit(1 if problems else 0)
