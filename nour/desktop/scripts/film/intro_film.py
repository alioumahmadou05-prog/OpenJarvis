"""Nour intro film: choreography → per-frame rig poses (for scripts/blender/rig_render.py) + film track.

    python3 scripts/film/intro_film.py <phonemes.pho> <outdir>

Timeline (60 fps, 10.5 s):
  0.0–2.2  walks in from the left (planted feet, body bob, weight shift, arm swing, tail follow-through)
  2.2–4.1  stops, turns his head to the camera, smiles, says "Hi! I'm NOUR." (lip sync from phoneme timings)
  4.0–5.6  waves three times with his right hand (shoulder, elbow and wrist each move on their own)
  5.6–9.3  turns towards the right and walks across the screen, slows down and stops
  9.3–10.5 looks back at the camera, smiles, gives a small confident nod
The walk is a real foot-placement cycle: each foot is planted on the floor at a world position and stays
there while the body moves over it; the swing foot lifts and lands ahead. Leg IK in the rig bends the knees.
"""
import json, math, os, sys

FPS, DUR = 60, 10.5
N = int(round(FPS * DUR))
TS = 0.21            # one step (s)
E = 27.0             # max foot offset from its rest spot (SVG units): keeps the stubby legs within reach
V = 250.0            # cruise speed (SVG units / s)
SPEECH_AT = 2.45
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ARMS = {"L": {"S": (458, 800), "E": (455, 860), "H": (455, 922), "out": -1}, "R": {"S": (760, 800), "E": (762, 860), "H": (762, 922), "out": 1}}

def clamp(x, a, b): return max(a, min(b, x))
def sm(x): x = clamp(x, 0, 1); return x * x * (3 - 2 * x)
def seg(t, a, b): return sm((t - a) / (b - a))
def lerp(a, b, k): return a + (b - a) * k

def ik(side, T):
    """2-link arm IK (same convention as poses.js): returns shoulder and elbow angles, CSS degrees"""
    a = ARMS[side]; S, Ee, Hh = a["S"], a["E"], a["H"]
    ang = lambda p, q: math.degrees(math.atan2(q[1] - p[1], q[0] - p[0]))
    L1, L2 = math.dist(S, Ee), math.dist(Ee, Hh)
    d = clamp(math.dist(S, T), abs(L1 - L2) + 0.5, L1 + L2 - 0.5)
    base = math.atan2(T[1] - S[1], T[0] - S[0]); al = math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1))
    best = None
    for sg in (1, -1):
        p1 = base + sg * al; Ex = (S[0] + L1 * math.cos(p1), S[1] + L1 * math.sin(p1)); Tx = (S[0] + d * math.cos(base), S[1] + d * math.sin(base))
        sc = (Ex[0] - 611) * a["out"]
        if best is None or sc > best[0]: best = (sc, p1, Ex, Tx)
    _, p1, Ex, Tx = best
    up = math.degrees(p1) - ang(S, Ee); fo = (math.degrees(math.atan2(Tx[1] - Ex[1], Tx[0] - Ex[0])) - ang(Ee, Hh)) - up
    n = lambda v: (v + 180) % 360 - 180
    return n(up), n(fo)

# ------------------------------------------------------------------ body travel (world x, SVG units)
def speed(t):
    if t < 2.2: return V * (1 - seg(t, 1.6, 2.2))
    if 5.75 <= t < 9.3: return V * seg(t, 5.75, 6.25) * (1 - seg(t, 8.55, 9.3))
    return 0.0
X0 = -430.0                             # start: just off the left edge of the frame (compose maps units to pixels)
dt = 1.0 / FPS
T0 = -1.0                               # simulate from before the film so the walk is already in rhythm at t=0
ts = [T0 + i * dt for i in range(int((DUR - T0) * FPS) + 2)]
X = []; x = X0 + V * T0
for t in ts: X.append(x); x += speed(t) * dt
Xat = lambda t: X[clamp(int(round((t - T0) * FPS)), 0, len(X) - 1)]
Vat = lambda t: speed(t)

