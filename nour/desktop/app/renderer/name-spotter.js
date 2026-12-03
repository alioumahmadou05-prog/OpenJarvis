// Nour's own name detector ("keyword spotting"): it compares *sounds*, not words, so it works however the user
// pronounces "Nour" (Nur, Noor, نور…). The user says the name a few times once; we keep the sound fingerprints
// (MFCC features) of their voice and look for a match at the start of everything they say (dynamic time warping).
// Offline, on this Mac only, a few milliseconds per phrase.
const RATE = 16000, WIN = 400, HOP = 160, NFFT = 512, NMEL = 26, NCEP = 13;

// ---------------------------------------------------------------- features
const hamming = Float32Array.from({ length: WIN }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const mel = f => 2595 * Math.log10(1 + f / 700), imel = m => 700 * (10 ** (m / 2595) - 1);
const FILTERS = (() => {                                   // triangular mel filterbank 60 Hz – 7.6 kHz
  const lo = mel(60), hi = mel(7600), pts = Array.from({ length: NMEL + 2 }, (_, i) => imel(lo + (i * (hi - lo)) / (NMEL + 1)));
  const bin = pts.map(f => Math.floor(((NFFT + 1) * f) / RATE));
  return Array.from({ length: NMEL }, (_, m) => {
    const w = new Float32Array(NFFT / 2 + 1);
    for (let k = bin[m]; k < bin[m + 1]; k++) w[k] = (k - bin[m]) / Math.max(1, bin[m + 1] - bin[m]);
    for (let k = bin[m + 1]; k < bin[m + 2]; k++) w[k] = (bin[m + 2] - k) / Math.max(1, bin[m + 2] - bin[m + 1]);
    return w;
  });
})();
const DCT = Array.from({ length: NCEP }, (_, i) => Float32Array.from({ length: NMEL }, (_, j) => Math.cos((Math.PI * i * (j + 0.5)) / NMEL)));
function fft(re, im) {                                      // in-place radix-2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
}
/** 16 kHz samples → frames of 12 MFCCs (c1..c12, mean-normalised) + log energy for voice detection */
export let NORM = "voiced", FLOOR = 1e-3;                   // FLOOR: very quiet sound counts as silence (noise robustness)
export const setFloor = v => (FLOOR = v);                                  // how features are normalised (see below)
export const setNorm = v => (NORM = v);
export function features(samples, maxSec = 8, normFrames = 100) {
  const n = Math.min(samples.length, maxSec * RATE), frames = [], energy = [];
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT);
  for (let s = 0; s + WIN <= n; s += HOP) {
    re.fill(0); im.fill(0);
    let prev = s > 0 ? samples[s - 1] : 0, e = 0;
    for (let i = 0; i < WIN; i++) { const x = samples[s + i] - 0.97 * prev; prev = samples[s + i]; re[i] = x * hamming[i]; e += samples[s + i] * samples[s + i]; }
    fft(re, im);
    const pow = new Float32Array(NFFT / 2 + 1); for (let k = 0; k <= NFFT / 2; k++) pow[k] = (re[k] * re[k] + im[k] * im[k]) / NFFT;
    const logm = FILTERS.map(w => { let a = 0; for (let k = 0; k < w.length; k++) a += w[k] * pow[k]; return Math.log(a + FLOOR); });
    const c = new Float32Array(NCEP - 1); for (let i = 1; i < NCEP; i++) { let a = 0; for (let j = 0; j < NMEL; j++) a += DCT[i][j] * logm[j]; c[i - 1] = a; }
    frames.push(c); energy.push(Math.log(e / WIN + 1e-10));
  }
  if (!frames.length || NORM === "none") return { frames, energy };
  // mean normalisation over the *voiced* frames of the first second only: noise, silence and the words that follow
  // the name ("…open Safari") don't distort the name's fingerprint
  // (the window starts where the voice starts, and is about one "Nour" long when looking for the name)
  const top = Math.max(...energy.slice(0, 100)), first = Math.max(0, energy.findIndex(e => e > top - 5));
  const use = frames.filter((f, i) => i >= first && i < first + normFrames && energy[i] > top - 5);
  const src = NORM === "all" ? frames : use.length ? use : frames;
  const mean = new Float32Array(NCEP - 1); src.forEach(f => f.forEach((v, i) => (mean[i] += v / src.length)));
  frames.forEach(f => f.forEach((v, i) => (f[i] = v - mean[i])));
  return { frames, energy };
}
/** keep only the voiced part (drop leading/trailing silence) */
export function trim({ frames, energy }) {
  if (!frames.length) return frames;
  const top = Math.max(...energy), on = energy.map(e => e > top - 6);
  let a = on.indexOf(true), b = on.lastIndexOf(true);
  return a < 0 ? [] : frames.slice(Math.max(0, a - 2), b + 3);
}
const dist = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) { const d = x[i] - y[i]; s += d * d; } return Math.sqrt(s); };

