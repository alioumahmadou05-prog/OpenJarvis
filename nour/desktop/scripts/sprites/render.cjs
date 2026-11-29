// Renders every clip (state loops + transition clips) to transparent PNG frames, mouth visemes,
// then packs WebP sprite sheets + atlas.json.  Usage: node scripts/sprites/render.cjs  (after tsc)
//   --blender : the body comes from the Blender rig (build/blender/body, see scripts/blender/); this pass
//               only draws the effects (zzz, sparkles, notes…) and the glasses glint on top, and records
//               the mouth anchors, then composites both into build/frames.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const ROOT = path.resolve(__dirname, "../.."), OUT = path.join(ROOT, "build/frames"), W = 360;
const blender = process.argv.includes("--blender"), BODY = path.join(ROOT, "build/blender/body"), FX = path.join(ROOT, "build/blender/fx");
const arg = process.argv.slice(2).find(a => a !== "--blender") || "", anchorsOnly = arg === "--anchors-only";
const only = arg && !anchorsOnly ? new Set(arg.split(",")) : null;   // optional: re-render some states

const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}nour-nx{width:${W}px;display:block}</style></head>
<body><nour-nx state="render"></nour-nx>
<script type="module">${fs.readFileSync(path.join(ROOT, "build/renderer/character/nour-nx.js"), "utf8").replace(/^export /gm, "")}</script>
<script>${fs.readFileSync(path.join(__dirname, "poses.js"), "utf8")}</script></body></html>`;

// mouth shapes (visemes), drawn in the character's own coordinates; the cover hides the original smile
const VISEMES = {
  rest: `<path d="M590 649 Q 611 664 632 649" fill="none" stroke="#0b0806" stroke-width="6" stroke-linecap="round"/>`,
  mbp: `<path d="M592 653 Q 611 657 630 653" fill="none" stroke="#0b0806" stroke-width="6.5" stroke-linecap="round"/>`,
  ee: `<path d="M588 646 Q 611 650 634 646 Q 631 656 611 657 Q 591 656 588 646 Z" fill="#3a1206" stroke="#0b0806" stroke-width="5" stroke-linejoin="round"/><path d="M594 648 h34" stroke="#fbfbfb" stroke-width="3"/>`,
  small: `<path d="M592 645 Q 611 648 630 645 Q 628 657 611 657 Q 594 657 592 645 Z" fill="#3a1206" stroke="#0b0806" stroke-width="5" stroke-linejoin="round"/>`,
  fv: `<path d="M592 646 Q 611 649 630 646 Q 628 655 611 655 Q 594 655 592 646 Z" fill="#3a1206" stroke="#0b0806" stroke-width="5" stroke-linejoin="round"/><path d="M597 647 h28 v4 h-28 z" fill="#fbfbfb"/>`,
  mid: `<path d="M589 642 Q 611 646 633 642 Q 630 664 611 664 Q 592 664 589 642 Z" fill="#3a1206" stroke="#0b0806" stroke-width="5" stroke-linejoin="round"/><ellipse cx="611" cy="658" rx="9" ry="4" fill="#e8705d"/>`,
  wide: `<path d="M586 639 Q 611 645 636 639 Q 633 673 611 673 Q 589 673 586 639 Z" fill="#3a1206" stroke="#0b0806" stroke-width="5" stroke-linejoin="round"/><ellipse cx="611" cy="665" rx="11" ry="5.5" fill="#e8705d"/>`,
  oo: `<ellipse cx="611" cy="654" rx="9" ry="11" fill="#3a1206" stroke="#0b0806" stroke-width="5"/>`,
  oh: `<ellipse cx="611" cy="655" rx="12" ry="14" fill="#3a1206" stroke="#0b0806" stroke-width="5"/><ellipse cx="611" cy="662" rx="6" ry="3.5" fill="#e8705d"/>`,
};
const MBOX = [551, 619, 120, 70];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 600, height: 700 }, deviceScaleFactor: 1 });
  const tmp = path.join(OUT, "render.html"); fs.writeFileSync(tmp, html);
  await p.goto("file://" + tmp); await p.waitForTimeout(300);
  await p.evaluate(fxOnly => { const s = document.createElement("style"); s.textContent = "*{animation:none!important;transition:none!important}.aura{opacity:0!important}"
    + (fxOnly ? ".rig>:not(.fx),.shadow,.portal{visibility:hidden!important}.glint,.glint *{visibility:visible!important}" : ""); document.querySelector("nour-nx").shadowRoot.append(s); }, blender);
  if (blender) fs.rmSync(FX, { recursive: true, force: true });
  const plan = await p.evaluate(() => NX.plan()), states = await p.evaluate(() => NX.stateMeta());
  const el = p.locator("nour-nx"), meta = { frame: null, states, clips: [], mouth: null };
  let n = 0; const t0 = Date.now();
  for (const clip of plan) {
    const id = clip.kind === "out" ? `${clip.state}.out${clip.exit}` : `${clip.state}.${clip.kind}`, dir = path.join(OUT, id);
    const anchors = [];
    const have = fs.existsSync(path.join(dir, String(clip.frames - 1).padStart(3, "0") + ".png"));
    const redo = !have || (!anchorsOnly && (!only || only.has(clip.state)));
    if (redo) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
    for (let i = 0; i < clip.frames; i++) {
      await p.evaluate(([c, i]) => NX.renderClipFrame(document.querySelector("nour-nx"), c, i), [clip, i]);
      anchors.push(await p.evaluate(() => NX.mouthAnchor(document.querySelector("nour-nx"))));
      if (blender) {           // effects layer only when something is on (most frames have none)
        const on = await p.evaluate(([c, i]) => { const F = NX.clipFrame(c.state, c.kind, i, c.exit);
          return F.glint >= 0 || ["zzz", "waves", "thought", "bulb", "qmarks", "sparkles", "notes", "steam", "bubbles", "dots3", "burst", "dust"].some(k => F["op." + k] > 0.003); }, [clip, i]);
        if (on) { fs.mkdirSync(path.join(FX, id), { recursive: true }); await el.screenshot({ path: path.join(FX, id, String(i).padStart(3, "0") + ".png"), omitBackground: true }); }
      } else if (redo) await el.screenshot({ path: path.join(dir, String(i).padStart(3, "0") + ".png"), omitBackground: true });
      n++;
    }
    meta.clips.push({ ...clip, id, mouthAnchors: anchors });   // every frame: Nour can talk in any state
    process.stdout.write(`\r${n} frames · ${id}            `);
  }
  const box = await el.boundingBox(); meta.frame = { w: Math.round(box.width), h: Math.round(box.height) };
  const scale = meta.frame.w / 760, mw = Math.round(MBOX[2] * scale * 2), mh = Math.round(MBOX[3] * scale * 2);   // visemes at 2x: crisp
  fs.rmSync(path.join(OUT, "_mouth"), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "_mouth"));
  for (const [k, shape] of Object.entries(VISEMES)) {
    await p.setContent(`<html><body style="margin:0;background:transparent"><svg id="m" width="${mw}" height="${mh}" viewBox="${MBOX.join(" ")}"><ellipse cx="611" cy="651" rx="50" ry="21" fill="#f8b682"/>${shape}</svg></body></html>`);
    await p.locator("#m").screenshot({ path: path.join(OUT, "_mouth", k + ".png"), omitBackground: true });
  }
  meta.mouth = { w: mw, h: mh, scale: 0.5, cx: (611 - MBOX[0]) * scale * 2, cy: (651 - MBOX[1]) * scale * 2, order: Object.keys(VISEMES) };
  fs.writeFileSync(path.join(OUT, "meta.json"), JSON.stringify(meta));
  await b.close();
  console.log(`\nrendered in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (blender) execFileSync("python3", [path.join(ROOT, "scripts/blender/compose.py"), BODY, FX, OUT], { stdio: "inherit" });
  execFileSync("python3", [path.join(__dirname, "pack.py"), OUT, path.join(ROOT, "assets/sprites/nx")], { stdio: "inherit" });
})();
