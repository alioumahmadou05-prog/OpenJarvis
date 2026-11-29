// Nour: desktop companion (menu-bar app, floating transparent monkey, wake word "Nour").
const { app, BrowserWindow, Tray, Menu, ipcMain, protocol, net, screen, nativeImage, systemPreferences, globalShortcut, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const secrets = require("./secrets");
const brain = require("./brain");

const APP_DIR = __dirname;
const MODELS_DIR = app.isPackaged ? path.join(process.resourcesPath, "models") : path.join(APP_DIR, "models");
const W = 260, H = 316;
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
function defaultPosition() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - W - 24, y: wa.y + wa.height - H - 8 };
}
function createCompanion() {
  const pos = secrets.getSettings().position || defaultPosition();
  companion = new BrowserWindow({
    width: W, height: H, x: pos.x, y: pos.y, frame: false, transparent: true, backgroundColor: "#00000000",
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, focusable: true,
    webPreferences: { preload: path.join(APP_DIR, "preload.js"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  companion.setAlwaysOnTop(true, "floating");
  companion.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  companion.setIgnoreMouseEvents(true, { forward: true });
  companion.loadURL("nour://app/renderer/companion.html");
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
    { label: "Talk to Nour   ⌥Space", click: () => { showCompanion(); companion?.webContents.send("companion:command", "listen"); } },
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
ipcMain.handle("settings:get", () => ({ ...secrets.getSettings(), hasClaude: secrets.hasSecret("anthropic"), hasOpenAI: secrets.hasSecret("openai"), hasEleven: secrets.hasSecret("elevenlabs"), elevenModels: brain.EL_MODELS, budget: brain.budget(), model: brain.MODEL, openAtLogin: app.getLoginItemSettings().openAtLogin }));
ipcMain.handle("settings:save", (_e, data) => {
  if (typeof data.claudeKey === "string" && data.claudeKey.trim()) secrets.setSecret("anthropic", data.claudeKey.trim());
  if (typeof data.openaiKey === "string" && data.openaiKey.trim()) secrets.setSecret("openai", data.openaiKey.trim());
  if (typeof data.elevenKey === "string" && data.elevenKey.trim()) secrets.setSecret("elevenlabs", data.elevenKey.trim());
  if (data.clearClaude) secrets.setSecret("anthropic", "");
  if (data.clearOpenAI) secrets.setSecret("openai", "");
  const patch = {};
  for (const k of ["userName", "openaiVoice", "listening", "budgetCap", "elevenVoice", "elevenVoiceName", "elevenModel"]) if (data[k] !== undefined) patch[k] = data[k];
  if (patch.budgetCap !== undefined) patch.budgetCap = Math.max(0.5, Math.min(100, Number(patch.budgetCap) || 5));
  secrets.setSettings(patch);
  if (typeof data.openAtLogin === "boolean") app.setLoginItemSettings({ openAtLogin: data.openAtLogin, openAsHidden: true });
  companion?.webContents.send("companion:command", "settings-changed");
  refreshMenu();
  return { ok: true };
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
  if (companion) { const [x, y] = companion.getPosition(); secrets.setSettings({ position: { x, y } }); }
});
ipcMain.on("log", (_e, m) => console.log("[companion]", m));

// ------------------------------------------------------------------ lifecycle
app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock?.hide();
  serveNour();
  tray = new Tray(trayIcon());
  refreshMenu();
  if (process.platform === "darwin") { try { await systemPreferences.askForMediaAccess("microphone"); } catch { /* user decides */ } }
  createCompanion();
  globalShortcut.register("Alt+Space", () => { showCompanion(); companion?.webContents.send("companion:command", "listen"); });
  if (!secrets.hasSecret("anthropic")) setTimeout(openSettings, 1500);
  setInterval(refreshMenu, 30000);
});
app.on("window-all-closed", () => { /* keep running in the menu bar */ });
app.on("will-quit", () => globalShortcut.unregisterAll());