# ------------------------------------------------------------------ foot placement (world positions relative to the body's rest spot)
plant = {"L": X[0], "R": X[0]}
swings = []          # (foot, t_start, t_end, from_world, to_world)
t, foot = T0, "L"
while t < DUR:
    t1 = t + TS; xb = Xat(t1); v = Vat(t1)
    lead = clamp(v * TS / 2, 0, E)
    target = xb + lead
    other = "R" if foot == "L" else "L"
    moving = v > 1 or Vat(t) > 1
    if moving or abs(plant[foot] - xb) > 1.5 or abs(plant[other] - xb) > 1.5:
        if not moving and abs(plant[foot] - xb) <= 1.5: foot = other          # settle the foot that is still off
        swings.append((foot, t, t1, plant[foot], target if moving else xb)); plant[foot] = target if moving else xb
        foot = "R" if foot == "L" else "L"
    t = t1

def foot_state(f, t):
    """(world x, lift, swing phase or None)"""
    last = None
    for (ft, a, b, p0, p1) in swings:
        if ft != f: continue
        if a <= t < b:
            s = (t - a) / (b - a); return lerp(p0, p1, sm(s)), math.sin(math.pi * s), s
        if b <= t: last = p1
    return (last if last is not None else X[0]), 0.0, None

# ------------------------------------------------------------------ choreography
def raw(t):
    xb = Xat(t); v = Vat(t); walk = clamp(v / V, 0, 1)
    F = {}
    # feet + body motion that comes from them
    sw = {}; lifts = 0.0; side = 0.0
    for f in "LR":
        wx, lift, s = foot_state(f, t)
        stride_lift = 13 + 5 * walk
        F[f"foot{f}.wx"] = wx - xb; F[f"foot{f}.lift"] = stride_lift * lift
        sw[f] = s; lifts = max(lifts, lift)
        if s is not None: side += (1 if f == "L" else -1) * math.sin(math.pi * s)   # L swinging → weight on R
    # knee bend while stepping: a smooth ramp around every step (a hard on/off made the body jump at start/stop)
    active = max([seg(t, a - 0.25, a) * (1 - seg(t, b, b + 0.3)) for (_, a, b, _, _) in swings] + [0.0])
    crouch = 15 * max(walk, active)
    dirn = 1
    look_dir = seg(t, 0, 0.2) * (1 - seg(t, 1.9, 2.45)) + seg(t, 5.45, 5.9) * (1 - seg(t, 9.2, 9.75))     # head turned to the travel direction
    F["rig.x"] = 6 * side                                  # weight transfer over the standing foot
    F["rig.y"] = crouch - 6 * lifts * (0.5 + 0.5 * walk)   # bob: up while a foot swings
    F["rig.r"] = 2.6 * dirn * walk - 1.2 * side
    F["torso.r"] = 1.8 * side
    F["torso.sy"] = 1 + 0.012 * math.sin(2 * math.pi * t / 3.2)          # breathing
    F["head.x"], F["head.y"], F["head.r"] = 9 * dirn * look_dir, -2 * lifts * walk, 1.2 * side + 3 * dirn * look_dir
    # arms: swing opposite to the legs while walking
    ph = side * walk
    F["armL.up"], F["armL.fo"] = -16 * ph + 4 * walk, -6 * abs(ph)
    F["armR.up"], F["armR.fo"] = -16 * ph - 4 * walk, 6 * abs(ph)
    F["tail.r"] = -12 * dirn * walk + 7 * math.sin(2 * math.pi * t / 2.4) + 5 * side
    F["glasses.x"], F["glasses.y"] = 0.4 * F["head.x"], 0
    # greeting: head to camera, eyebrows up on "Hi!", smile; a little lean in while talking
    hi = seg(t, 2.3, 2.5) * (1 - seg(t, 3.0, 3.4))
    talk = seg(t, SPEECH_AT - 0.1, SPEECH_AT + 0.1) * (1 - seg(t, 3.9, 4.15))
    F["head.y"] += -3 * hi + 1.5 * talk * math.sin(2 * math.pi * (t - SPEECH_AT) * 3.2)
    F["head.r"] += -2.5 * hi
    F["rig.r"] += 1.2 * talk
    # wave: his right hand (left side of the screen) up beside the head, three waves (elbow + wrist), head tilt
    wv = seg(t, 3.95, 4.3) * (1 - seg(t, 5.25, 5.65))
    up, fo = ik("L", (384, 712))
    w = math.sin(2 * math.pi * 2.4 * (t - 4.25)) * seg(t, 4.2, 4.35) * (1 - seg(t, 5.15, 5.3))       # 3 waves in ~1.25 s
    w_lag = math.sin(2 * math.pi * 2.4 * (t - 4.25) - 0.9) * seg(t, 4.2, 4.35) * (1 - seg(t, 5.15, 5.3))
    F["armL.up"] = lerp(F["armL.up"], up + 3 * w, wv); F["armL.fo"] = lerp(F["armL.fo"], fo + 17 * w, wv)
    F["handL.r"] = 16 * w_lag * wv
    F["head.r"] += -5 * wv; F["head.x"] += -3 * wv
    F["tail.r"] += 10 * wv * math.sin(2 * math.pi * 1.2 * (t - 4.0))
    F["armR.up"] -= 5 * wv                                  # the other arm balances a little
    # finish: look back at the camera (slight overshoot), smile, small confident nod
    nod = seg(t, 9.85, 10.05) * (1 - seg(t, 10.05, 10.35))
    over = seg(t, 9.25, 9.6) * (1 - seg(t, 9.6, 9.95))
    F["head.x"] += -3 * over; F["head.y"] += 7 * nod; F["head.r"] += -2 * over + 1.5 * nod
    # smiles at the camera, relaxes the smile just before talking (the talking mouth takes over), smiles again after
    # mouth shapes switch in ~3 frames (replacement animation): a slow cross-fade would show two mouths at once
    smile = max(seg(t, 2.05, 2.1) * (1 - seg(t, 2.3, 2.35)), seg(t, 3.8, 3.85) * (1 - seg(t, 5.7, 5.75)), seg(t, 9.45, 9.5))
    F["op.mcover"] = smile; F["op.mSmile"] = smile; F["op.bRaise"] = max(hi, 0.6 * nod)
    F["rig.sx"] = F["rig.sy"] = 1.0
    return F

