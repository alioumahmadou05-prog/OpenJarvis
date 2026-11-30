// Nour's brain: Claude (Anthropic SDK) with a few Mac "hands", a strict spending cap,
// and optional OpenAI voice (speech-to-text and a realistic text-to-speech voice).
const Anthropic = require("@anthropic-ai/sdk").default;
const { app, shell } = require("electron");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { getSecret, getSettings } = require("./secrets");
const mac = require("./mac");

const MODEL = "claude-haiku-5-5";
// USD per million tokens for claude-haiku-5-5 (Anthropic pricing table, Nov 2026; prompts up to 100K tokens).
// Kept here so they are easy to update if Anthropic changes its prices.
const PRICE = { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01 };
const MAX_STEPS = 10;         // tool steps per request (multi-step tasks; still protects the budget)
const HISTORY_TURNS = 8;

// ------------------------------------------------------------------ budget
const budgetFile = () => path.join(app.getPath("userData"), "nour-budget.json");
function budget() {
  try { return JSON.parse(fs.readFileSync(budgetFile(), "utf8")); } catch { return { spent: 0, requests: 0 }; }
}
function addCost(usage) {
  const b = budget();
  const cost = ((usage.input_tokens || 0) * PRICE.input + (usage.output_tokens || 0) * PRICE.output +
    (usage.cache_creation_input_tokens || 0) * PRICE.cacheWrite + (usage.cache_read_input_tokens || 0) * PRICE.cacheRead) / 1e6;
  b.spent = +(b.spent + cost).toFixed(6); b.requests += 1;
  fs.mkdirSync(path.dirname(budgetFile()), { recursive: true });
  fs.writeFileSync(budgetFile(), JSON.stringify(b));
  return b;
}

// ------------------------------------------------------------------ Mac hands
const run = (cmd, args, timeout = 8000) => new Promise(res => execFile(cmd, args, { timeout }, (err, out, errOut) => res({ ok: !err, out: (out || "").trim(), err: (errOut || err?.message || "").trim() })));

const BASE_TOOLS = [
  { name: "describe_screen", description: "Take a screenshot of the user's screen and look at it (asks the user first). Use when they ask what's on screen or to explain an error they see.",
    input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "open_website", description: "Open a web page in the user's default browser.",
    input_schema: { type: "object", properties: { url: { type: "string", description: "Full http(s) URL" } }, required: ["url"], additionalProperties: false } },
  { name: "set_volume", description: "Set the Mac's output volume.",
    input_schema: { type: "object", properties: { percent: { type: "integer", minimum: 0, maximum: 100 } }, required: ["percent"], additionalProperties: false } },
  { name: "mac_status", description: "Get the current date and time, battery level and free disk space of the user's Mac.",
    input_schema: { type: "object", properties: {}, additionalProperties: false } },
];
const TOOLS = [...BASE_TOOLS, ...mac.schemas()];

