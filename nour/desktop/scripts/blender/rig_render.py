"""Nour's Blender rig: builds a 2D cut-out skeleton from the exported layers and renders every clip.

Run with Blender's Python (Blender 4.x as a module, or `blender -b -P`):
    bpyenv/bin/python scripts/blender/rig_render.py [--clips idle.loop,jumping.loop] [--samples 24] [--save-blend]

What it builds (all in the picture plane, camera looking straight at it, orthographic):
  * one textured mesh per layer (paint order = depth), deforming meshes for the tail, legs and torso
  * an armature:  rig (root) ─┬ torso_base ─ chest           (the torso bends, the NxxR shirt bends with it)
                             ├ neck                         (collar follows the head half-way)
                             ├ head ─ glasses               (sunglasses stay on the head)
                             ├ tail0 … tail6                (7-bone chain, tip trails the base: follow-through)
                             ├ thighL ─ shinL ─ footL       (2-bone IK: feet stay planted, knees bend)
                             ├ thighR ─ shinR ─ footR
                             ├ upL ─ foreL ─ handL / clip, watch      (arm: upper arm, forearm, hand, props)
                             └ upR ─ foreR ─ handR / mug, phone, thumb, pen
  * face / prop layers are switched by their opacity per frame (mouth shapes, brows, sweat, tear, flush…)
Blender is only used here, to author and render the sprites; the app never runs it.
"""
import bpy, json, math, os, sys, time
import numpy as np
from mathutils import Matrix, Vector
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
LAY = os.path.join(ROOT, "build/blender/layers")
args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
def opt(name, default=None):
    return args[args.index(name) + 1] if name in args else default
OUT = opt("--out", os.path.join(ROOT, "build/blender/body"))
SAMPLES = int(opt("--samples", "24"))
ONLY = set(opt("--clips", "").split(",")) - {""}
W = int(opt("--width", "360"))      # 360 = the sprite frames (760 SVG units wide); larger for films
H = round(W * 920 / 760)
meta = json.load(open(os.path.join(LAY, "layers.json")))
PIV = meta["pivots"]
POSES = json.load(open(opt("--poses", os.path.join(ROOT, "build/blender/poses.json"))))

# SVG units → Blender: 1 unit = 0.01, y up.  (px in the layer canvas = svg - viewBox origin)
VX, VY = meta["canvas"]["viewBox"][:2]
def B(x, y): return Vector(((x - VX) / 100.0, -(y - VY) / 100.0, 0.0))

# ------------------------------------------------------------------ scene
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
cy = sc.cycles
cy.device = "CPU"; cy.samples = SAMPLES; cy.use_adaptive_sampling = False; cy.use_denoising = False
cy.max_bounces = 0; cy.transparent_max_bounces = 64; cy.seed = 7
cy.pixel_filter_type = "BOX"; cy.filter_width = 1.0
sc.render.film_transparent = True
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = W, H, 100
sc.render.image_settings.file_format = "PNG"; sc.render.image_settings.color_mode = "RGBA"; sc.render.image_settings.color_depth = "8"
sc.view_settings.view_transform = "Standard"; sc.view_settings.look = "None"
sc.render.use_persistent_data = True
sc.render.threads_mode = "AUTO"

cam_data = bpy.data.cameras.new("cam"); cam_data.type = "ORTHO"; cam_data.sensor_fit = "HORIZONTAL"
cam_data.ortho_scale = 7.6
cam = bpy.data.objects.new("cam", cam_data); sc.collection.objects.link(cam)
cam.location = (3.8, -(7.6 * H / W) / 2, 10.0); sc.camera = cam

# ------------------------------------------------------------------ armature
arm_data = bpy.data.armatures.new("nour_rig"); arm = bpy.data.objects.new("nour_rig", arm_data)
sc.collection.objects.link(arm); bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
EB = arm_data.edit_bones
def bone(name, head, tail=None, parent=None):
    b = EB.new(name); b.head = B(*head); b.tail = B(*tail) if tail else B(head[0], head[1] - 30); b.roll = 0
    if parent: b.parent = EB[parent]
    return b

