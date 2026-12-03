// Nour companion: the floating monkey, the microphone (wake word "Nour"), the conversation loop,
// speaking with lip-sync, click-through on transparent pixels, drag to move.
import "./lib/nour-sprite.js";
import { NourVoice } from "./lib/nour-voice.js";
import { buildModel, detect } from "./name-spotter.js";

const nour = document.getElementById("nour"), bubble = document.getElementById("bubble");
const freeVoice = new NourVoice();
let settings = await window.nour.settings();
const atlas = await (await fetch("sprites/atlas.json")).json();
await nour.load(atlas, "sprites/");
nour.sleepAfter = 0;                                   // the app decides when Nour sleeps

let bubbleT = 0;
const say = (text, ms = 4000) => { bubble.textContent = text; bubble.classList.add("on"); clearTimeout(bubbleT); bubbleT = setTimeout(() => bubble.classList.remove("on"), ms); };
const log = m => window.nour.log(m);

// ------------------------------------------------------------------ microphone + voice activity detection
const RATE = 16000, BLOCK = 320;                       // 20 ms blocks at 16 kHz
let mode = "wake";                                     // wake | command | busy | off
let actx = null, stream = null, workletReady = false, micWarned = false;
let noise = 0.008, speaking = false, quiet = 0, seg = [], pre = [], segStart = 0, commandDeadline = 0;

async function startMic() {
  if (stream) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {                                          // say it once; the background retry stays silent
    if (!micWarned) { micWarned = true; say("I can't use the microphone yet. Allow it in System Settings → Privacy → Microphone (or press ⌥Space).", 6000); log("mic error " + e.message); }
    return;
  }
  micWarned = false;
  actx = new AudioContext({ sampleRate: RATE });
  const code = `class Tap extends AudioWorkletProcessor { constructor(){super();this.b=new Float32Array(${BLOCK});this.n=0}
    process(i){const c=i[0][0]; if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k]; if(this.n===${BLOCK}){this.port.postMessage(this.b.slice(0));this.n=0}}} return true}}
    registerProcessor("tap", Tap);`;
  await actx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const src = actx.createMediaStreamSource(stream), tap = new AudioWorkletNode(actx, "tap");
  tap.port.onmessage = e => onBlock(e.data);
  src.connect(tap); workletReady = true;
}
// If the microphone wasn't available at launch (macOS still asking for permission, no device yet), keep trying in the
// background: Nour must answer to his name without being clicked first.
let micRetry = 0;
setInterval(async () => { if (settings.listening !== false && mode !== "off" && !stream) { micRetry++; await startMic(); if (stream) { log(`microphone started (attempt ${micRetry})`); if (mode !== "busy") mode = "wake"; } } }, 4000);
navigator.mediaDevices?.addEventListener?.("devicechange", () => { if (!stream && settings.listening !== false) startMic(); });
function stopMic() { stream?.getTracks().forEach(t => t.stop()); stream = null; actx?.close(); actx = null; workletReady = false; }

function onBlock(b) {
  if (mode === "off" || mode === "busy") { pre = []; return; }
  let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i];
  const rms = Math.sqrt(s / b.length), loud = rms > Math.max(0.012, noise * 3.2);
  if (!speaking) {
    noise = noise * 0.97 + Math.min(rms, 0.05) * 0.03;
    pre.push(b); if (pre.length > 12) pre.shift();       // 240 ms pre-roll
    if (loud) { speaking = true; quiet = 0; seg = [...pre]; pre = []; segStart = performance.now(); }
    else if (mode === "command" && performance.now() > commandDeadline) { mode = "wake"; if (!followUp) { setState("idle"); say("Okay, call me when you need me.", 2500); } followUp = false; }
    return;
  }
  seg.push(b); quiet = loud ? 0 : quiet + 1;
  const maxBlocks = mode === "train" ? 150 : mode === "wake" ? 350 : 750;        // 7 s for "Nour, <request>" in one breath, 15 s for a request
  const endQuiet = mode === "wake" || mode === "train" ? 22 : 45;            // 0.45 s / 0.9 s of silence ends the phrase
  if (quiet >= endQuiet || seg.length >= maxBlocks) {
    speaking = false;
    const done = seg; seg = [];
    const voiced = done.length - quiet;                  // blocks with speech (minus the trailing silence)
    if ((mode === "wake" || mode === "train") && done.length >= maxBlocks) return;   // long talk (TV, conversation): not for Nour, don't spend CPU
    if (voiced >= 12) handleSpeech(concat(done.slice(0, done.length - Math.floor(quiet * 0.7))));
  }
}
function concat(blocks) { const out = new Float32Array(blocks.length * BLOCK); blocks.forEach((b, i) => out.set(b, i * BLOCK)); return out; }