async function runTool(name, input) {
  const m = await mac.runTool(name, input);
  if (m !== null) return m;
  try {
    if (name === "describe_screen") {
      const { dialog } = require("electron");
      const ok = (await dialog.showMessageBox({ type: "question", buttons: ["Allow", "Cancel"], defaultId: 1, cancelId: 1, title: "Nour",
        message: "Let Nour look at your screen?", detail: "A screenshot is sent to Claude (Anthropic) to describe it. It is not saved." })).response === 0;
      if (!ok) return "The user declined the screenshot.";
      const shot = await mac.screenshot();
      if (!shot.file) return shot.text;
      const data = fs.readFileSync(shot.file).toString("base64"); fs.rmSync(shot.file, { force: true });
      return [{ type: "image", source: { type: "base64", media_type: "image/png", data } }, { type: "text", text: "This is the user's screen right now." }];
    }
    if (name === "open_website") {
      const url = String(input.url || "");
      if (!/^https?:\/\//i.test(url)) return "Only http(s) web addresses can be opened.";
      await shell.openExternal(url); return `Opened ${url}.`;
    }
    if (name === "set_volume") {
      const p = Math.max(0, Math.min(100, Math.round(Number(input.percent))));
      const r = await run("osascript", ["-e", `set volume output volume ${p}`]);
      return r.ok ? `Volume set to ${p}%.` : `Could not change the volume: ${r.err}`;
    }
    if (name === "mac_status") {
      const batt = await run("pmset", ["-g", "batt"]);
      const disk = fs.statfsSync ? fs.statfsSync(os.homedir()) : null;
      const free = disk ? `${((disk.bavail * disk.bsize) / 1e9).toFixed(1)} GB free` : "unknown";
      return `Now: ${new Date().toString()}\nBattery: ${batt.ok ? batt.out.split("\n").slice(1).join(" ").trim() : "unknown"}\nDisk: ${free}`;
    }
    return `Unknown tool ${name}.`;
  } catch (e) { return `Error: ${e.message}`; }
}

// ------------------------------------------------------------------ Claude
const SYSTEM = () => `You are Nour, the user's personal AI assistant living on their Mac as an animated monkey.
Voice & personality: a young man in his late teens: relaxed, confident, charismatic, intelligent, playful and subtly funny. Talk like a sharp friend, not a butler.
Your replies are spoken aloud: keep them short and natural (one to three sentences), no markdown, no lists, no emojis.
Reply in the language the user speaks (English or French, natural everyday French with "tu"); never mix languages.
Now it is ${new Date().toLocaleString("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}, time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}. Give tools local times as YYYY-MM-DDTHH:MM.
You act on the user's Mac only through your tools. For multi-step requests, do the steps one by one, then give one short summary.
Only say something was done if the tool result says so; if a tool says "couldn't" or asks for a permission, tell the user exactly that. If a date or time is ambiguous (e.g. "Friday" when it could be this week or next), ask before creating the event.
Alarms ("wake me up at 6") are reminders with an alert, not Clock-app alarms; say so the first time. Deleting means moving to the Trash, and the user is asked to confirm in a dialog.
Not available yet (say "coming soon" if asked): WhatsApp, email, notifications summary, calls, the LMS, OpenERP, clicking or typing inside other apps.
Never invent facts. The user's name: ${getSettings().userName || "unknown"}.`;

let history = [];

async function ask(text, onState = () => {}) {
  const key = getSecret("anthropic");
  if (!key) return { reply: "I need my brain first: open Settings from the menu bar and add your Claude API key.", needsKey: true };
  const cap = getSettings().budgetCap || 5;
  const b0 = budget();
  if (b0.spent >= cap) return { reply: `My budget of ${cap} dollars is used up, so I've stopped using Claude to protect your money.`, budget: b0 };

  mac.resume();
  const client = new Anthropic({ apiKey: key });
  const messages = [...history, { role: "user", content: text }];
  let reply = "", b = b0;
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (budget().spent >= cap) { reply = "I've just reached the spending limit, so I'm stopping here."; break; }
      const response = await client.messages.create({
        model: MODEL, max_tokens: 2048, system: SYSTEM(), tools: TOOLS,
        output_config: { effort: "low" },      // quick spoken replies
        messages,
      });
      b = addCost(response.usage || {});
      if (response.stop_reason === "refusal") { reply = "Sorry, I can't help with that one."; break; }
      if (response.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: response.content }); continue; }
      const toolUses = response.content.filter(c => c.type === "tool_use");
      if (response.stop_reason === "tool_use" && toolUses.length) {
        messages.push({ role: "assistant", content: response.content });
        onState("working");
        const results = [];
        for (const t of toolUses) { const out = await runTool(t.name, t.input || {}); onState("thinking"); results.push({ type: "tool_result", tool_use_id: t.id, content: out }); }
        messages.push({ role: "user", content: results });
        onState("thinking");
        continue;
      }
      reply = response.content.filter(c => c.type === "text").map(c => c.text).join(" ").trim();
      break;
    }
  } catch (e) {
    const status = e?.status;
    reply = status === 401 ? "My Claude key doesn't work. Check it in Settings."
      : status === 429 ? "Claude is busy right now. Try again in a moment."
      : status === 400 && /credit|balance|billing/i.test(String(e?.message)) ? "Your Claude account has no credit left."
      : "I couldn't reach my brain. Check your internet connection.";
    return { reply, error: true, budget: b };
  }
  if (!reply) reply = "Done.";
  history = [...history, { role: "user", content: text }, { role: "assistant", content: reply }].slice(-HISTORY_TURNS * 2);
  return { reply, budget: b };
}