/** Subsequence DTW: best match of template T inside the first part of query Q.
 *  Returns { cost (per template frame), end (frame index in Q where the name ends) } */
export function spot(T, Q, maxStart = 40, maxLen = 220) {
  const n = T.length, m = Math.min(Q.length, maxLen); if (!n || !m) return { cost: Infinity, end: 0 };
  let prev = new Float64Array(m + 1).fill(Infinity), cur = new Float64Array(m + 1);
  for (let j = 0; j <= Math.min(m, maxStart); j++) prev[j] = 0;          // the name may start a little after the segment start
  for (let i = 1; i <= n; i++) {
    cur.fill(Infinity);
    for (let j = 1; j <= m; j++) { const best = Math.min(prev[j - 1], prev[j], cur[j - 1]); if (best < Infinity) cur[j] = best + dist(T[i - 1], Q[j - 1]); }
    [prev, cur] = [cur, prev];
  }
  let cost = Infinity, end = 0;
  for (let j = 1; j <= m; j++) { const c = prev[j] / n; if (c < cost) { cost = c; end = j; } }
  return { cost, end };
}

/** The user's voice model: templates + a threshold calibrated from their own repetitions. */
export function buildModel(samplesList) {
  const T = samplesList.map(s => trim(features(s, 2))).filter(t => t.length >= 12 && t.length <= 150);
  if (T.length < 3) return null;
  const d = [];
  for (let i = 0; i < T.length; i++) for (let j = 0; j < T.length; j++) if (i !== j) d.push(spot(T[i], T[j], 10, T[j].length + 20).cost);
  d.sort((a, b) => a - b);
  const typical = d[Math.floor(d.length / 2)], worst = d[d.length - 1];
  return { templates: T.map(t => t.map(f => Array.from(f, v => +v.toFixed(3)))), threshold: +Math.max(worst * 1.15, typical * 1.45).toFixed(3), typical: +typical.toFixed(3), v: 1 };
}

/** Does this phrase start with the user's "Nour"? → { hit, cost, endSec } */
export function detect(model, samples) {
  if (!model?.templates?.length) return { hit: false };
  const len = Math.round(model.templates.reduce((a, t) => a + t.length, 0) / model.templates.length);
  const Q = features(samples, 3, Math.round(len * 1.1)).frames, T = model.templates.map(t => t.map(f => Float32Array.from(f)));
  const scores = T.map(t => spot(t, Q, 40, Math.min(Q.length, t.length * 2 + 40))).sort((a, b) => a.cost - b.cost);
  const best = scores[0], second = scores[1] || best;
  const cost = (best.cost + second.cost) / 2;                 // two templates must agree: fewer false wakes
  return { hit: cost <= model.threshold, cost: +cost.toFixed(3), threshold: model.threshold, endSec: (best.end * HOP) / RATE };
}