bone("rig", PIV["rig"])
bone("torso_base", PIV["torso"], parent="rig")
bone("chest", PIV["torso"], (PIV["torso"][0], 760), parent="torso_base")
bone("neck", PIV["head"], parent="rig")
bone("head", PIV["head"], parent="rig")
bone("glasses", PIV["glasses"], parent="head")
bone("shadow", PIV["shadow"])

# tail chain along the tail's centre line (measured on the tail layer: geodesic distance from the base)
def tail_centerline(n=7):
    l = next(l for l in meta["layers"] if l["name"] == "tail")
    a = np.array(Image.open(os.path.join(LAY, l["file"])).getchannel("A")) > 40
    x0, y0 = l["box"][0], l["box"][1]
    sx, sy = int(PIV["tail"][0] - VX - x0), int(PIV["tail"][1] - VY - y0)
    ys, xs = np.nonzero(a)
    k = np.argmin((xs - sx) ** 2 + (ys - sy) ** 2); start = (ys[k], xs[k])
    dist = np.full(a.shape, -1, np.int32); dist[start] = 0; front = [start]
    while front:                                      # BFS on the tail mask (8-connected)
        nxt = []
        for (y, x) in front:
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    yy, xx = y + dy, x + dx
                    if 0 <= yy < a.shape[0] and 0 <= xx < a.shape[1] and a[yy, xx] and dist[yy, xx] < 0:
                        dist[yy, xx] = dist[y, x] + 1; nxt.append((yy, xx))
        front = nxt
    dmax = dist.max(); pts = []
    for i in range(n + 1):
        lo, hi = dmax * max(0, i / n - 0.04), dmax * min(1, i / n + 0.04)
        m = (dist >= lo) & (dist <= hi)
        yy, xx = np.nonzero(m); pts.append((xx.mean() + x0 + VX, yy.mean() + y0 + VY))
    pts[0] = tuple(PIV["tail"])
    return pts, dist, (x0, y0), dmax
TAILPTS, TAILDIST, TAILOFF, TAILMAX = tail_centerline()
for i in range(7):
    bone(f"tail{i}", TAILPTS[i], TAILPTS[i + 1], parent="rig" if i == 0 else f"tail{i-1}")

# legs: hip = the CSS pivot; knee / ankle / toe placed on the traced leg art (front view, stubby legs)
LEG = {"L": {"hip": PIV["legL"], "knee": (536, 984), "ankle": (517, 1024), "toe": (460, 1046), "out": -1},
       "R": {"hip": PIV["legR"], "knee": (712, 984), "ankle": (722, 1024), "toe": (772, 1046), "out": 1}}
for s, g in LEG.items():
    bone(f"thigh{s}", g["hip"], g["knee"], parent="rig")
    bone(f"shin{s}", g["knee"], g["ankle"], parent=f"thigh{s}")
    bone(f"foot{s}", g["ankle"], g["toe"], parent=f"shin{s}")

# arms: shoulder S, elbow E, wrist H (same joints as the app's vector arms), props ride on the forearm
for s in "LR":
    A = PIV["arm" + s]
    bone(f"up{s}", A["S"], parent="rig"); bone(f"fore{s}", A["E"], parent=f"up{s}"); bone(f"hand{s}", A["H"], parent=f"fore{s}")
for name, s in [("clip", "L"), ("watch", "L"), ("mug", "R"), ("phone", "R"), ("thumb", "R"), ("pen", "R")]:
    bone(name, PIV[name], parent=f"fore{s}")
bpy.ops.object.mode_set(mode="OBJECT")
# rotation sign per bone: +1 if the bone's local Z is the screen normal (+Z), -1 if flipped
ZSIGN = {b.name: (1 if b.matrix_local.col[2][2] > 0 else -1) for b in arm_data.bones}

# ------------------------------------------------------------------ layer meshes
def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def seg_dist(p, a, b):
    a, b = np.array(a), np.array(b); ab = b - a
    t = np.clip(((p - a) @ ab) / (ab @ ab), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)

