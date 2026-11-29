"""Crop each exported layer to its visible pixels (keeps the offset in layers.json)."""
import json, sys, os
from PIL import Image
d = sys.argv[1]; meta = json.load(open(os.path.join(d, "layers.json")))
# hidden-area cleanup: bits of the original drawing (shirt hem / sleeve outline) that were stuck to the top of
# the traced legs. They were always hidden behind the arms, but show once the arms move. Canvas px rectangles.
ERASE = {"legL": [(183, 718, 223, 760), (376, 755, 391, 800)], "legR": [(490, 719, 534, 752), (503, 719, 534, 758)]}
keep = []
for l in meta["layers"]:
    im = Image.open(os.path.join(d, l["file"])).convert("RGBA")
    for r in ERASE.get(l["name"], []): im.paste((0, 0, 0, 0), r)
    bb = im.getchannel("A").getbbox()
    if not bb: os.remove(os.path.join(d, l["file"])); print("empty layer dropped:", l["name"]); continue
    pad = 4; bb = (max(0, bb[0] - pad), max(0, bb[1] - pad), min(im.width, bb[2] + pad), min(im.height, bb[3] + pad))
    im.crop(bb).save(os.path.join(d, l["file"])); l["box"] = list(bb); keep.append(l)
meta["layers"] = keep; json.dump(meta, open(os.path.join(d, "layers.json"), "w"), indent=1)
print(len(keep), "layers:", " ".join(l["name"] for l in keep))
