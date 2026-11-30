"""Compose the Nour intro film: Blender body frames + lip-synced mouth + background → 1920x1080 frames.

    python3 scripts/film/compose_film.py <film dir (poses.json, film.json, body/film/*.png)> <mouth dir> <out dir>

Writes <out>/bg/NNNN.png (dark navy background) and <out>/alpha/NNNN.png (transparent), then ffmpeg makes the videos.
The character moves with sub-pixel precision (affine resampling), so the walk never jitters by whole pixels.
"""
import json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

film_dir, mouth_dir, out = sys.argv[1:4]
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PIV = json.load(open(os.path.join(ROOT, "build/blender/layers/layers.json")))["pivots"]
poses = json.load(open(os.path.join(film_dir, "poses.json")))["clips"][0]["poses"]
film = json.load(open(os.path.join(film_dir, "film.json")))
FW, FH, FPS = 1920, 1080, film["fps"]
SCALE = 608 / 760                      # px per SVG unit in the Blender frames
VB = (250, 210)
OFF = 340 - film["bodyX"][int(2.2 * film["fps"])] * SCALE   # greets at x≈340 px, enters from the left edge, ends near the centre
GROUND = 968                           # film y of the floor under the feet
FOOT_Y = (1078 - VB[1]) * SCALE        # floor line inside a Blender frame
CX = (611 - VB[0]) * SCALE             # character centre inside a Blender frame

# mouth shapes (visemes) rendered for the sprites at 2x of a 360-px frame
mm = json.load(open(os.path.join(ROOT, "build/frames/meta.json")))["mouth"]
src_px_per_unit = 2 * 360 / 760
MS = SCALE / src_px_per_unit
VISEME = {k: Image.open(os.path.join(mouth_dir, k + ".png")).convert("RGBA") for k in mm["order"]}

def head_rig_point(F, p):
    hx, hy, hr = F.get("head.x", 0), F.get("head.y", 0), math.radians(F.get("head.r", 0))
    P = np.array(PIV["head"]); d = np.array(p) - P
    q = P + np.array([hx, hy]) + np.array([d[0] * math.cos(hr) - d[1] * math.sin(hr), d[0] * math.sin(hr) + d[1] * math.cos(hr)])
    O = np.array(PIV["rig"]); r = math.radians(F.get("rig.r", 0)); S = np.diag([F.get("rig.sx", 1), F.get("rig.sy", 1)])
    R = np.array([[math.cos(r), -math.sin(r)], [math.sin(r), math.cos(r)]])
    w = O + np.array([F.get("rig.x", 0), F.get("rig.y", 0)]) + R @ S @ (q - O)
    return (w - np.array(VB)) * SCALE

def viseme_at(t):
    """(shape, previous shape, blend 0..1, patch opacity)"""
    tr = film["visemes"]; a, b = film["speech"]
    if t < a - 0.08 or t > b + 0.15: return None
    cur, prev, since = "rest", "rest", 1.0
    for i, (tt, v) in enumerate(tr):
        if tt <= t: prev, cur, since = (tr[i - 1][1] if i else "rest"), v, t - tt
    k = min(1.0, since / 0.017)                            # mouth shapes switch within a frame
    op = min(1.0, (t - (a - 0.08)) / 0.03, ((b + 0.15) - t) / 0.03)
    return cur, prev, k, max(0.0, op)

def mouth_patch(body, F, t):
    v = viseme_at(t)
    if not v: return body
    cur, prev, k, op = v
    A = VISEME[prev].copy(); B = VISEME[cur]
    m = Image.blend(A, B, k) if prev != cur else B
    m = m.convert("RGBa").resize((round(m.width * MS), round(m.height * MS)), Image.BICUBIC)   # premultiplied: no dark fringe
    P, Q = head_rig_point(F, (611, 651)), head_rig_point(F, (661, 651))
    ang = math.degrees(math.atan2(Q[1] - P[1], Q[0] - P[0]))
    cx, cy = mm["cx"] * MS, mm["cy"] * MS
    big = Image.new("RGBa", (m.width * 3, m.height * 3)); big.paste(m, (m.width, m.height))
    rot = big.rotate(-ang, resample=Image.BICUBIC, center=(m.width + cx, m.height + cy)).convert("RGBA")
    if op < 1: rot.putalpha(rot.getchannel("A").point(lambda a: int(a * op)))
    layer = Image.new("RGBA", body.size)
    layer.paste(rot, (round(P[0] - (m.width + cx)), round(P[1] - (m.height + cy))))
    return Image.alpha_composite(body, layer)

def background():
    g = np.linspace(0, 1, FH)[:, None]
    top, bot = np.array([5, 8, 20]), np.array([14, 22, 48])
    img = (top + (bot - top) * g[..., None]) * np.ones((FH, FW, 1))
    bg = Image.fromarray(img.astype(np.uint8), "RGB").convert("RGBA")
    glow = Image.new("RGBA", (FW, FH)); d = ImageDraw.Draw(glow)
    d.ellipse([FW * 0.15, GROUND - 60, FW * 0.85, GROUND + 60], fill=(70, 140, 255, 60))
    d.ellipse([FW * 0.30, 160, FW * 0.70, 900], fill=(40, 90, 200, 28))
    glow = glow.filter(ImageFilter.GaussianBlur(70))
    line = Image.new("RGBA", (FW, FH)); ImageDraw.Draw(line).line([(0, GROUND + 2), (FW, GROUND + 2)], fill=(90, 150, 255, 38), width=2)
    return Image.alpha_composite(Image.alpha_composite(bg, glow), line.filter(ImageFilter.GaussianBlur(1.2)))

os.makedirs(os.path.join(out, "bg"), exist_ok=True); os.makedirs(os.path.join(out, "alpha"), exist_ok=True)
BG = background()
for i, F in enumerate(poses):
    t = i / FPS
    body = Image.open(os.path.join(film_dir, "body", "film", f"{i:03d}.png")).convert("RGBA")
    body = mouth_patch(body, F, t)
    x = OFF + film["bodyX"][i] * SCALE - CX; y = GROUND - FOOT_Y
    placed = body.transform((FW, FH), Image.AFFINE, (1, 0, -x, 0, 1, -y), resample=Image.BILINEAR)
    placed.save(os.path.join(out, "alpha", f"{i:04d}.png"))
    Image.alpha_composite(BG, placed).convert("RGB").save(os.path.join(out, "bg", f"{i:04d}.png"))
    if i % 60 == 0: print(f"frame {i}/{len(poses)}", flush=True)
print("composed", len(poses), "frames")