def weights_for(l, P):
    """vertex weights {bone: array} for the layer's vertices P (N x 2, SVG units)"""
    n, x, y = l["name"], P[:, 0], P[:, 1]
    if n == "tail":
        px = np.clip(np.round(P - np.array(TAILOFF) - [VX, VY]).astype(int), 0, [TAILDIST.shape[1] - 1, TAILDIST.shape[0] - 1])
        ys, xs = np.nonzero(TAILDIST >= 0)
        d = np.empty(len(P))
        for i, (qx, qy) in enumerate(px):                       # geodesic distance of the nearest tail pixel
            k = np.argmin((xs - qx) ** 2 + (ys - qy) ** 2); d[i] = TAILDIST[ys[k], xs[k]]
        s = np.clip(d / TAILMAX, 0, 1) * 7 - 0.5                # bone i owns s in [i-.5, i+.5], blended across joints
        W = {}
        for i in range(7):
            W[f"tail{i}"] = np.clip(1 - np.abs(s - i), 0, 1)
        W["tail0"] = np.where(s < 0, 1.0, W["tail0"]); W["tail6"] = np.where(s > 6, 1.0, W["tail6"])
        return W
    if n in ("legL", "legR"):
        g = LEG[n[-1]]
        d = [seg_dist(P, g["hip"], g["knee"]), seg_dist(P, g["knee"], g["ankle"]), seg_dist(P, g["ankle"], g["toe"])]
        d[2] = np.where(y > g["ankle"][1] + 4, d[2] * 0.5, d[2])   # the foot pad belongs to the foot
        inv = [1.0 / (di ** 2.5 + 30.0) for di in d]; tot = sum(inv)  # soft blend across knee and ankle (no folds)
        pin = smoothstep(g["hip"][1] + 34, g["hip"][1] + 6, y)     # the hip line stays sewn to the body (no gap, no crossing)
        return {f"thigh{n[-1]}": (1 - pin) * inv[0] / tot, f"shin{n[-1]}": (1 - pin) * inv[1] / tot, f"foot{n[-1]}": (1 - pin) * inv[2] / tot, "rig": pin}
    if n == "torso":
        cx, py = PIV["torso"]
        up = smoothstep(0, 1, (py - y) / 170.0)                          # bend grows towards the chest
        neck = smoothstep(806, 770, y) * smoothstep(105, 70, np.abs(x - cx))  # collar under the chin
        return {"torso_base": (1 - up) * (1 - neck), "chest": up * (1 - neck), "neck": neck}
    return {l["parent_bone"]: np.ones(len(P))}

BONE_OF = {"head": "head", "glasses": "glasses", "rig": "rig", "shadow": "shadow",
           "upL": "upL", "upR": "upR", "foreL": "foreL", "foreR": "foreR", "handL": "handL", "handR": "handR"}
OPAC = {}                                                         # layer name → opacity value node
for l in meta["layers"]:
    x0, y0, x1, y1 = l["box"]; w, h = x1 - x0, y1 - y0
    l["parent_bone"] = l["name"] if l.get("prop") else BONE_OF.get(l["parent"], l["parent"])
    cell = 4 if l["name"] == "tail" else 5 if l["name"] in ("legL", "legR") else 8 if l["name"] == "torso" else max(w, h)
    nx, ny = max(1, round(w / cell)), max(1, round(h / cell))
    gx, gy = np.linspace(x0, x1, nx + 1) + VX, np.linspace(y0, y1, ny + 1) + VY
    P = np.array([(xx, yy) for yy in gy for xx in gx])
    verts = [tuple(B(xx, yy) + Vector((0, 0, 0.002 * l["z"]))) for xx, yy in P]
    faces = [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(ny) for i in range(nx)]
    me = bpy.data.meshes.new(l["name"]); me.from_pydata(verts, [], faces); me.update()
    uv = me.uv_layers.new(name="uv")
    for poly in me.polygons:
        for li in poly.loop_indices:
            vx, vy = P[me.loops[li].vertex_index]
            uv.data[li].uv = ((vx - VX - x0) / w, 1 - (vy - VY - y0) / h)
    ob = bpy.data.objects.new(l["name"], me); sc.collection.objects.link(ob)
    # material: the layer picture as pure emission (exact colours), alpha × per-frame opacity
    mat = bpy.data.materials.new(l["name"]); mat.use_nodes = True; nt = mat.node_tree; nt.nodes.clear()
    tex = nt.nodes.new("ShaderNodeTexImage"); tex.image = bpy.data.images.load(os.path.join(LAY, l["file"]))
    tex.image.alpha_mode = "STRAIGHT"; tex.interpolation = "Linear"; tex.extension = "CLIP"
    em = nt.nodes.new("ShaderNodeEmission"); tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    op = nt.nodes.new("ShaderNodeValue"); op.outputs[0].default_value = 0.0 if l.get("overlay") or l["name"] == "flush" else 1.0
    mul = nt.nodes.new("ShaderNodeMath"); mul.operation = "MULTIPLY"
    mix = nt.nodes.new("ShaderNodeMixShader"); out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(tex.outputs["Color"], em.inputs["Color"]); nt.links.new(tex.outputs["Alpha"], mul.inputs[0]); nt.links.new(op.outputs[0], mul.inputs[1])
    nt.links.new(mul.outputs[0], mix.inputs["Fac"]); nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else None
    me.materials.append(mat); OPAC[l["name"]] = op
    for bn, wv in weights_for(l, P).items():
        vg = ob.vertex_groups.new(name=bn)
        for i, wt in enumerate(wv):
            if wt > 1e-4: vg.add([i], float(wt), "REPLACE")
    md = ob.modifiers.new("rig", "ARMATURE"); md.object = arm; md.use_vertex_groups = True
    l["obj"] = ob