// ------------------------------------------------------------------ speech → text
// speech recognition runs in a worker thread: the monkey keeps moving while Nour listens and thinks
const asrWorker = new Worker("lib/asr-worker.js", { type: "module" });
const asrPending = new Map(); let asrId = 0;
asrWorker.onmessage = ({ data }) => { const p = asrPending.get(data.id); if (!p) return; asrPending.delete(data.id); data.ok ? p.resolve(data.text ?? "") : p.reject(new Error(data.error)); };
asrWorker.onerror = e => log("speech worker error " + (e.message || e));
const asrCall = msg => new Promise((resolve, reject) => { const id = ++asrId; asrPending.set(id, { resolve, reject }); asrWorker.postMessage({ id, ...msg }, msg.samples ? [msg.samples.buffer] : []); });
async function local(samples, lang) { return asrCall({ type: "transcribe", samples, language: lang }); }
// The name as Whisper actually hears "Nour" (measured): nour / noor / nur / nor / nora, "Hey Lord", and
// "or open …" when the N is swallowed. Common words alone ("no", "now") never wake Nour.
const NAME = "(?:nour|noor|nur|nuur|nuri|noure|nor|nora|noura|nord)";
const LEAD = "(?:(?:hey|hi|ok|okay|yo|salut|wake up|r[eé]veille[- ]toi)[\\s,!.]+)?";
const WAKE_RE = new RegExp(`^\\W*${LEAD}${NAME}\\b[\\s,.!?-]*`, "i");
const HEY_RE = /^\W*(?:hey|ok|okay),?\s+(?:lord|noah|nah|now)\b[\s,.!?-]*/i;
const OR_CMD_RE = /^\W*or,?\s+(?=(?:open|ouvre|play|call|appelle|what|tell|set|check|send|show|search|cherche|mets|dis)\b)/i;
export function wakeMatch(text) {
  const t = String(text || "").trim();
  const m = t.match(WAKE_RE) || t.match(HEY_RE) || t.match(OR_CMD_RE);
  return m ? { rest: t.slice(m[0].length).trim() } : null;
}

let processing = false, followUp = false;
// ------------------------------------------------------------------ learning the user's own "Nour" (sound fingerprints)
const TRAIN_N = 5; let trainSet = [], trainT = 0;
function startTraining() {
  if (!stream) { say("I need the microphone first: allow it in System Settings → Privacy → Microphone.", 6000); return; }
  stopTravel(); mode = "train"; trainSet = []; nour.wake(); setState("listening");
  say(`Teach me my name 🎙  Say “Nour” the way you call me, then pause. (1/${TRAIN_N})`, 20000);
  clearTimeout(trainT); trainT = setTimeout(() => { if (mode === "train") { mode = "wake"; setState("idle"); say("No problem, we'll do it later (menu bar → Teach Nour my voice).", 5000); } }, 90000);
}
async function trainSample(samples) {
  const sec = samples.length / 16000;
  if (sec > 1.8) { say(`Just the name, nothing else 🙂 (${trainSet.length + 1}/${TRAIN_N})`, 20000); return; }
  trainSet.push(samples); setState("smiling");
  if (trainSet.length < TRAIN_N) { say(`Got it! Again… (${trainSet.length + 1}/${TRAIN_N})`, 20000); return; }
  clearTimeout(trainT); mode = "wake";
  const model = buildModel(trainSet);
  if (!model) { say("Hmm, those didn't sound alike. Let's try again in a quiet moment (menu bar → Teach Nour my voice).", 7000); setState("confused"); return; }
  settings.voiceName = model; await window.nour.saveSettings({ voiceName: model });
  log(`voice model saved: ${model.templates.length} samples, threshold ${model.threshold} (typical ${model.typical})`);
  setState("celebrating"); mode = "busy"; await speak("Perfect, I know your voice now. Just call me!"); mode = "wake";
}
const JUNK_LEAD = /^\W*(?:(?:and|uh|oh|ah|um|no|nor|or|lord|now|new|nur|nour|noor|hey|ok|okay)\b[\s,.!?-]*)+/i;
async function handleSpeech(samples) {
  if (processing) return;
  processing = true;
  try {
    if (mode === "train") return await trainSample(samples);
    if (mode === "wake" && settings.voiceName?.templates) {
      const d = detect(settings.voiceName, samples);
      log(`name check: ${d.hit ? "MATCH" : "no"} (score ${d.cost} / limit ${d.threshold})`);
      if (d.hit) {
        const tail = samples.subarray(Math.min(samples.length, Math.round((d.endSec + 0.05) * 16000)));
        let rms = 0; for (let i = 0; i < tail.length; i++) rms += tail[i] * tail[i]; rms = Math.sqrt(rms / Math.max(1, tail.length));
        if (tail.length > 0.45 * 16000 && rms > 0.01) {                    // "Nour, open Safari" in one breath
          const text = (await local(tail)).replace(JUNK_LEAD, "").trim();
          log("heard after the name: " + text);
          if (text.length >= 2) return await converse(text);
        }
        return wakeUp();
      }
    }
    if (mode === "wake") {
      const text = await local(samples);
      log("heard (wake mode): " + text);
      window.nour.heard?.(text);
      const m = wakeMatch(text);
      if (!m) { const l = LOOSE_NAME.exec(String(text).trim()); if (l && parseLocal(l[1])) await localCommand(l[1]); return; }
      const rest = m.rest.replace(/^[\s,.!?-]+/, "");
      if (rest.length >= 2) return await converse(rest);                                // "Nour jump", "Nour, open WhatsApp" in one breath
      return wakeUp();
    }
    if (mode === "command") {
      mode = "busy"; setState("thinking");
      let text = null;
      if (settings.hasOpenAI) text = await window.nour.transcribe(wav(samples).buffer);
      if (!text) text = await local(samples);
      log("request: " + text);
      if (!text || text.length < 2) { mode = "wake"; setState("idle"); return; }
      await converse(text);
    }
  } catch (e) { log("speech error " + e.message); mode = "wake"; setState("idle"); }
  finally { processing = false; }
}

