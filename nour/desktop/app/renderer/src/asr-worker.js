// Offline speech recognition in a Web Worker, so the animation never freezes while Nour listens.
import { pipeline, env } from "@huggingface/transformers";

env.allowRemoteModels = false;           // everything ships inside the app: works offline, nothing is uploaded
env.allowLocalModels = true;
env.localModelPath = "nour://app/models/";
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = "nour://app/renderer/ort/";
// leave a core for the animation and the rest of the Mac
env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(3, (self.navigator?.hardwareConcurrency || 2) - 1));

const MODEL = "onnx-community/whisper-base";
let asr = null;
const load = () => (asr ||= pipeline("automatic-speech-recognition", MODEL, { dtype: { encoder_model: "q8", decoder_model_merged: "q8" }, device: "wasm" }));

self.onmessage = async ({ data }) => {
  const { id, type, samples, language } = data;
  try {
    if (type === "load") { await load(); self.postMessage({ id, ok: true }); return; }
    const t = await load();
    const out = await t(samples, { task: "transcribe", ...(language ? { language } : {}) });
    self.postMessage({ id, ok: true, text: (Array.isArray(out) ? out[0]?.text : out?.text || "").trim() });
  } catch (e) { self.postMessage({ id, ok: false, error: String(e?.message || e) }); }
};