// ------------------------------------------------------------------ ElevenLabs voice (preferred when a key is set)
// API (docs, Nov 2026): POST {base}/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128, header xi-api-key,
// body { text, model_id, voice_settings }; voices: GET {base}/v2/voices.
const EL_BASE = () => (!app.isPackaged && process.env.NOUR_DEV_ELEVENLABS_BASE) || "https://api.elevenlabs.io";
const EL_MODELS = ["eleven_v4", "eleven_multilingual_v2", "eleven_flash_v2_5"];    // most realistic → fastest
async function elevenVoices() {
  const key = getSecret("elevenlabs"); if (!key) return [];
  const r = await fetch(`${EL_BASE()}/v2/voices?page_size=100`, { headers: { "xi-api-key": key } });
  if (!r.ok) throw new Error(`ElevenLabs voices error ${r.status}`);
  const j = await r.json();
  return (j.voices || []).map(v => ({ id: v.voice_id, name: v.name, labels: v.labels || {}, category: v.category || "" }));
}
/** A young male voice is Nour's default identity. */
function pickVoice(voices) {
  const score = v => { const l = v.labels || {}, txt = `${l.description || ""} ${l.descriptive || ""} ${l.use_case || ""} ${v.name}`.toLowerCase();
    return (l.gender === "male" ? 4 : 0) + (l.age === "young" ? 3 : l.age === "middle_aged" || l.age === "middle aged" ? 1 : 0) +
      (/conversation|casual|chill|friendly|warm/.test(txt) ? 2 : 0) + (l.accent === "american" || /neutral/.test(txt) ? 1 : 0); };
  return [...voices].sort((a, b) => score(b) - score(a))[0] || null;
}
let elevenModelOk = null;     // remembers the first model that worked
async function elevenSpeech(text) {
  const key = getSecret("elevenlabs"); if (!key) return null;
  const s = getSettings();
  let voice = s.elevenVoice;
  if (!voice) { const v = pickVoice(await elevenVoices()); if (!v) throw new Error("No ElevenLabs voice available"); voice = v.id; require("./secrets").setSettings({ elevenVoice: v.id, elevenVoiceName: v.name }); }
  const wanted = s.elevenModel || EL_MODELS[0];
  const order = [elevenModelOk && elevenModelOk.from === wanted ? elevenModelOk.model : wanted, ...EL_MODELS].filter((m, i, a) => a.indexOf(m) === i);
  let last = null;
  for (const model of order) {
    const r = await fetch(`${EL_BASE()}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
      method: "POST", headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.25, use_speaker_boost: true, speed: 1.03 } }),
    });
    if (r.ok) { elevenModelOk = { from: wanted, model }; return Buffer.from(await r.arrayBuffer()); }
    last = r.status;
    if (r.status === 401) throw new Error("ElevenLabs key rejected");
    if (r.status !== 400 && r.status !== 403 && r.status !== 404 && r.status !== 422) break;   // only model problems fall through to the next model
  }
  throw new Error(`ElevenLabs voice error ${last}`);
}

// ------------------------------------------------------------------ voice: ElevenLabs, then OpenAI, else none (free system voice)
async function speech(text) {
  if (getSecret("elevenlabs")) { try { return await elevenSpeech(text); } catch (e) { console.warn("ElevenLabs:", e.message); } }
  return openaiSpeech(text);
}
async function openaiSpeech(text) {
  const key = getSecret("openai"); if (!key) return null;
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: getSettings().openaiVoice || "ash", input: text, response_format: "mp3",
      instructions: "A young man around 18: warm, relaxed, confident and a little playful. Natural, clear, medium pitch. Same voice in English and French, with natural French pronunciation." }),
  });
  if (!r.ok) throw new Error(`OpenAI voice error ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
async function transcribe(wav) {
  const key = getSecret("openai"); if (!key) return null;
  const fd = new FormData();
  fd.append("file", new Blob([wav], { type: "audio/wav" }), "speech.wav"); fd.append("model", "gpt-4o-mini-transcribe");
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
  if (!r.ok) throw new Error(`OpenAI transcription error ${r.status}`);
  return ((await r.json()).text || "").trim();
}

module.exports = { mac, ask, speech, transcribe, budget, MODEL, PRICE, runTool, TOOLS, elevenVoices, pickVoice, EL_MODELS };