// ------------------------------------------------------------------ conversation
function setState(s) { if (nour.state !== s) nour.state = s; }
function chime() {
  try { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(880, c.currentTime); o.frequency.exponentialRampToValueAtTime(1320, c.currentTime + 0.12);
    g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.18, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.25);
    o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.3); setTimeout(() => c.close(), 500); } catch { /* no sound */ }
}
async function wakeUp() {
  if (!stream) await startMic();
  nour.wake(); chime(); setState("listening"); say("Listening…", 2500);
  mode = "command"; speaking = false; seg = []; commandDeadline = performance.now() + 7000;
}

// ------------------------------------------------------------------ moving across the desktop
// Nour travels in small hops. The window only moves while the feet are in the air (HOP window of the hop clip),
// so the feet never slide on the desktop; each landing lines up exactly with where the window stops.
const HOP = [0.22, 0.66], ease = k => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
let travel = null;
function walkTo(targetX, leap = 0.9) {
  stopTravel();
  return window.nour.geometry().then(g => new Promise(resolve => {
    if (!g) return resolve(false);
    const wa = g.workArea, x0 = g.bounds.x, to = Math.round(Math.max(wa.x, Math.min(wa.x + wa.width - g.bounds.width, targetX)));
    if (Math.abs(to - x0) < 6) return resolve(true);
    const dir = to > x0 ? 1 : -1, clip = dir > 0 ? "hopR.loop" : "hopL.loop";
    travel = { to, dir, clip, x: x0, y: g.bounds.y, hop: Math.max(40, Math.round(g.mw * leap)), from: x0, dest: x0, lastT: -1, started: false, last: false, resolve };
    nour.wake(); setState(dir > 0 ? "hopR" : "hopL");
  }));
}
function stopTravel(arrived = false) {
  if (!travel) return;
  const t = travel; travel = null;
  if (/^hop/.test(nour.state)) setState("idle");
  t.resolve(arrived);
}
(function travelTick() {
  requestAnimationFrame(travelTick);
  const t = travel; if (!t) return;
  const p = nour.progress;
  if (p.id !== t.clip) { if (t.started && t.last) stopTravel(true); return; }   // still taking off, or landed for good
  if (!t.started || p.t < t.lastT) {                                            // a new hop begins: plan where it lands
    t.started = true; t.from = t.x;
    const left = Math.abs(t.to - t.x); t.dest = t.x + t.dir * Math.min(t.hop, left);
    if (Math.abs(t.to - t.dest) < 2) { t.last = true; setState("idle"); }        // this is the last hop: idle comes after it
  }
  t.lastT = p.t;
  const k = Math.max(0, Math.min(1, (p.t - HOP[0]) / (HOP[1] - HOP[0]))), x = Math.round(t.from + (t.dest - t.from) * ease(k));
  if (x !== t.x) { t.x = x; window.nour.move(x, t.y); }
})();
// opening an app: hop over to its Dock icon (longer leaps), tap it — the main process launches the app on the tap —
// then react once the launch is verified and hop back home
const until = (cond, ms) => new Promise(r => { const t0 = performance.now(); (function f() { if (cond() || performance.now() - t0 > ms) r(); else requestAnimationFrame(f); })(); });
window.nour.onGotoApp(async ({ id, name, icon }) => {
  try {
    nour.wake(); say(`Opening ${name}…`, 3000);
    const g = await window.nour.geometry();
    const dockBelow = icon && g && icon.y >= g.workArea.y + g.workArea.height - 4;      // Dock at the bottom, icon under his feet
    if (dockBelow) { awayForApp = true; await walkTo(icon.x + icon.w / 2 - g.bounds.width / 2, 1.8); }
    setState("tapping");
    await until(() => nour.progress.id === "tapping.loop" && nour.progress.t > 0.38, 4000);   // the moment the finger lands
  } finally { window.nour.tapped(id); }
});
window.nour.onAppOpened(async ({ name, ok }) => {
  await until(() => nour.state !== "tapping", 2500);
  holdReaction = performance.now() + 1800;
  setState(ok ? "success" : "confused");
});
let awayForApp = false;
async function backHomeAfterApp() {
  if (!awayForApp) return; awayForApp = false;                // hop back home once he has told you, after the celebration
  await until(() => !/^(tapping|success|confused)$/.test(nour.state), 5000);
  await new Promise(r => setTimeout(r, 600));
  const g = await window.nour.geometry(); if (g && Math.abs(g.bounds.x - g.home.x) > 8 && !travel) walkTo(g.home.x, 1.8);
}
async function goHome() { const g = await window.nour.geometry(); if (g) return walkTo(g.home.x); }
async function goEdge(side) { const g = await window.nour.geometry(); if (g) return walkTo(side < 0 ? g.workArea.x : g.workArea.x + g.workArea.width - g.bounds.width); }
// spoken movement commands, handled locally (instant, no Claude call), English and French
// ------------------------------------------------------------------ "Nour, jump!": animations and moves on command
// Short orders are handled here, instantly and without Claude (EN + FR). Longer requests go to Claude, which has the
// same abilities as tools ("animate", "move_on_screen").
async function goMiddle() { const g = await window.nour.geometry(); if (g) return walkTo(g.workArea.x + (g.workArea.width - g.bounds.width) / 2); }
const MOVE_TO = { left: () => goEdge(-1), right: () => goEdge(1), middle: () => goMiddle(), home: () => goHome() };
const HOLD = { dancing: 5000, thinking: 4000, running: 4000, walking: 4000, working: 5000, waiting: 5000, carrying: 6000, sad: 4000, angry: 4000, confused: 4000, listening: 4000, speaking: 3000, translating: 4000 };
const ACTIONS = ["jumping", "dancing", "waving", "laughing", "smiling", "blinking", "celebrating", "thinking", "sleeping", "waking", "looking", "pointing", "surprised", "sad", "angry",
  "confused", "greeting", "landing", "tapping", "carrying", "working", "waiting", "running", "walking", "success", "error"];
