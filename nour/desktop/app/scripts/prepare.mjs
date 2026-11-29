// Copies the animation engine, sprites and speech runtime into the app and bundles the offline ASR.
import { cpSync, mkdirSync, rmSync, readdirSync, existsSync } from "node:fs";
import { build } from "esbuild";
const D = "..";                                    // nour/desktop
rmSync("renderer/lib", { recursive: true, force: true }); mkdirSync("renderer/lib", { recursive: true });
for (const f of ["sprite/nour-sprite.js", "voice/nour-voice.js"]) {
  if (!existsSync(`${D}/build/renderer/${f}`)) throw new Error(`missing ${f}: run tsc -p . in nour/desktop first`);
  cpSync(`${D}/build/renderer/${f}`, `renderer/lib/${f.split("/")[1]}`);
}
rmSync("renderer/sprites", { recursive: true, force: true }); cpSync(`${D}/assets/sprites/nx`, "renderer/sprites", { recursive: true });
rmSync("renderer/ort", { recursive: true, force: true }); mkdirSync("renderer/ort");
for (const f of readdirSync("node_modules/onnxruntime-web/dist")) if (/^ort-wasm-simd-threaded.*\.(wasm|mjs)$/.test(f)) cpSync(`node_modules/onnxruntime-web/dist/${f}`, `renderer/ort/${f}`);
await build({ entryPoints: ["renderer/src/asr-worker.js"], bundle: true, format: "esm", platform: "browser", target: "chrome130",
  outfile: "renderer/lib/asr-worker.js", minify: true, logLevel: "warning", external: ["onnxruntime-node", "sharp", "fs", "path", "url"] });
console.log("assets ready:", readdirSync("renderer/lib").join(", "), "| ort:", readdirSync("renderer/ort").join(", "));
