// Offline speech recognition (Whisper, ONNX) used for the wake word and as a free fallback.
import { pipeline, env } from "@huggingface/transformers";

env.allowRemoteModels = false;            // everything ships inside the app: works offline, nothing is uploaded
env.allowLocalModels = true;
env.localModelPath = "nour://app/models/";
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = "nour://app/renderer/ort/";
env.backends.onnx.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);

export const DEFAULT_MODEL = "onnx-community/whisper-base";
const cache = new Map();
export async function loadASR(model = DEFAULT_MODEL) {
  if (!cache.has(model)) cache.set(model, pipeline("automatic-speech-recognition", model, {
    dtype: { encoder_model: "q8", decoder_model_merged: "q8" }, device: "wasm",
  }));
  return cache.get(model);
}
/** samples: Float32Array of mono audio at 16 kHz. */
export async function transcribeLocal(samples, language, model = DEFAULT_MODEL) {
  const t = await loadASR(model);
  const out = await t(samples, { task: "transcribe", ...(language ? { language } : {}) });
  return (Array.isArray(out) ? out[0]?.text : out?.text || "").trim();
}
