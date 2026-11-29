// Phase 4 input: every frame of every clip as flat numbers for the Blender rig (build/blender/poses.json).
// Adds follow-through channels: the tail bones and the hands use the pose of 1..6 frames earlier,
// so the tail tip trails the base and hands trail the forearms. They are blended exactly like the
// other channels, so every transition still lands exactly on the next clip (no seams).
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "../.."), OUT = path.join(ROOT, "build/blender");
global.window = {}; new Function("window", fs.readFileSync(path.join(ROOT, "scripts/sprites/poses.js"), "utf8"))(window);
const { SEQ, plan, clipFrame, blend, TRANS } = window.NX;
const smooth = k => k * k * (3 - 2 * k), LAG = 6;

const base = (name, i) => {                     // a state's own pose; one-shots are preceded by idle
  const s = SEQ[name];
  if (i < 0 && s.oneShot) return clipFrame("idle", "loop", ((i % SEQ.idle.frames) + SEQ.idle.frames) % SEQ.idle.frames);
  return clipFrame(name, "loop", i);
};
function LF(name, i) {
  const F = { ...base(name, i) };
  for (let j = 1; j <= LAG; j++) F[`tail.r${j}`] = base(name, i - j)["tail.r"];
  for (const s of ["L", "R"]) for (const j of [1, 2]) { const P = base(name, i - j); F[`arm${s}.A${j}`] = P[`arm${s}.up`] + P[`arm${s}.fo`]; }
  return F;
}
const NL = LF("idle", 0);
const frame = (c, i) => c.kind === "loop" ? LF(c.state, i)
  : c.kind === "in" ? blend(NL, LF(c.state, i), smooth((i + 1) / TRANS))
  : blend(LF(c.state, c.exit + 1 + i), NL, smooth((i + 1) / TRANS));

fs.mkdirSync(OUT, { recursive: true });
const clips = plan().map(c => ({ id: c.kind === "out" ? `${c.state}.out${c.exit}` : `${c.state}.${c.kind}`, ...c,
  poses: Array.from({ length: c.frames }, (_, i) => Object.fromEntries(Object.entries(frame(c, i)).filter(([k]) => !k.startsWith("fx|")).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]))) }));
fs.writeFileSync(path.join(OUT, "poses.json"), JSON.stringify({ neutral: NL, clips }));
console.log(clips.length, "clips,", clips.reduce((a, c) => a + c.frames, 0), "frames →", path.join(OUT, "poses.json"));
