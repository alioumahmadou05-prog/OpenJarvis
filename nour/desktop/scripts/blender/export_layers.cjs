// Phase 2: cut the <nour-nx> character into separate transparent layers for the Blender rig.
// Every layer is rendered alone, in the neutral pose, on the same 760x920 canvas (1 px = 1 SVG unit),
// then cropped to its pixels; layers.json keeps the paint order, crop offsets, pivots and parent part.
// Usage: node scripts/blender/export_layers.cjs   (after `npx tsc`, needs build/renderer/character/nour-nx.js)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const ROOT = path.resolve(__dirname, "../.."), OUT = path.join(ROOT, "build/blender/layers");

const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}nour-nx{width:760px;display:block}</style></head>
<body><nour-nx state="render"></nour-nx>
<script type="module">${fs.readFileSync(path.join(ROOT, "build/renderer/character/nour-nx.js"), "utf8").replace(/^export /gm, "")}</script>
<script>${fs.readFileSync(path.join(ROOT, "scripts/sprites/poses.js"), "utf8")}</script></body></html>`;

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 900, height: 1100 } });
  const tmp = path.join(OUT, "_page.html"); fs.writeFileSync(tmp, html);
  await p.goto("file://" + tmp); await p.waitForTimeout(300);
  // neutral pose, no CSS animation; tag every layer element with data-lay and describe it
  const layers = await p.evaluate(() => {
    const el = document.querySelector("nour-nx"), R = el.shadowRoot;
    const st = document.createElement("style"); st.textContent = "*{animation:none!important;transition:none!important}.aura{opacity:0!important}"; R.append(st);
    NX.renderClipFrame(el, { state: "idle", kind: "loop" }, 0);
    // closed eyelids for the blink (drawn here in the character's own colours; the eyes sit under the sunglasses
    // at (541,567) and (683,567)): skin over each eye + a soft dark lid line
    const NS = "http://www.w3.org/2000/svg", lids = document.createElementNS(NS, "g");
    lids.setAttribute("class", "x eyesClosed");
    lids.innerHTML = [541, 683].map(cx => `<ellipse cx="${cx}" cy="567" rx="15" ry="19" fill="#f8b682"/><path d="M${cx - 14} 566 Q ${cx} 577 ${cx + 14} 566" fill="none" stroke="#0b0806" stroke-width="4.5" stroke-linecap="round"/>`).join("");
    const eyesG = R.querySelector(".head .eyes"); eyesG.after(lids);
    const L = [], cls = e => (e.getAttribute("class") || "").split(/\s+/);
    const add = (name, els, parent, extra = {}) => { els.forEach(e => e.setAttribute("data-lay", name)); L.push({ name, parent, ...extra }); };
    for (const c of R.querySelector(".rig").children) {
      const k = cls(c);
      if (c.tagName === "rect" || k.includes("fx")) continue;                  // effects: drawn by the browser pass
      if (k.includes("armL") && !k.includes("armLF") || k.includes("armR") && !k.includes("armRF")) continue;  // old traced arms (unused)
      if (k.includes("tail") || k.includes("legL") || k.includes("legR")) add(k[0], [c], k[0], { deform: true });
      else if (k.includes("torso") || k.includes("teL") || k.includes("teR")) { c.setAttribute("data-lay", "torso"); if (!L.find(l => l.name === "torso")) L.push({ name: "torso", parent: "torso", deform: true }); }
      else if (k.includes("head")) {
        const base = [], first = L.length;                              // the head drawing goes under everything else on the head
        for (const h of c.children) {
          const hk = cls(h);
          if (hk.includes("glasses")) { add("glasses", [h], "glasses"); h.querySelector(".glint").setAttribute("data-lay", "_glint"); }
          else if (hk.includes("x")) { const nm = hk.find(x => !["x", "brow", "ln", "thick"].includes(x)); add(nm, [h], "head", { overlay: nm }); }
          else base.push(h);
        }
        base.forEach(e => e.setAttribute("data-lay", "head")); L.splice(first, 0, { name: "head", parent: "head" });
      } else if (k.includes("prop")) add(k[2], [c], "rig", { overlay: k[2] });
      else if (k.includes("armLF") || k.includes("armRF")) {
        const s = k.includes("armLF") ? "L" : "R"; let n = 0;
        for (const a of c.children) {
          if (a.tagName === "rect") continue;
          if (!cls(a).includes("fore")) { add(`arm${s}_up${n++}`, [a], `up${s}`); continue; }
          const fore = [], hand = [];
          for (const f of a.children) {
            const fk = cls(f);
            if (f.tagName === "rect") continue;
            if (fk.includes("prop")) add(fk[2], [f], `fore${s}`, { overlay: fk[2], prop: true });
            else if (fk.includes("hand") || fk.includes("crease")) hand.push(f);
            else fore.push(f);
          }
          if (fore.length) { const nm = `arm${s}_fo${n++}`; fore.forEach(e => e.setAttribute("data-lay", nm)); L.splice(L.length - a.querySelectorAll(".prop").length, 0, { name: nm, parent: `fore${s}` }); }
          if (hand.length) { const nm = `arm${s}_hand`; hand.forEach(e => e.setAttribute("data-lay", nm)); L.splice(L.length - a.querySelectorAll(".prop").length, 0, { name: nm, parent: `hand${s}` }); }
        }
      }
    }
    return L;
  });
  // render each layer alone: hide the whole rig, show only its elements (visibility is inherited)
  const el = p.locator("nour-nx");
  for (const [i, l] of layers.entries()) {
    await p.evaluate(name => {
      const R = document.querySelector("nour-nx").shadowRoot;
      let st = R.querySelector("#iso"); if (!st) { st = document.createElement("style"); st.id = "iso"; R.append(st); }
      st.textContent = `.rig,.shadow,.portal,.aura{visibility:hidden!important} [data-lay="${name}"]{visibility:visible!important;opacity:1!important}
        [data-lay="${name}"] [data-lay]:not([data-lay="${name}"]){visibility:hidden!important}`;
    }, l.name);
    await el.screenshot({ path: path.join(OUT, `${String(i).padStart(2, "0")}_${l.name}.png`), omitBackground: true });
    l.file = `${String(i).padStart(2, "0")}_${l.name}.png`; l.z = i;
  }
  // the ground shadow (outside the rig, keeps its own 0.45 opacity) and the angry flush: the flush is a multiply
  // blend in the SVG, so it is baked as "flushed skin" (head + flush) that fades in over the head
  const special = async (name, css) => {
    await p.evaluate(css => { document.querySelector("nour-nx").shadowRoot.querySelector("#iso").textContent = css; }, css);
    await el.screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: true });
  };
  await special("_shadow", `.rig,.portal,.aura{visibility:hidden!important}`);
  layers.unshift({ name: "shadow", parent: "shadow", file: "_shadow.png", z: -1 });
  await special("_flush", `.rig,.shadow,.portal,.aura{visibility:hidden!important} [data-lay="head"],.flush{visibility:visible!important} .flush{opacity:1!important}`);
  const fi = layers.findIndex(l => l.name === "flush"), hi = layers.findIndex(l => l.name === "head");
  const [fl] = layers.splice(fi, 1); fl.file = "_flush.png"; layers.splice(hi + 1, 0, fl);
  layers.forEach((l, i) => (l.z = i));
  // pivots of every moving part, in SVG units (bbox + CSS transform-origin, as the browser uses them)
  const piv = await p.evaluate(() => {
    const R = document.querySelector("nour-nx").shadowRoot, out = {};
    const at = (key, sel) => { const e = R.querySelector(sel), bb = e.getBBox(), o = getComputedStyle(e).transformOrigin.split(" ").map(parseFloat); out[key] = [bb.x + o[0], bb.y + o[1]]; };
    for (const [k, s] of [["rig", ".rig"], ["tail", ".tail"], ["legL", ".legL"], ["legR", ".legR"], ["torso", ".torso"], ["head", ".head"], ["glasses", ".glasses"],
      ["book", ".book"], ["laptop", ".laptop"], ["cloth", ".cloth"], ["clip", ".clip"], ["watch", ".watch"], ["mug", ".mug"], ["phone", ".phone"], ["thumb", ".thumb"], ["pen", ".pen"]]) at(k, s);
    const sh = R.querySelector(".shadow"); out.shadow = [+sh.getAttribute("cx"), +sh.getAttribute("cy")];
    out.armL = NX.ARMS.L; out.armR = NX.ARMS.R; return out;
  });
  const box = await el.boundingBox();
  fs.writeFileSync(path.join(OUT, "layers.json"), JSON.stringify({ canvas: { w: Math.round(box.width), h: Math.round(box.height), viewBox: [250, 210, 760, 920] }, pivots: piv, layers }, null, 1));
  await b.close();
  execFileSync("python3", [path.join(__dirname, "crop_layers.py"), OUT], { stdio: "inherit" });
})();