# ------------------------------------------------------------------ pose a frame
def css_rig(F):
    """the rig's CSS transform as a function on SVG points (pivot, translate, rotate, scale)"""
    O = np.array(PIV["rig"]); t = np.array([F["rig.x"], F["rig.y"]]); r = math.radians(F["rig.r"])
    Rm = np.array([[math.cos(r), -math.sin(r)], [math.sin(r), math.cos(r)]]); S = np.diag([F["rig.sx"], F["rig.sy"]])
    M = Rm @ S
    return (lambda p: O + t + M @ (np.array(p) - O)), (lambda q: O + np.linalg.solve(M, np.array(q) - O - t))

def ang(a, b): return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
def rot(p, c, deg):
    r = math.radians(deg); d = np.array(p) - np.array(c)
    return np.array(c) + np.array([d[0] * math.cos(r) - d[1] * math.sin(r), d[0] * math.sin(r) + d[1] * math.cos(r)])

def leg_ik(s, F, fwd, inv):
    """2-bone IK: the foot follows the leg swing, but never sinks below the floor; then the knee bends"""
    g = LEG[s]; Hh, K, A = map(np.array, (g["hip"], g["knee"], g["ankle"]))
    lr = F.get(f"leg{s}.r", 0.0)
    if f"foot{s}.wx" in F:      # walk cycles: the foot is placed directly on the floor (offset from its rest spot), lift up
        wx, lift = F[f"foot{s}.wx"], max(0.0, F.get(f"foot{s}.lift", 0.0))
        T = inv(np.array([A[0] + wx, A[1] - lift]))
        planted = float(np.clip(1 - lift / 8, 0, 1)); lr = F.get(f"foot{s}.r", 0.0)
    else:
        want = fwd(rot(A, Hh, lr)); floor = A[1]
        planted = float(np.clip((want[1] - (floor - 8)) / 8, 0, 1)); planted = planted * planted * (3 - 2 * planted)
        T = inv(np.array([want[0], min(want[1], floor)]))
    L1, L2 = np.linalg.norm(K - Hh), np.linalg.norm(A - K)
    d = np.clip(np.linalg.norm(T - Hh), abs(L1 - L2) + 0.01, L1 + L2 - 0.01)
    base = math.atan2(T[1] - Hh[1], T[0] - Hh[0])
    a = math.acos(np.clip((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1))
    rest_bend = np.sign(np.cross(K - Hh, A - K)) or 1.0         # keep the knee bending the way it is drawn
    Kp = None
    for sg in (1, -1):
        cand = Hh + L1 * np.array([math.cos(base + sg * a), math.sin(base + sg * a)])
        Tx = Hh + d * np.array([math.cos(base), math.sin(base)])
        if np.sign(np.cross(cand - Hh, Tx - cand)) == rest_bend or Kp is None: Kp, Tp = cand, Tx
        if np.sign(np.cross(cand - Hh, Tx - cand)) == rest_bend: break
    t1 = ang(Hh, Kp) - ang(Hh, K)
    t2 = (ang(Kp, Tp) - ang(K, A)) - t1
    t1, t2 = (t1 + 180) % 360 - 180, (t2 + 180) % 360 - 180
    foot_total = (1 - planted) * lr + planted * (-F["rig.r"])
    return t1, t2, 0.55 * (foot_total - (t1 + t2))   # the foot keeps most of its floor angle; a full counter-turn folds the ankle

PB = arm.pose.bones
for pb in PB: pb.rotation_mode = "XYZ"
def setb(name, deg=0.0, dx=0.0, dy=0.0, sx=1.0, sy=1.0):
    pb = PB[name]; pb.rotation_euler = (0, 0, -math.radians(deg) * ZSIGN[name])
    pb.location = (dx / 100.0, -dy / 100.0, 0); pb.scale = (sx, sy, 1)

TAILW = [0.24, 0.2, 0.16, 0.13, 0.11, 0.09, 0.07]
def pose(F):
    g = lambda k, d=0.0: F.get(k, d)
    setb("rig", g("rig.r"), g("rig.x"), g("rig.y"), g("rig.sx", 1), g("rig.sy", 1))
    setb("torso_base", 0.35 * g("torso.r"), sy=g("torso.sy", 1)); setb("chest", 0.65 * g("torso.r"))
    setb("head", g("head.r"), g("head.x"), g("head.y")); setb("neck", 0.5 * g("head.r"), 0.5 * g("head.x"), 0.5 * g("head.y"))
    setb("glasses", g("glasses.r"), g("glasses.x"), g("glasses.y"))
    lag = [g("tail.r")] + [g(f"tail.r{j}", g("tail.r")) for j in range(1, 7)]
    for i in range(7): setb(f"tail{i}", TAILW[i] * lag[i])
    fwd, inv = css_rig({k: g(k, 1 if k.endswith(("sx", "sy")) else 0) for k in ("rig.x", "rig.y", "rig.r", "rig.sx", "rig.sy")})
    for s in "LR":
        t1, t2, t3 = leg_ik(s, F, fwd, inv); setb(f"thigh{s}", t1); setb(f"shin{s}", t2); setb(f"foot{s}", t3)
        up, fo = g(f"arm{s}.up"), g(f"arm{s}.fo"); setb(f"up{s}", up); setb(f"fore{s}", fo)
        A, A2 = up + fo, g(f"arm{s}.A2", up + fo)                     # hand trails the forearm a little
        setb(f"hand{s}", max(-22, min(22, 0.45 * (A2 - A))) + g(f"hand{s}.r"))   # trailing hand + explicit wrist motion
    for name, s in [("clip", "L"), ("watch", "L"), ("mug", "R"), ("phone", "R"), ("thumb", "R"), ("pen", "R")]:
        setb(name, -(g(f"arm{s}.up") + g(f"arm{s}.fo")) + g(f"prop.{name}"))
    lift = max(0.0, -g("rig.y")); k = 1 - lift / 320
    setb("shadow", sx=k, sy=k); OPAC["shadow"].outputs[0].default_value = max(0.0, 1 - lift / 260)
    for l in meta["layers"]:
        if l.get("overlay") or l["name"] == "flush":
            OPAC[l["name"]].outputs[0].default_value = float(min(1, max(0, g("op." + l["name"]))))

# ------------------------------------------------------------------ render
if "--save-blend" in args:
    pose(POSES["neutral"]); bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, "build/blender/nour_rig.blend"))
t0, n = time.time(), 0
for c in POSES["clips"]:
    if ONLY and c["id"] not in ONLY and c["state"] not in ONLY: continue
    d = os.path.join(OUT, c["id"]); os.makedirs(d, exist_ok=True)
    for i, F in enumerate(c["poses"]):
        pose(F); sc.render.filepath = os.path.join(d, f"{i:03d}.png")
        bpy.ops.render.render(write_still=True); n += 1
    print(f"{n} frames · {c['id']} · {time.time() - t0:.0f}s", flush=True)
print(f"done: {n} frames in {time.time() - t0:.0f}s")
