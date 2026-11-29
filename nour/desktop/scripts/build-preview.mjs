// Build the Nour page: one animated monkey. Output: preview/Nour/Nour.html + preview/Nour/sprites/*.webp
// (sprite sheets stay internal and load on demand; the page never shows frames or sheets).
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, copyFileSync, readdirSync } from "node:fs";
const inline = f => readFileSync(f, "utf8").replace(/^export /gm, "");

if (!existsSync("assets/sprites/nx/atlas.json")) throw new Error("no sprites yet: run node scripts/sprites/render.cjs");
const atlas = JSON.parse(readFileSync("assets/sprites/nx/atlas.json", "utf8"));
rmSync("preview/Nour", { recursive: true, force: true }); mkdirSync("preview/Nour/sprites", { recursive: true });
for (const f of readdirSync("assets/sprites/nx")) if (f.endsWith(".webp")) copyFileSync("assets/sprites/nx/" + f, "preview/Nour/sprites/" + f);
const page = readFileSync("preview/sprite-preview.template.html", "utf8")
  .replace("/*__VOICE__*/", () => inline("build/renderer/voice/nour-voice.js"))
  .replace("/*__SPRITE__*/", () => inline("build/renderer/sprite/nour-sprite.js"))
  .replace("/*__ATLAS__*/null", () => JSON.stringify(atlas));
writeFileSync("preview/Nour/Nour.html", page);
console.log("Nour written: preview/Nour/Nour.html + sprites/");
