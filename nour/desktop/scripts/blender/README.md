# Nour's Blender rig (authoring only)

Blender builds and renders the sprite frames. The desktop app never runs Blender: it only plays the WebP sheets.

## Pipeline

| Step | Script | Output |
|---|---|---|
| 1. Cut the character into layers | `node scripts/blender/export_layers.cjs` | `build/blender/layers/` (40 PNG layers plus `layers.json` with paint order, crop boxes and pivots) |
| 2. Dump every frame's pose | `node scripts/blender/dump_poses.cjs` | `build/blender/poses.json` (103 clips, 1,421 frames) |
| 3. Rig and render in Blender | `python scripts/blender/rig_render.py` (Blender 4.x Python / `bpy`) | `build/blender/body/<clip>/<frame>.png` and `build/blender/nour_rig.blend` (with `--save-blend`) |
| 4. Add effects and mouth anchors, composite, pack | `node scripts/sprites/render.cjs --blender` | `build/frames/` → `assets/sprites/nx/` |
| 5. Check | `python3 scripts/sprites/check_seams.py` | seam report |

## The rig

- **Layers:** shadow, tail, left/right leg, torso (black tee with **NxxR**), head, flushed skin, sunglasses, mouth shapes (cover, open, smile, frown, flat, O), brows (worried, angry, raised), sweat, tear, props (book, laptop, cloth, clip, watch, mug, phone, thumbs-up, pen), and for each arm: upper-arm outline and fill, forearm outline and fill, and hand.
- **Bones:** rig root → torso_base → chest (the torso mesh bends, and the shirt text bends with it); neck (the collar follows the head half-way); head → glasses; tail0…tail6 (7-bone chain); thigh → shin → foot per leg; upper arm → forearm → hand per arm; one bone per hand-held prop.
- **Deformation:** the tail, legs and torso are subdivided meshes skinned to their bones; the other layers are rigid.
- **Leg IK:** analytic two-bone IK. Feet never sink below the floor: when the body crouches or lands, the knees bend and the feet stay planted.
- **Follow-through:** each tail bone uses the tail angle from 1–6 frames earlier, so the tip trails the base. Hands trail the forearm. These delayed channels are blended like every other channel, so transitions still land exactly on the next clip.
- **Effects** (Zzz, sparkles, notes, thought bubble…) and the lens glint are still drawn by the browser pass and composited on top.

## Limits

- **Blinking:** the eyes sit behind opaque sunglasses, so a blink cannot be seen. Showing one would need a redesign (for example see-through lenses), and the brief says not to redesign the character.
- **Hidden areas:** the original artwork is one flat picture. Areas the arms covered were cleaned up (small leftovers of the drawing on top of the legs). There are no hand-drawn back views or turn-arounds: the rig is a front-view 2D cut-out rig. Side-view walking would need new drawings of the monkey from the side.

## Installing Blender

- **Mac:** download from https://www.blender.org/download/ (Intel build for an Intel Mac).
- **Python module only:** `pip install bpy==4.5.0` (needs Python 3.11).