frames = [raw(i / FPS) for i in range(N)]
# follow-through: tail bones and hands use the pose of a few frames earlier (60 fps: 3 frames per tail bone)
hist = {i: raw(i / FPS) for i in range(-30, 0)}
get = lambda i: frames[i] if i >= 0 else hist.get(i, frames[0])
for i, F in enumerate(frames):
    for j in range(1, 7): F[f"tail.r{j}"] = get(i - 3 * j)["tail.r"]
    for s in "LR": F[f"arm{s}.A2"] = get(i - 5)[f"arm{s}.up"] + get(i - 5)[f"arm{s}.fo"]

# ------------------------------------------------------------------ lip sync from the phoneme timings (espeak/mbrola .pho or ElevenLabs alignment)
VIS = {"h": "small", "m": "mbp", "b": "mbp", "p": "mbp", "n": "small", "O": "oh", "r": "oo", "u:": "oo", "U": "oo", "i:": "ee", "I": "ee", "@": "small", "_": "rest"}
track, t = [], SPEECH_AT
for line in open(sys.argv[1]):
    p = line.split()
    if not p: continue
    ph, ms = p[0], int(p[1]) / 1000.0
    if ph in ("AI", "aI"): track += [(t, "wide"), (t + ms * 0.6, "ee")]
    else: track.append((t, VIS.get(ph, "mid")))
    t += ms
track.append((t, "rest"))
speech_end = max(tt for tt, v in track if v != "rest") + 0.12
out = sys.argv[2]; os.makedirs(out, exist_ok=True)
json.dump({"neutral": frames[0], "clips": [{"id": "film", "state": "film", "kind": "loop", "frames": N, "poses": frames}]}, open(os.path.join(out, "poses.json"), "w"))
json.dump({"fps": FPS, "frames": N, "bodyX": [Xat(i / FPS) for i in range(N)], "visemes": track, "speech": [SPEECH_AT, speech_end],
           "steps": len(swings)}, open(os.path.join(out, "film.json"), "w"))
print(f"{N} frames, {len(swings)} steps, body {X[0]:.0f} → {Xat(DUR):.0f} units, speech {SPEECH_AT:.2f}–{speech_end:.2f}s, {len(track)} mouth keys")