let holdT = 0;
function perform(state) {
  if (!ACTIONS.includes(state)) return false;
  stopTravel(); nour.wake(); clearTimeout(holdT);
  nour.again(state);                                                          // asked twice: does it twice
  if (HOLD[state]) holdT = setTimeout(() => { if (nour.state === state) setState("idle"); }, HOLD[state]);
  return true;
}
// any unexpected error is written to Nour's log with where it happened (helps fixing things on the user's Mac)
window.addEventListener("error", e => window.nour.log(`page error: ${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", e => window.nour.log(`unhandled: ${e.reason?.stack || e.reason}`));
window.nour.onAnimate(({ kind, name }) => { if (kind === "move") MOVE_TO[name]?.(); else perform(name); });
const ACT_WORDS = [
  [/^(jump|saute|sautes|hop)$/, "jumping"], [/^(dance|danse|danses|dance for me|do a dance|fais une danse)$/, "dancing"],
  [/^(wave|salue|say hi|dis bonjour|coucou|wave at me|fais coucou)$/, "waving"], [/^(laugh|rigole|ris|lol|haha)$/, "laughing"],
  [/^(smile|souris|smile for me)$/, "smiling"], [/^(blink|cligne des yeux|show (me )?your eyes|montre (moi )?tes yeux|take off your (sun)?glasses|enl[eè]ve tes lunettes)$/, "blinking"],
  [/^(celebrate|f[eê]te|party|let'?s celebrate)$/, "celebrating"], [/^(think|r[eé]fl[eé]chis)$/, "thinking"], [/^(sleep|go to sleep|dors|fais dodo|va dormir)$/, "sleeping"],
  [/^(wake up|r[eé]veille(-| )toi)$/, "waking"], [/^(look around|regarde autour( de toi)?)$/, "looking"], [/^(point|montre|point at something)$/, "pointing"],
  [/^(be surprised|act surprised|surprise)$/, "surprised"], [/^(be sad|cry|pleure|sois triste)$/, "sad"], [/^(be angry|get angry|f[aâ]che(-| )toi)$/, "angry"],
  [/^(be confused|act confused)$/, "confused"], [/^(greet me|say hello|hello|bonjour|salut)$/, "greeting"], [/^(land)$/, "landing"], [/^(tap|tape)$/, "tapping"],
  [/^(carry|hold|porte|tiens)( (your|ton|ta) (mug|cup|coffee|tasse))?$/, "carrying"], [/^(work|travaille|get to work|au travail)$/, "working"],
  [/^(wait|attends)$/, "waiting"], [/^(run|cours)$/, "running"], [/^(walk|marche)$/, "walking"], [/^(victory|do a victory|success)$/, "success"],
];
const MOVE_WORDS = [
  [/^(go|move|walk|hop|run|va|vas|marche|cours|saute)( to the| on the| à| a)? ?(left|gauche)$/, "left", "On my way left."],
  [/^(go|move|walk|hop|run|va|vas|marche|cours|saute)( to the| on the| à| a)? ?(right|droite)$/, "right", "Heading right."],
  [/^(go|move|walk|hop|va|vas|marche)( to the| au| in the)? ?(middle|center|centre|milieu)$/, "middle", "To the middle!"],
  [/^(come (back|here)|go (back )?home|go back|back to your (place|spot)|reviens|viens ici|retourne( à ta place)?)$/, "home", "Coming back."],
];
const CANT = /^(sit( down)?|assieds(-| )toi|turn( around)?|tourne(-| )toi|stand up|l[eè]ve(-| )toi|fly|vole|swim|nage|backflip|do a flip)$/;
/** what a short spoken order means, without doing it: {move} | {act} | {cant} | null */
function parseLocal(text) {
  let t = String(text || "").toLowerCase().replace(/[!?.,;:"“”]/g, " ").replace(/\s+/g, " ").trim();
  for (let k = 0; k < 3; k++) t = t.replace(/^(hey |ok |okay |hé |eh )?(nour|noor|nur)\b ?/, "").replace(/^(please|can you|could you|would you|will you|peux(-| )tu|tu peux|stp|s'il te pla[iî]t) /, "").trim();
  t = t.replace(/ (please|now|for me|stp|s'il te pla[iî]t|maintenant)$/, "").trim();
  if (!t || t.split(" ").length > 6) return null;
  for (const [re, where, line] of MOVE_WORDS) if (re.test(t)) return { move: where, line };
  for (const [re, state] of ACT_WORDS) if (re.test(t)) return { act: state };
  if (CANT.test(t)) return { cant: true };
  return null;
}
/** a short spoken order → handled here; returns true if it was one */
async function localCommand(text) {
  const c = parseLocal(text); if (!c) return false;
  if (c.move) { mode = "wake"; say(c.line, 2000); await MOVE_TO[c.move](); return true; }
  if (c.act) { mode = "wake"; perform(c.act); return true; }
  mode = "busy"; await speak("I can't do that one yet: I need a side drawing of me first. Want me to jump instead?"); mode = "wake"; setState("confused"); return true;
}
// The speech model often hears a quick "Nour" as "or", "Lord", "nor", "no", "uh"… When what follows is one of his
// short orders ("…jump", "…dance", "…walk left"), that's clearly for Nour: accept it.
const LOOSE_NAME = /^\W*(?:hey |ok |okay )?(?:or|lord|nor|noah|no|now|new|nu|uh|oh|nora|norah)[\s,.!?-]+(.+)$/i;


async function converse(text) {
  followUp = false;
  if (await localCommand(text)) return;
  taskSteps = [];
  mode = "busy"; stopTravel(); nour.wake(); setState("thinking"); say("“" + text + "”", 6000);
  if (/^\W*(stop|stop it|be quiet|shut up|tais-toi|arr[eê]te)\W*$/i.test(text)) { stopSpeaking(); stopTravel(); window.nour.stopTasks(); mode = "wake"; setState("idle"); return; }
  if (/^\W*(go to sleep|sleep|dors|va dormir)\W*$/i.test(text)) { setState("sleeping"); mode = "wake"; return; }
  const res = await window.nour.ask(text);
  if (res.error) setState("error");
  await speak(res.reply);
  const steps = taskSteps.length; endTask(res);
  if (!res.error && (steps >= 2 || /\b(opened|done|set to|c'est fait|ouvert|created|sent|saved)\b/i.test(res.reply))) setState(steps >= 2 ? "celebrating" : "success");
  mode = "wake";
  setTimeout(() => { if (nour.state !== "sleeping" && !/^(success|error|celebrating)$/.test(nour.state)) setState("idle"); }, 300);
  backHomeAfterApp();
  // hands-free follow-up: keep listening for a few seconds without the wake word ("…and also remind me at 7")
  if (settings.followUp !== false && stream && !res.error) { mode = "command"; followUp = true; commandDeadline = performance.now() + 6000; }
}

// ------------------------------------------------------------------ speaking (realistic voice if available, free voice otherwise)
let playing = null;
function stopSpeaking() { try { playing?.stop(); } catch { /* already stopped */ } playing = null; freeVoice.stop(); }
async function speak(text) {
  if (!text) return;
  say(text, Math.min(14000, 2500 + text.length * 60));
  let mp3 = null;
  if (settings.hasEleven || settings.hasOpenAI) { try { mp3 = await window.nour.speech(text); } catch { mp3 = null; } }
  if (mp3) {
    const ctx = new AudioContext(), buf = await ctx.decodeAudioData(mp3.buffer ? mp3.buffer.slice(mp3.byteOffset, mp3.byteOffset + mp3.byteLength) : mp3);
    const src = ctx.createBufferSource(), an = ctx.createAnalyser(); an.fftSize = 512; src.buffer = buf; src.connect(an); an.connect(ctx.destination);
    const data = new Float32Array(an.fftSize); let raf = 0;
    setState(/\?\s*$/.test(text) ? "speaking_q" : "speaking");
    const pump = () => { an.getFloatTimeDomainData(data); let s = 0; for (const v of data) s += v * v; nour.loudness = Math.min(1, Math.sqrt(s / data.length) * 5.5); raf = requestAnimationFrame(pump); };
    pump(); playing = src;
    await new Promise(res => { src.onended = res; src.start(); });
    cancelAnimationFrame(raf); playing = null; ctx.close();
  } else {
    await nour.say(text, freeVoice);
  }
}

// ------------------------------------------------------------------ click-through, click to talk, drag to move
const canvas = nour.shadowRoot.querySelector("canvas");
let ignoring = true, down = null, dragging = false;
// Hit test against the monkey's silhouette (head circle + body), computed with no pixel readback:
// reading canvas pixels on every mouse move forces a GPU sync and makes the animation stutter.
function opaqueAt(x, y) {
  const r = canvas.getBoundingClientRect(); if (x < r.left || y < r.top || x > r.right || y > r.bottom) return false;
  const u = (x - r.left) / r.width, v = (y - r.top) / r.height;
  const head = ((u - 0.5) / 0.40) ** 2 + ((v - 0.34) / 0.25) ** 2 <= 1;          // head + ears
  const body = u > 0.22 && u < 0.86 && v > 0.52 && v < 0.98;                      // T-shirt, arms, legs, tail
  return head || body;
}
window.addEventListener("mousemove", e => {
  if (down) { if (!dragging && Math.hypot(e.screenX - down.x, e.screenY - down.y) > 4) { dragging = true; stopTravel(); window.nour.dragStart(); } return; }
  const solid = opaqueAt(e.clientX, e.clientY);
  if (solid === ignoring) { ignoring = !solid; window.nour.setIgnoreMouse(ignoring); }
});
window.addEventListener("mousedown", e => { if (e.button === 0) { down = { x: e.screenX, y: e.screenY }; dragging = false; } });
window.addEventListener("mouseup", () => {
  if (!down) return;
  const wasDrag = dragging; down = null; dragging = false;
  if (wasDrag) { window.nour.dragEnd(); if (nour.state === "idle") setState("landing"); return; }   // dropped: lands with a squash
  if (playing || nour.state.startsWith("speaking")) { stopSpeaking(); return; }
  wakeUp();
});

// ------------------------------------------------------------------ menu-bar commands, life
// ------------------------------------------------------------------ live task card + animations while Nour works (Dexter-style)
// The brain reports every tool step; Nour acts it out (typing on his laptop, carrying files, thinking, dancing to music)
// and the bubble shows a short checklist of what he's doing.
const TOOL_LOOK = [
  [/^(email_|imessage_|whatsapp_|chat_app|contacts|web_page|web_download|youtube|create_document|study_pack|erp_|lms_(deadlines|courses|course_files)|type_text|press_keys|click_|clipboard|notifications|daily_briefing|routine)/, "working"],
  [/^(move_file|copy_file|organize_folder|move_to_trash|lms_download|email_save|create_folder|find_duplicates)/, "carrying"],
  [/^(read_document|read_window|recall|find_files|email_read|list_|event_find|calendar_conflicts|weather|describe_screen|get_selected)/, "thinking"],
  [/^(spotify|apple_music)/, "dancing"],
  [/^(create_reminder|create_event|create_recurring|change_reminder|event_|set_timer|task_|remember)/, "working"],
  [/^call$/, "waiting"],
];
const TOOL_LABEL = [[/^email_send|^imessage_send|^whatsapp_send|^chat_app_send/, "✉️ Sending"], [/^email_|^imessage_|^whatsapp_|^chat_app/, "📬 Messages"], [/^web_|^youtube|^open_website/, "🌐 Browsing"],
  [/^study_pack|^create_document/, "📄 Writing"], [/^read_document|^find_files/, "📚 Reading"], [/^lms_/, "🎓 LMS"], [/^erp_/, "📦 OpenERP"], [/^create_reminder|^create_event|^create_recurring|^event_|^list_/, "🗓 Calendar"],
  [/^move_|^copy_|^organize|^create_folder|^find_dup/, "🗂 Files"], [/^spotify|^apple_music/, "🎵 Music"], [/^open_app|^quit_app|^switch_to_app/, "🖥 Apps"], [/^remember|^recall|^task_/, "🧠 Memory"],
  [/^call$/, "📞 Calling"], [/^daily_briefing/, "☀️ Briefing"], [/^routine/, "⚡ Routine"]];
let taskSteps = [], taskT = 0;
const labelOf = t => (TOOL_LABEL.find(([re]) => re.test(t)) || [0, "⚙️ " + t.replace(/_/g, " ")])[1];
function showTask() { if (!taskSteps.length) return; say(taskSteps.slice(-3).map(x => `${x.done ? (x.ok ? "✓" : "✗") : "…"} ${x.label}`).join("   "), 15000); }
function onToolEvent(e) {
  if (!e.done) {
    const last = taskSteps.at(-1);
    if (!last || last.label !== labelOf(e.tool) || last.done) taskSteps.push({ label: labelOf(e.tool), done: false });
    const look = (TOOL_LOOK.find(([re]) => re.test(e.tool)) || [0, null])[1];
    if (look && !/^(open_app|animate|move_on_screen)$/.test(e.tool)) { clearTimeout(holdT); setState(look); }
  } else { const last = taskSteps.at(-1); if (last) { last.done = true; last.ok = e.ok !== false; } }
  showTask();
}
function endTask() { clearTimeout(taskT); if (taskSteps.length >= 2) showTask(); taskT = setTimeout(() => (taskSteps = []), 500); }
let holdReaction = 0;          // a reaction (success after opening an app) isn't cut off by the brain's next "thinking"
window.nour.onState(s => {
  if (s && typeof s === "object") return onToolEvent(s);
  if (performance.now() < holdReaction && /^(thinking|working)$/.test(s)) return;
  if (s === "working" && taskSteps.length) return;          // the tool's own animation is already playing
  setState(s);
});
window.nour.onTimer(async what => { nour.wake(); setState("surprised"); say("⏰ " + what, 8000); if (mode !== "busy") { const m = mode; mode = "busy"; await speak(`Time's up: ${what}.`); mode = m; } });
window.nour.onSecretary(async text => { if (mode === "busy") return; nour.wake(); setState("waving"); say("📬 " + text, 9000); if (mode === "wake") { mode = "busy"; await speak(text); mode = "wake"; } });
window.nour.onLayout(l => { document.documentElement.style.setProperty("--mw", l.mw + "px"); });
window.nour.geometry().then(g => g && document.documentElement.style.setProperty("--mw", g.mw + "px"));   // size at start-up
window.nour.onCommand(async c => {
  if (c === "listen") wakeUp();
  if (c === "mic-on") { settings.listening = true; await startMic(); mode = "wake"; say("I'm listening for “Nour”.", 2500); }
  if (c === "mic-off") { settings.listening = false; stopMic(); mode = "off"; say("Microphone off.", 2500); }
  if (c === "settings-changed") settings = await window.nour.settings();
  if (c === "home") goHome();
  if (c === "train-name") startTraining();
  if (c === "briefing" && mode !== "busy") converse("Give me my daily briefing.");
  if (c === "stop") { window.nour.stopTasks(); stopSpeaking(); stopTravel(); if (mode !== "off") mode = "wake"; setState("idle"); say("Stopped.", 1500); }
  if (c === "test-voice") { settings = await window.nour.settings(); mode = "busy"; await speak("Hey, it's Nour. Ready when you are."); mode = "wake"; setState("idle"); }
});
// small things on its own while nothing happens; dozes off after a long quiet time
let lastActive = performance.now();
nour.addEventListener("statechange", e => { if (e.detail.state !== "idle" && e.detail.state !== "sleeping") lastActive = performance.now(); });
setInterval(() => {
  const idleFor = performance.now() - lastActive;
  if (nour.state === "idle" && mode === "wake" && idleFor > 10 * 60 * 1000) setState("sleeping");
  else if (nour.state === "idle" && mode === "wake" && !travel && settings.wander !== false && Math.random() < 0.45) wander();
  else if (nour.state === "idle" && mode === "wake" && !travel && Math.random() < 0.25) { const f = ["waving", "dancing", "waiting", "jumping", "looking", "blinking", "smiling"][Math.floor(Math.random() * 7)]; setState(f); setTimeout(() => nour.state === f && setState("idle"), 3500); }
}, 30000);
// a little walk on its own: hop somewhere nearby, look around, sometimes go back home later
let awayFromHome = false;
async function wander() {
  const g = await window.nour.geometry(); if (!g) return;
  if (awayFromHome && Math.random() < 0.5) { awayFromHome = false; await goHome(); return; }
  const wa = g.workArea, span = wa.width - g.bounds.width, cur = g.bounds.x - wa.x;
  let to = cur + (Math.random() < 0.5 ? -1 : 1) * span * (0.12 + Math.random() * 0.25);
  if (to < 0 || to > span) to = cur - (to - cur);                     // bounce off the screen edge
  const ok = await walkTo(wa.x + to); awayFromHome = true;
  if (ok && Math.random() < 0.6 && nour.state === "idle") setState("looking");
}

// ------------------------------------------------------------------ start
function wav(samples) {   // 16-bit PCM WAV for the transcription API
  const b = new ArrayBuffer(44 + samples.length * 2), v = new DataView(b), w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Uint8Array(b);
}
if (settings.listening) { await startMic(); mode = "wake"; } else mode = "off";
asrCall({ type: "load" }).then(() => log("speech model ready")).catch(e => log("speech model error " + e.message));
nour.state = "landing";                                   // drops onto the desktop, then says hello
setTimeout(() => { if (nour.state === "idle" || nour.state === "landing") nour.state = "greeting"; }, 1250);
// first time: learn how the user says "Nour" (the offline speech model can't reliably hear such a short name)
setTimeout(async () => { if (settings.listening !== false && !settings.voiceName && !settings.voicePromptShown && stream) { await window.nour.saveSettings({ voicePromptShown: true }); settings.voicePromptShown = true; startTraining(); } }, 9000);
say(settings.hasClaude ? "Hey! Say “Nour” when you need me." : "Hi! Add your Claude key in Settings (menu bar) so I can think.", 5000);
window.__nourTest = { parseLocal, asr: (s, l) => local(s, l), localCommand, perform, walkTo, goHome, get travel() { return travel; }, handleSpeech: s => handleSpeech(s), converse, wakeMatch, get mode() { return mode; }, set mode(m) { mode = m; } };   // diagnostics
