// Nour: desktop companion (menu-bar app, floating transparent monkey, wake word "Nour").
const { app, BrowserWindow, Tray, Menu, ipcMain, protocol, net, screen, nativeImage, systemPreferences, globalShortcut, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const secrets = require("./secrets");
const brain = require("./brain");
const mac = brain.mac;

const APP_DIR = __dirname;
const MODELS_DIR = app.isPackaged ? path.join(process.resourcesPath, "models") : path.join(APP_DIR, "models");
// Size: a small desktop companion (like a mascot sitting on the desktop), scaled to each screen's height.
const SIZES = { small: 0.11, normal: 0.16, large: 0.21 };      // monkey height / usable screen height
const BUBBLE_H = 64;                                           // speech-bubble space above the monkey
const FRAME_AR = (() => { try { const f = JSON.parse(fs.readFileSync(path.join(APP_DIR, "renderer/sprites/atlas.json"))).frame; return f.w / f.h; } catch { return 338 / 423; } })();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let companion = null, settingsWin = null, tray = null, dragTimer = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => showCompanion());

// nour://app/... serves the app's own files (and the speech model) with cross-origin isolation,
// so the canvas stays readable (click-through on transparent pixels) and WASM can use threads.
protocol.registerSchemesAsPrivileged([{ scheme: "nour", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
function serveNour() {
  protocol.handle("nour", async req => {
    const url = new URL(req.url), rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const base = rel.startsWith("models/") ? MODELS_DIR : APP_DIR, sub = rel.startsWith("models/") ? rel.slice(7) : rel;
    const file = path.normalize(path.join(base, sub));
    if (!file.startsWith(base)) return new Response("forbidden", { status: 403 });
    if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin"); headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    if (file.endsWith(".wasm")) headers.set("Content-Type", "application/wasm");
    if (file.endsWith(".mjs") || file.endsWith(".js")) headers.set("Content-Type", "text/javascript");
    return new Response(res.body, { status: res.status, headers });
  });
}

// ------------------------------------------------------------------ windows
function layoutFor(display) {
  const wa = display.workArea, mode = secrets.getSettings().sizeMode || "small";
  const mh = Math.round(clamp(wa.height * (SIZES[mode] || SIZES.small), 80, 460)), mw = Math.round(mh * FRAME_AR);
  return { mh, mw, w: Math.max(240, Math.round(mw * 2.2)), h: mh + BUBBLE_H, mode };
}
const displayById = id => screen.getAllDisplays().find(d => d.id === id) || screen.getPrimaryDisplay();
// "home" = where the user last put Nour, stored per display as fractions of the usable area (survives resolution changes)
function homeBounds() {
  const h = secrets.getSettings().home, d = h ? displayById(h.display) : screen.getPrimaryDisplay(), L = layoutFor(d), wa = d.workArea;
  const fx = h ? h.fx : 0.97, fy = h ? h.fy : 1;
  return { x: Math.round(wa.x + fx * (wa.width - L.w)), y: Math.round(wa.y + fy * (wa.height - L.h)), width: L.w, height: L.h };
}
// keep the window inside the usable area (never under the menu bar or the Dock)
function clampBounds(b) {
  const wa = screen.getDisplayMatching(b).workArea;
  return { ...b, x: Math.round(clamp(b.x, wa.x, wa.x + wa.width - b.width)), y: Math.round(clamp(b.y, wa.y, wa.y + wa.height - b.height)) };
}
function sendLayout() {
  if (!companion) return;
  const L = layoutFor(screen.getDisplayMatching(companion.getBounds()));
  companion.webContents.send("companion:layout", { mh: L.mh, mw: L.mw, mode: L.mode });
}
// size or screen change: resize around the monkey's feet, keep it on its screen
function relayout(toHome = false) {
  if (!companion) return;
  const cur = companion.getBounds(), d = screen.getDisplayMatching(cur), L = layoutFor(d);
  const b = toHome ? homeBounds() : { x: Math.round(cur.x + cur.width / 2 - L.w / 2), y: cur.y + cur.height - L.h, width: L.w, height: L.h };
  companion.setBounds(clampBounds(b)); sendLayout();
}
function createCompanion() {
  const pos = clampBounds(homeBounds());
  companion = new BrowserWindow({
    width: pos.width, height: pos.height, x: pos.x, y: pos.y, frame: false, transparent: true, backgroundColor: "#00000000",
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, focusable: true,
    webPreferences: { preload: path.join(APP_DIR, "preload.js"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  companion.setAlwaysOnTop(true, "floating");
  companion.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  companion.setIgnoreMouseEvents(true, { forward: true });
  companion.loadURL("nour://app/renderer/companion.html");
  companion.webContents.on("did-finish-load", sendLayout);
  mac.setParent(companion);
  companion.once("ready-to-show", () => companion.showInactive());
  companion.on("closed", () => (companion = null));
}
function showCompanion() { if (!companion) createCompanion(); else companion.showInactive(); refreshMenu(); }
function hideCompanion() { companion?.hide(); refreshMenu(); }

function openSettings() {
  if (settingsWin) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 540, height: 780, title: "Nour Settings", backgroundColor: "#05070d", resizable: false,
    webPreferences: { preload: path.join(APP_DIR, "preload.js"), contextIsolation: true, nodeIntegration: false },
  });
  settingsWin.loadURL("nour://app/renderer/settings.html");
  settingsWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  settingsWin.on("closed", () => (settingsWin = null));
  app.focus({ steal: true });
}

// ------------------------------------------------------------------ menu bar
function trayIcon() {
  const img = nativeImage.createFromPath(path.join(APP_DIR, "assets", "trayTemplate.png"));
  img.setTemplateImage(true);
  return img;
}
function refreshMenu() {
  if (!tray) return;
  const s = secrets.getSettings(), b = brain.budget(), visible = !!companion?.isVisible();
  const login = app.getLoginItemSettings().openAtLogin;
  tray.setToolTip("Nour");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: visible ? "Hide Nour" : "Show Nour", click: () => (visible ? hideCompanion() : showCompanion()) },
    { label: "Teach Nour my voice…", click: () => { showCompanion(); companion?.webContents.send("companion:command", "train-name"); } },
    { label: "What did Nour hear?", click: () => require("electron").dialog.showMessageBox({ type: "info", title: "Nour", message: "What Nour heard recently",
      detail: (heardLog.length ? heardLog.join("\n") : "Nothing yet. Say “Nour” and check again.") + `\n\nVoice model: ${secrets.getSettings().voiceName?.templates ? "learned ✓" : "not learned yet (Teach Nour my voice…)"}` }) },
    { label: "Talk to Nour   ⌥Space", click: () => { showCompanion(); companion?.webContents.send("companion:command", "listen"); } },
    { type: "separator" },
    { label: "Mode", submenu: Object.keys(brain.MODES).map(k => ({ label: k[0].toUpperCase() + k.slice(1), type: "radio", checked: (s.mode || "assistant") === k,
      click: () => { secrets.setSettings({ mode: k }); refreshMenu(); companion?.webContents.send("companion:secretary", `${k[0].toUpperCase() + k.slice(1)} mode.`); } })) },
    { label: "Daily briefing now", click: () => { showCompanion(); companion?.webContents.send("companion:command", "briefing"); } },
    { label: "Size", submenu: Object.keys(SIZES).map(k => ({ label: k[0].toUpperCase() + k.slice(1), type: "radio", checked: (s.sizeMode || "small") === k,
      click: () => { secrets.setSettings({ sizeMode: k }); relayout(); refreshMenu(); } })) },
    { label: "Wander around the desktop", type: "checkbox", checked: s.wander !== false, click: m => { secrets.setSettings({ wander: m.checked }); companion?.webContents.send("companion:command", "settings-changed"); } },
    { label: "Walk to apps when opening them", type: "checkbox", checked: s.walkToApps !== false, click: m => secrets.setSettings({ walkToApps: m.checked }) },
    { label: "Come back home", click: () => { showCompanion(); companion?.webContents.send("companion:command", "home"); } },
    { label: "Stop everything", click: () => { mac.stop(); companion?.webContents.send("companion:command", "stop"); } },
    { label: "Activity log…", click: () => shell.openPath(path.join(app.getPath("userData"), "nour-activity.jsonl")) },
    { type: "separator" },
    { label: "Listen for \"Nour\"", type: "checkbox", checked: s.listening, click: m => { secrets.setSettings({ listening: m.checked }); companion?.webContents.send("companion:command", m.checked ? "mic-on" : "mic-off"); refreshMenu(); } },
    { label: "Open at login", type: "checkbox", checked: login, click: m => { app.setLoginItemSettings({ openAtLogin: m.checked, openAsHidden: true }); refreshMenu(); } },
    { label: `Claude budget: $${b.spent.toFixed(3)} of $${(s.budgetCap || 5).toFixed(2)}`, enabled: false },
    { type: "separator" },
    { label: "Settings…", click: openSettings },
    { label: "Quit Nour", click: () => app.quit() },
  ]));
}

// ------------------------------------------------------------------ IPC
ipcMain.handle("brain:ask", async (_e, text) => {
  const res = await brain.ask(String(text || ""), state => companion?.webContents.send("brain:state", state));
  refreshMenu();
  if (res.needsKey) openSettings();
  return res;
});
ipcMain.handle("voice:speech", async (_e, text) => { try { return await brain.speech(String(text)); } catch (e) { return null; } });
ipcMain.handle("voice:transcribe", async (_e, wav) => { try { return await brain.transcribe(Buffer.from(wav)); } catch (e) { return null; } });
ipcMain.handle("voice:list", async () => { try { const v = await brain.elevenVoices(); return { voices: v, suggested: brain.pickVoice(v)?.id || null }; } catch (e) { return { error: e.message, voices: [] }; } });
ipcMain.handle("settings:get", () => ({ ...secrets.getSettings(), hasLms: brain.lms.connected(), hasErp: secrets.hasSecret("erp"), hasClaude: secrets.hasSecret("anthropic"), hasOpenAI: secrets.hasSecret("openai"), hasEleven: secrets.hasSecret("elevenlabs"), elevenModels: brain.EL_MODELS, budget: brain.budget(), model: brain.MODEL, openAtLogin: app.getLoginItemSettings().openAtLogin }));
ipcMain.handle("settings:save", (_e, data) => {
  if (typeof data.claudeKey === "string" && data.claudeKey.trim()) secrets.setSecret("anthropic", data.claudeKey.trim());
  if (typeof data.openaiKey === "string" && data.openaiKey.trim()) secrets.setSecret("openai", data.openaiKey.trim());
  if (typeof data.elevenKey === "string" && data.elevenKey.trim()) secrets.setSecret("elevenlabs", data.elevenKey.trim());
  if (data.clearClaude) secrets.setSecret("anthropic", "");
  if (data.clearOpenAI) secrets.setSecret("openai", "");
  const patch = {};
  if (typeof data.erpPassword === "string" && data.erpPassword) secrets.setSecret("erp", data.erpPassword);
  for (const k of ["userName", "openaiVoice", "listening", "budgetCap", "elevenVoice", "elevenVoiceName", "elevenModel", "sizeMode", "wander",
    "countryCode", "city", "erpUrl", "erpDb", "erpUser", "mode", "briefingEnabled", "briefingTime", "quietStart", "quietEnd", "walkToApps", "followUp", "voiceName", "voicePromptShown"]) if (data[k] !== undefined) patch[k] = data[k];
  if (patch.budgetCap !== undefined) patch.budgetCap = Math.max(0.5, Math.min(100, Number(patch.budgetCap) || 5));
  secrets.setSettings(patch);
  if (typeof data.openAtLogin === "boolean") app.setLoginItemSettings({ openAtLogin: data.openAtLogin, openAsHidden: true });
  if (patch.sizeMode && !SIZES[patch.sizeMode]) delete patch.sizeMode;
  companion?.webContents.send("companion:command", "settings-changed");
  if (patch.sizeMode) relayout();
  refreshMenu();
  return { ok: true };
});
ipcMain.handle("lms:connect", async (_e, { url, username, password }) => { try { return { ok: true, message: await brain.lms.connect(url, username, password) }; } catch (e) { return { ok: false, message: e.message }; } });
ipcMain.handle("lms:disconnect", () => { secrets.setSecret("lms", ""); secrets.setSettings({ lmsUser: null, lmsUserId: null }); return { ok: true }; });
ipcMain.handle("erp:test", async () => { try { return { ok: true, message: await brain.erp.test() }; } catch (e) { return { ok: false, message: e.message }; } });
ipcMain.handle("memory:list", () => ({ memories: brain.memory.list(), tasks: brain.memory.tasks({ all: true }) }));
ipcMain.handle("memory:forget", (_e, id) => brain.memory.forget({ id }));
ipcMain.handle("memory:forget-all", async () => {
  const r = await require("electron").dialog.showMessageBox(settingsWin || undefined, { type: "warning", buttons: ["Forget everything", "Cancel"], defaultId: 1, cancelId: 1, message: "Erase all of Nour's memories, tasks and conversation history?" });
  return r.response === 0 ? brain.memory.forgetAll() : "Kept.";
});
ipcMain.handle("settings:test-voice", () => { showCompanion(); companion?.webContents.send("companion:command", "test-voice"); });
ipcMain.on("win:ignore-mouse", (_e, ignore) => companion?.setIgnoreMouseEvents(!!ignore, { forward: true }));
ipcMain.on("win:drag-start", () => {
  if (!companion) return;
  const start = screen.getCursorScreenPoint(), [wx, wy] = companion.getPosition();
  clearInterval(dragTimer);
  dragTimer = setInterval(() => { const p = screen.getCursorScreenPoint(); companion?.setPosition(wx + p.x - start.x, wy + p.y - start.y); }, 16);
});
ipcMain.on("win:drag-end", () => {
  clearInterval(dragTimer); dragTimer = null;
  if (!companion) return;
  const b = clampBounds(companion.getBounds()), d = screen.getDisplayMatching(b), wa = d.workArea;
  companion.setBounds(b);
  // where the user drops Nour becomes home (on that display), stored as fractions of the usable area
  secrets.setSettings({ home: { display: d.id, fx: clamp((b.x - wa.x) / Math.max(1, wa.width - b.width), 0, 1), fy: clamp((b.y - wa.y) / Math.max(1, wa.height - b.height), 0, 1) } });
  relayout();                                     // a different screen may mean a different size
});
// walking across the desktop: the renderer moves the window in step with the hop animation
ipcMain.handle("win:geometry", () => {
  if (!companion) return null;
  const b = companion.getBounds(), d = screen.getDisplayMatching(b), L = layoutFor(d);
  return { bounds: b, workArea: d.workArea, home: clampBounds(homeBounds()), mw: L.mw, mh: L.mh };
});
ipcMain.on("win:move", (_e, x, y) => {
  if (!companion || dragTimer) return;
  const b = companion.getBounds(); companion.setBounds(clampBounds({ ...b, x: Math.round(x), y: Math.round(y ?? b.y) }));
});
ipcMain.on("log", (_e, m) => { console.log("[companion]", m); if (/^(page error|unhandled)/.test(String(m))) { try { fs.appendFileSync(path.join(app.getPath("userData"), "nour-errors.log"), `${new Date().toISOString()} ${String(m).slice(0, 2000)}\n`); } catch { /* ignore */ } } });
ipcMain.on("brain:stop", () => mac.stop());
// what Nour heard lately (menu bar → What did Nour hear?), to understand wake-word problems
ipcMain.on("train-name", () => { showCompanion(); companion?.webContents.send("companion:command", "train-name"); });
const heardLog = [];
ipcMain.on("heard", (_e, t) => { heardLog.push(`${new Date().toLocaleTimeString()}  "${String(t).slice(0, 80)}"`); if (heardLog.length > 15) heardLog.shift(); });
ipcMain.on("log", (_e, m) => { if (/^name check|^heard after|^voice model|^microphone/.test(String(m))) { heardLog.push(`${new Date().toLocaleTimeString()}  ${String(m).slice(0, 100)}`); if (heardLog.length > 15) heardLog.shift(); } });
// opening an app: the monkey hops to its Dock icon and taps it; the launch waits for the tap (max 10 s)
let walkSeq = 0;
mac.setLaunchHooks(
  (name, icon) => new Promise(resolve => {
    if (!companion || !companion.isVisible() || secrets.getSettings().walkToApps === false) return resolve();
    const id = ++walkSeq; const done = (_e, rid) => { if (rid === id) { ipcMain.removeListener("companion:tapped", done); resolve(); } };
    ipcMain.on("companion:tapped", done);
    companion.webContents.send("companion:goto-app", { id, name, icon });
  }),
  (name, ok) => companion?.webContents.send("companion:app-opened", { name, ok }));
if (!app.isPackaged && process.env.NOUR_TEST) global.__nourMac = mac;      // tests only (never in the shipped app)
// Claude can make the monkey act ("show me your happy dance") and move on screen
const ANIMS = ["jumping", "dancing", "waving", "laughing", "smiling", "blinking", "celebrating", "thinking", "sleeping", "waking", "looking", "pointing", "surprised", "sad", "angry", "confused", "greeting", "landing", "tapping", "carrying", "working", "waiting", "running", "walking", "success", "error"];
mac.extend([
  ["animate", "Make your monkey body do an animation right now (when the user asks you to jump, dance, laugh, blink, wave…). You can't sit, turn around or fly: say so.",
    { type: "object", properties: { name: { type: "string", enum: ANIMS } }, required: ["name"], additionalProperties: false },
    async ({ name }) => { if (!companion || !ANIMS.includes(name)) return "I can't do that animation."; companion.webContents.send("companion:animate", { kind: "anim", name }); return `Doing it: ${name}.`; }],
  ["move_on_screen", "Move your monkey across the user's desktop: left edge, right edge, middle, or home (where the user put you).",
    { type: "object", properties: { where: { type: "string", enum: ["left", "right", "middle", "home"] } }, required: ["where"], additionalProperties: false },
    async ({ where }) => { if (!companion) return "I'm hidden right now."; companion.webContents.send("companion:animate", { kind: "move", name: where }); return `Hopping ${where}.`; }],
]);
mac.onTimer(what => companion?.webContents.send("companion:timer", what));

// ------------------------------------------------------------------ lifecycle
// ------------------------------------------------------------------ daily briefing + secretary mode (no Claude cost unless the briefing runs)
const hm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "")); return m ? +m[1] * 60 + +m[2] : null; };
function quietNow(d = new Date()) {
  const s = secrets.getSettings(), a = hm(s.quietStart), b = hm(s.quietEnd), n = d.getHours() * 60 + d.getMinutes();
  if (a === null || b === null || a === b) return false;
  return a < b ? n >= a && n < b : n >= a || n < b;                 // e.g. 22:00 → 07:00 wraps midnight
}
let lastWatch = null; const announced = new Set();
async function secretaryCheck() {
  if (!companion || secrets.getSettings().mode !== "secretary" || quietNow()) return;
  const notes = [];
  try {
    const badges = await brain.comms.dockBadges(), now = Object.fromEntries(badges.map(b => [b.app, parseInt(b.count, 10) || 1]));
    if (lastWatch) for (const [a, n] of Object.entries(now)) if (n > (lastWatch[a] || 0)) notes.push(`${n - (lastWatch[a] || 0)} new in ${a}`);
    lastWatch = now;
  } catch { /* no Accessibility permission yet: nothing to watch */ }
  try {                                                              // events starting in the next 15 minutes
    for (const title of await brain.comms.eventsSoon(15)) if (!announced.has(title + new Date().toDateString())) { announced.add(title + new Date().toDateString()); notes.push(`in less than 15 minutes: ${title}`); }
  } catch { /* calendar unavailable */ }
  if (notes.length) companion.webContents.send("companion:secretary", notes.join(" · "));
}
// proactive: an LMS deadline within 24 h is mentioned once a day (no Claude cost), with an offer to make a study pack
async function deadlineNudge() {
  if (!companion || quietNow() || !brain.lms.connected()) return;
  try {
    const today = new Date().toDateString(), told = secrets.getSettings().nudged || {};
    for (const d of await brain.lms.soon(24)) {
      const key = `${d.id}|${today}`; if (told[key]) continue;
      const hrs = Math.max(1, Math.round((d.at - Date.now()) / 3600e3));
      companion.webContents.send("companion:secretary", `Heads up: "${d.name}"${d.course ? ` (${d.course})` : ""} is due in about ${hrs} hour${hrs > 1 ? "s" : ""}. Say "Nour, make me a study pack for it" if you want help.`);
      secrets.setSettings({ nudged: { ...Object.fromEntries(Object.entries(told).filter(([k]) => k.endsWith(today))), [key]: 1 } });
      break;                                                         // one at a time
    }
  } catch { /* LMS offline: try later */ }
}
function startSchedulers() {
  setInterval(() => {
    const s = secrets.getSettings(), t = hm(s.briefingTime), d = new Date(), today = d.toDateString();
    if (s.briefingEnabled && t !== null && d.getHours() * 60 + d.getMinutes() === t && s.lastBriefing !== today && !quietNow(d)) {
      secrets.setSettings({ lastBriefing: today }); showCompanion(); companion?.webContents.send("companion:command", "briefing");
    }
  }, 30e3);
  setInterval(secretaryCheck, 10 * 60e3); setTimeout(secretaryCheck, 20e3);
  setInterval(deadlineNudge, 60 * 60e3); setTimeout(deadlineNudge, 60e3);
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock?.hide();
  serveNour();
  tray = new Tray(trayIcon());
  refreshMenu();
  if (process.platform === "darwin") { try { await systemPreferences.askForMediaAccess("microphone"); } catch { /* user decides */ } }
  createCompanion();
  startSchedulers();
  for (const ev of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(ev, () => setTimeout(() => relayout(ev === "display-removed"), 300));
  globalShortcut.register("Alt+Space", () => { showCompanion(); companion?.webContents.send("companion:command", "listen"); });
  if (!secrets.hasSecret("anthropic")) setTimeout(openSettings, 1500);
  setInterval(refreshMenu, 30000);
});
app.on("window-all-closed", () => { /* keep running in the menu bar */ });
app.on("will-quit", () => globalShortcut.unregisterAll());
