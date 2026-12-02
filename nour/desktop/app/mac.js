// Nour's hands on the Mac: a fixed list of validated tools (no AI-generated code is ever executed).
// Every tool checks its inputs, risky ones ask the user first (native dialog), results are verified
// where macOS allows it, and everything is written to the activity log.
//
// macOS mechanisms used: Launch Services (`open`), AppleScript/JXA (`osascript`) for apps, Reminders,
// Calendar, Spotify and windows, Spotlight (`mdfind`) for search, `textutil` and PDFKit for reading
// documents, Electron's shell.trashItem for the Trash, `screencapture` for screenshots.
// The first use of each app's automation makes macOS ask the user for permission.
const { app, shell, dialog, Notification } = require("electron");
const { execFile } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = os.homedir();
let exec = (cmd, args, timeout = 10000) => new Promise(res => execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (err, out, errOut) =>
  res({ ok: !err, out: String(out || "").trim(), err: String(errOut || err?.message || "").trim() })));
const osa = (script, timeout) => exec("osascript", ["-e", script], timeout);
const jxa = (script, timeout) => exec("osascript", ["-l", "JavaScript", "-e", script], timeout);
const q = s => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;        // AppleScript string literal
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ activity log + stop
const logFile = () => path.join(app.getPath("userData"), "nour-activity.jsonl");
function log(entry) {
  try { fs.mkdirSync(path.dirname(logFile()), { recursive: true }); fs.appendFileSync(logFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n"); } catch { /* logging must never break a task */ }
}
function recentActivity(n = 50) {
  try { return fs.readFileSync(logFile(), "utf8").trim().split("\n").slice(-n).map(l => JSON.parse(l)); } catch { return []; }
}
let stopped = false;
const stop = () => { stopped = true; };
const resume = () => { stopped = false; };

// ------------------------------------------------------------------ confirmation (native dialog, can't be clicked by the AI)
let parentWindow = null;
async function nativeConfirm(title, detail, okLabel = "Confirm") {
  if (stopped) return false;
  const opts = { type: "question", buttons: [okLabel, "Cancel"], defaultId: 1, cancelId: 1, title: "Nour", message: title, detail, noLink: true };
  app.focus?.({ steal: true });
  const r = parentWindow && !parentWindow.isDestroyed() ? await dialog.showMessageBox(parentWindow, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
}
let confirm = nativeConfirm;

// ------------------------------------------------------------------ input checks
const cleanName = s => String(s || "").replace(/[^\p{L}\p{N} .&'()+-]/gu, "").trim().slice(0, 80);
/** Paths must stay inside the user's home, outside ~/Library and hidden system folders. */
function safePath(p, { mustExist = true } = {}) {
  if (typeof p !== "string" || !p.trim()) throw new Error("No path given.");
  let full = path.resolve(p.trim().replace(/^~(?=$|\/)/, HOME));
  if (mustExist) { if (!fs.existsSync(full)) throw new Error(`Not found: ${p}`); full = fs.realpathSync(full); }
  else { const dir = path.dirname(full); if (fs.existsSync(dir)) full = path.join(fs.realpathSync(dir), path.basename(full)); }
  const rel = path.relative(HOME, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("I only work with files in your home folder.");
  if (/^(Library|\.)/.test(rel)) throw new Error("That folder is off-limits (system or hidden files).");
  return full;
}
function parseLocal(s) {      // "2026-12-01T19:00" (local time) → parts; rejects anything else
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(String(s || "").trim());
  if (!m) throw new Error(`Date must look like 2026-12-01T19:00, got "${s}".`);
  const [Y, M, D] = [m[1], m[2], m[3]], h = m[4] ?? "9", mi = m[5] ?? "0";     // a date without a time means 9:00
  const d = new Date(+Y, +M - 1, +D, +h, +mi);
  if (d.getMonth() !== +M - 1) throw new Error(`Invalid date ${s}.`);
  return d;
}
const asDate = (v, d) => `set ${v} to current date\nset day of ${v} to 1\nset year of ${v} to ${d.getFullYear()}\nset month of ${v} to ${d.getMonth() + 1}\nset day of ${v} to ${d.getDate()}\nset hours of ${v} to ${d.getHours()}\nset minutes of ${v} to ${d.getMinutes()}\nset seconds of ${v} to 0`;
const human = d => d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ------------------------------------------------------------------ apps
async function isRunning(name) { const r = await osa(`application ${q(name)} is running`); return r.ok && r.out === "true"; }
/** Where an app's icon is in the Dock (screen points), or null (no Accessibility permission, not in the Dock). */
async function dockIcon(name) {
  const r = await osa(`tell application "System Events" to tell process "Dock" to get {position, size} of (first UI element of list 1 whose name is ${q(name)})`);
  const v = r.ok ? r.out.split(/,\s*/).map(Number) : [];
  return v.length === 4 && v.every(Number.isFinite) ? { x: v[0], y: v[1], w: v[2], h: v[3] } : null;
}
// the companion walks to the icon and taps it; the launch happens on the tap, the reaction after verification
let launchHook = async () => {}, launchDone = () => {};
async function openApp({ name }) {
  const n = cleanName(name); if (!n) return "No app name given.";
  // is it installed? (a quiet Spotlight lookup: launches and shows nothing). If Spotlight is off, we still try to open it.
  const found = await exec("mdfind", [`kMDItemContentType == 'com.apple.application-bundle' && kMDItemDisplayName == '${n.replace(/'/g, "")}'cd`]);
  if (found.ok && found.out) { try { await Promise.race([launchHook(n, await dockIcon(n)), sleep(10000)]); } catch { /* the walk is decoration: never block the launch */ } }
  const r = await exec("open", ["-a", n]);
  if (!r.ok) { if (found.ok && found.out) launchDone(n, false); return `I couldn't find an app called "${n}" on this Mac.`; }
  for (let i = 0; i < 20; i++) { if (await isRunning(n)) { launchDone(n, true); return `${n} is open (verified).`; } await sleep(300); }
  launchDone(n, false);
  return `I asked macOS to open ${n}, but I couldn't confirm it started yet.`;
}
async function quitApp({ name }) {
  const n = cleanName(name); if (!n) return "No app name given.";
  if (!(await isRunning(n))) return `${n} isn't running.`;
  if (!(await confirm(`Quit ${n}?`, "If it has unsaved work, the app will ask you what to do.", "Quit"))) return `Cancelled: ${n} stays open.`;
  await osa(`tell application ${q(n)} to quit`, 15000);
  for (let i = 0; i < 20; i++) { if (!(await isRunning(n))) return `${n} has quit (verified).`; await sleep(300); }
  return `${n} is still running (it may be waiting for you to save something).`;
}
async function listApps() {
  const r = await osa(`tell application "System Events" to get name of every process whose background only is false`);
  if (!r.ok) return permissionHint(r.err, "System Events");
  return "Open apps: " + r.out;
}
async function switchApp({ name }) {
  const n = cleanName(name); if (!n) return "No app name given.";
  const r = await osa(`tell application ${q(n)} to activate`);
  return r.ok ? `${n} is in front now.` : `I couldn't switch to ${n}: ${r.err}`;
}
async function windowAction({ app: a, action }) {
  const n = cleanName(a); if (!n) return "No app name given.";
  const scripts = {
    minimize: `tell application "System Events" to tell process ${q(n)} to set value of attribute "AXMinimized" of window 1 to true`,
    hide: `tell application "System Events" to set visible of process ${q(n)} to false`,
    fullscreen: `tell application "System Events" to tell process ${q(n)} to set value of attribute "AXFullScreen" of window 1 to true`,
    zoom: `tell application "System Events" to tell process ${q(n)} to click (first button of window 1 whose subrole is "AXZoomButton")`,
  };
  if (!scripts[action]) return "Window actions: minimize, hide, fullscreen, zoom.";
  const r = await osa(scripts[action]);
  return r.ok ? `${n}: ${action} done.` : permissionHint(r.err, "Accessibility");
}
function permissionHint(err, what) {
  if (/not allowed|not authori[sz]ed|-1743|-1719|assistive/i.test(err)) return `macOS needs your permission first: System Settings → Privacy & Security → ${what === "Accessibility" ? "Accessibility" : "Automation"} → turn on Nour.`;
  return `That didn't work: ${err.slice(0, 200)}`;
}

// ------------------------------------------------------------------ files
async function findFiles({ query, folder }) {
  const qy = String(query || "").trim(); if (!qy) return "What should I look for?";
  const where = folder ? safePath(folder) : HOME;
  const r = await exec("mdfind", ["-onlyin", where, qy], 15000);
  if (!r.ok) return `Search failed: ${r.err}`;
  const hits = r.out.split("\n").filter(p => p && !/\/(Library|\.)/.test(p.slice(HOME.length))).slice(0, 15);
  return hits.length ? `Found ${hits.length}${hits.length === 15 ? "+" : ""}:\n` + hits.map(p => "~" + p.slice(HOME.length)).join("\n") : `Nothing found for "${qy}".`;
}
async function openFile({ path: p }) {
  const full = safePath(p);
  const r = await exec("open", [full]);
  return r.ok ? `Opened ~${full.slice(HOME.length)}.` : `Couldn't open it: ${r.err}`;
}
function createFolder({ path: p }) {
  const full = safePath(p, { mustExist: false });
  if (fs.existsSync(full)) return `~${full.slice(HOME.length)} already exists.`;
  fs.mkdirSync(full, { recursive: true });
  return fs.existsSync(full) ? `Created ~${full.slice(HOME.length)} (verified).` : "Couldn't create the folder.";
}
async function moveFile({ from, to }) {
  const a = safePath(from); let b = safePath(to, { mustExist: false });
  if (fs.existsSync(b) && fs.statSync(b).isDirectory()) b = path.join(b, path.basename(a));
  if (fs.existsSync(b)) return `Not moved: ~${b.slice(HOME.length)} already exists (I never overwrite files).`;
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.renameSync(a, b);
  log({ tool: "move_file", from: a, to: b });
  return fs.existsSync(b) && !fs.existsSync(a) ? `Moved to ~${b.slice(HOME.length)} (verified).` : "The move didn't complete.";
}
async function copyFile({ from, to }) {
  const a = safePath(from); let b = safePath(to, { mustExist: false });
  if (fs.existsSync(b) && fs.statSync(b).isDirectory()) b = path.join(b, path.basename(a));
  if (fs.existsSync(b)) return `Not copied: ~${b.slice(HOME.length)} already exists.`;
  fs.cpSync(a, b, { recursive: true, errorOnExist: true });
  return fs.existsSync(b) ? `Copied to ~${b.slice(HOME.length)} (verified).` : "The copy didn't complete.";
}
async function trashFile({ path: p }) {
  const full = safePath(p); const short = "~" + full.slice(HOME.length);
  if (!(await confirm(`Move to Trash?`, `${short}\n\nYou can still restore it from the Trash.`, "Move to Trash"))) return `Cancelled: ${short} kept.`;
  await shell.trashItem(full);
  log({ tool: "trash_file", path: full });
  return fs.existsSync(full) ? `It's still there; macOS refused to move it.` : `${short} is in the Trash (verified).`;
}
const KINDS = { Images: /\.(png|jpe?g|gif|heic|webp|svg|tiff?|bmp)$/i, PDFs: /\.pdf$/i, Documents: /\.(docx?|pages|rtf|txt|md|odt|xlsx?|numbers|csv|pptx?|key)$/i,
  Archives: /\.(zip|rar|7z|tar|gz|tgz|bz2|xz)$/i, Installers: /\.(dmg|pkg|iso|app)$/i, Audio: /\.(mp3|wav|m4a|aac|flac|ogg)$/i,
  Videos: /\.(mp4|mov|mkv|avi|webm|m4v)$/i, Code: /\.(py|js|ts|html|css|json|ipynb|c|cpp|java|sh)$/i };
async function organizeFolder({ folder }) {
  const dir = safePath(folder || "~/Downloads");
  const files = fs.readdirSync(dir).filter(f => !f.startsWith(".") && fs.statSync(path.join(dir, f)).isFile());
  const plan = {};
  for (const f of files) { const k = Object.keys(KINDS).find(k => KINDS[k].test(f)) || "Other"; (plan[k] ||= []).push(f); }
  const summary = Object.entries(plan).map(([k, v]) => `${k}: ${v.length}`).join(", ");
  if (!files.length) return "That folder has no loose files to organize.";
  if (!(await confirm(`Organize ${files.length} files in ~${dir.slice(HOME.length)}?`, `Into subfolders → ${summary}.\nNothing is deleted; an undo list is saved.`, "Organize"))) return "Cancelled: nothing moved.";
  const moved = [];
  for (const [k, list] of Object.entries(plan)) {
    if (stopped) break;
    const sub = path.join(dir, k); fs.mkdirSync(sub, { recursive: true });
    for (const f of list) { const to = path.join(sub, f); if (!fs.existsSync(to)) { fs.renameSync(path.join(dir, f), to); moved.push([path.join(dir, f), to]); } }
  }
  const undo = path.join(app.getPath("userData"), `undo-organize-${Date.now()}.json`); fs.writeFileSync(undo, JSON.stringify(moved));
  log({ tool: "organize_folder", dir, moved: moved.length, undo });
  const ok = moved.every(([, to]) => fs.existsSync(to));
  return `Moved ${moved.length} of ${files.length} files into ${Object.keys(plan).length} folders${ok ? " (verified)" : ", but some moves failed"}.${stopped ? " Stopped early as you asked." : ""}`;
}
async function findDuplicates({ folder }) {
  const dir = safePath(folder || "~/Downloads"), bySize = new Map(); let n = 0;
  (function walk(d, depth) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      if (f.name.startsWith(".") || n > 20000) continue; const p = path.join(d, f.name);
      if (f.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (f.isFile()) { const s = fs.statSync(p).size; if (s > 0) { n++; (bySize.get(s) || bySize.set(s, []).get(s)).push(p); } }
    }
  })(dir, 0);
  const groups = [];
  for (const list of bySize.values()) {
    if (list.length < 2) continue; const byHash = new Map();
    for (const p of list) { const h = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"); (byHash.get(h) || byHash.set(h, []).get(h)).push(p); }
    for (const g of byHash.values()) if (g.length > 1) groups.push(g);
  }
  if (!groups.length) return `No duplicates among ${n} files.`;
  return `${groups.length} sets of identical files (nothing deleted):\n` + groups.slice(0, 10).map(g => g.map(p => "~" + p.slice(HOME.length)).join("  =  ")).join("\n");
}
async function readDocument({ path: p }) {
  const full = safePath(p), ext = path.extname(full).toLowerCase(); let text = "";
  if ([".txt", ".md", ".csv", ".json"].includes(ext)) text = fs.readFileSync(full, "utf8");
  else if (ext === ".pdf") { const r = await jxa(`ObjC.import('PDFKit'); const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(${JSON.stringify(full)})); d.isNil() ? '' : ObjC.unwrap(d.string)`, 20000); text = r.out; }
  else { const r = await exec("textutil", ["-convert", "txt", "-stdout", full], 20000); text = r.out; }      // doc, docx, rtf, html, odt
  if (!text) return "I couldn't read any text from that file.";
  return `Text of ~${full.slice(HOME.length)} (${text.length} characters${text.length > 15000 ? ", first 15000 shown" : ""}):\n` + text.slice(0, 15000);
}

// ------------------------------------------------------------------ reminders, calendar, timers
async function createReminder({ title, due, list }) {
  const t = String(title || "").trim().slice(0, 200); if (!t) return "What should I remind you about?";
  const d = parseLocal(due);
  if (d < new Date()) return `That time (${human(d)}) is in the past. When should it be?`;
  const target = list ? `list ${q(list)}` : "default list";
  const r = await osa(`${asDate("d", d)}\ntell application "Reminders"\nset r to make new reminder at end of reminders of ${target} with properties {name:${q(t)}, due date:d, remind me date:d}\nreturn id of r\nend tell`, 15000);
  if (!r.ok) return permissionHint(r.err, "Reminders");
  const v = await osa(`tell application "Reminders" to return (name of (first reminder whose id is ${q(r.out)})) & "|" & ((remind me date of (first reminder whose id is ${q(r.out)})) as string)`);
  log({ tool: "create_reminder", title: t, due: d.toISOString(), id: r.out, verified: v.ok });
  return v.ok && v.out.startsWith(t) ? `Reminder set: "${t}" on ${human(d)} (verified in Reminders; it rings even if Nour is closed).` : `I created it but couldn't read it back to verify.`;
}
async function listReminders({ days = 7 }) {
  const end = new Date(Date.now() + Math.max(1, Math.min(60, days)) * 864e5);
  const r = await osa(`${asDate("e", end)}\ntell application "Reminders"\nset out to ""\nrepeat with x in (reminders whose completed is false and due date is not missing value and due date < e)\nset out to out & name of x & " — " & ((due date of x) as string) & linefeed\nend repeat\nreturn out\nend tell`, 20000);
  if (!r.ok) return permissionHint(r.err, "Reminders");
  return r.out ? `Open reminders in the next ${days} days:\n${r.out}` : `No reminders due in the next ${days} days.`;
}
async function createEvent({ title, start, end, calendar }) {
  const t = String(title || "").trim().slice(0, 200); if (!t) return "What's the event called?";
  const s = parseLocal(start), e = end ? parseLocal(end) : new Date(s.getTime() + 3600e3);
  if (e <= s) return "The end must be after the start.";
  const cal = calendar ? `calendar ${q(calendar)}` : `first calendar whose writable is true`;
  const r = await osa(`${asDate("s", s)}\n${asDate("e", e)}\ntell application "Calendar"\nset c to ${cal}\nset ev to make new event at end of events of c with properties {summary:${q(t)}, start date:s, end date:e}\nreturn uid of ev\nend tell`, 20000);
  if (!r.ok) return permissionHint(r.err, "Calendars");
  log({ tool: "create_event", title: t, start: s.toISOString(), end: e.toISOString(), uid: r.out });
  const v = await osa(`tell application "Calendar" to return summary of (first event of (${cal}) whose uid is ${q(r.out)})`, 15000);
  return v.ok && v.out === t ? `Added "${t}" on ${human(s)} – ${e.toTimeString().slice(0, 5)} (verified in Calendar).` : "I created the event but couldn't read it back to verify.";
}
async function listEvents({ from, days = 1 }) {
  const s = from ? parseLocal(from) : new Date(new Date().setHours(0, 0, 0, 0)), e = new Date(s.getTime() + Math.max(1, Math.min(31, days)) * 864e5);
  const r = await osa(`${asDate("s", s)}\n${asDate("e", e)}\ntell application "Calendar"\nset out to ""\nrepeat with c in calendars\nrepeat with ev in (events of c whose start date ≥ s and start date < e)\nset out to out & ((start date of ev) as string) & " — " & summary of ev & linefeed\nend repeat\nend repeat\nreturn out\nend tell`, 30000);
  if (!r.ok) return permissionHint(r.err, "Calendars");
  return r.out ? `Events from ${human(s)}:\n${r.out}` : `Nothing in your calendar for that period.`;
}
const timers = new Map(); let onTimer = () => {};
function setTimer({ minutes, label }) {
  const m = Number(minutes); if (!(m > 0 && m <= 24 * 60)) return "Timers can be 1 minute to 24 hours.";
  const id = crypto.randomUUID().slice(0, 8), at = Date.now() + m * 60e3, what = String(label || "Timer").slice(0, 80);
  timers.set(id, { at, what, h: setTimeout(() => { timers.delete(id); new Notification({ title: "Nour ⏰", body: what }).show(); onTimer(what); log({ tool: "timer_done", what }); }, m * 60e3) });
  log({ tool: "set_timer", minutes: m, what });
  return `Timer set for ${m} min (${what}). Note: Nour's timers only ring while Nour is running; for alarms, I use Reminders.`;
}

// ------------------------------------------------------------------ media, screen
async function spotify({ action, query }) {
  const acts = { play: "play", pause: "pause", next: "next track", previous: "previous track", toggle: "playpause" };
  if (action === "search") { const r = await exec("open", [`spotify:search:${encodeURIComponent(String(query || "").slice(0, 100))}`]); return r.ok ? `Searching Spotify for "${query}".` : "Spotify doesn't seem to be installed."; }
  if (!acts[action]) return "Spotify actions: play, pause, next, previous, toggle, search.";
  const r = await osa(`tell application "Spotify" to ${acts[action]}`);
  if (!r.ok) return permissionHint(r.err, "Spotify");
  const now = await osa(`tell application "Spotify" to if player state is playing then return (name of current track) & " — " & (artist of current track)`);
  return now.out ? `Spotify: ${action}. Now playing ${now.out}.` : `Spotify: ${action} done.`;
}
async function screenshot() {
  const file = path.join(app.getPath("temp"), `nour-screen-${Date.now()}.png`);
  const r = await exec("screencapture", ["-x", "-C", file], 15000);
  if (!r.ok || !fs.existsSync(file) || fs.statSync(file).size < 1000) return { text: "I need Screen Recording permission: System Settings → Privacy & Security → Screen & System Audio Recording → turn on Nour." };
  return { text: "Screenshot taken.", file };
}

// ------------------------------------------------------------------ registry (what Claude can call)
const obj = (props, req = []) => ({ type: "object", properties: props, required: req, additionalProperties: false });
const S = d => ({ type: "string", description: d });
const TOOLS = [
  ["open_app", "Open an app on the Mac and verify it started (e.g. Safari, WhatsApp, Spotify, Notes).", obj({ name: S("App name as in /Applications") }, ["name"]), openApp],
  ["quit_app", "Quit an app (asks the user first).", obj({ name: S("App name") }, ["name"]), quitApp],
  ["list_open_apps", "List the apps currently open.", obj({}), listApps],
  ["switch_to_app", "Bring an app to the front.", obj({ name: S("App name") }, ["name"]), switchApp],
  ["window_action", "Minimize, hide, zoom or make full screen the front window of an app (needs Accessibility permission).", obj({ app: S("App name"), action: { type: "string", enum: ["minimize", "hide", "fullscreen", "zoom"] } }, ["app", "action"]), windowAction],
  ["find_files", "Search the user's files (Spotlight) by name or content.", obj({ query: S("What to look for"), folder: S("Optional folder, e.g. ~/Documents") }, ["query"]), findFiles],
  ["open_file", "Open a file or folder in its default app.", obj({ path: S("Path, e.g. ~/Documents/notes.pdf") }, ["path"]), openFile],
  ["read_document", "Read the text of a PDF, Word, RTF, text or Markdown file so you can summarize or explain it.", obj({ path: S("Path to the file") }, ["path"]), readDocument],
  ["create_folder", "Create a folder.", obj({ path: S("New folder path, e.g. ~/Documents/Chemistry") }, ["path"]), createFolder],
  ["move_file", "Move or rename a file/folder (never overwrites).", obj({ from: S("Current path"), to: S("New path or destination folder") }, ["from", "to"]), moveFile],
  ["copy_file", "Copy a file/folder (never overwrites).", obj({ from: S("Path"), to: S("Destination path or folder") }, ["from", "to"]), copyFile],
  ["move_to_trash", "Move a file/folder to the Trash (asks the user first; restorable).", obj({ path: S("Path") }, ["path"]), trashFile],
  ["organize_folder", "Sort the loose files of a folder (default ~/Downloads) into subfolders by type (asks first; keeps an undo list).", obj({ folder: S("Folder, e.g. ~/Downloads or ~/Desktop") }), organizeFolder],
  ["find_duplicates", "Find identical files in a folder (reports only, deletes nothing).", obj({ folder: S("Folder, default ~/Downloads") }), findDuplicates],
  ["create_reminder", "Create a reminder with an alert in Apple Reminders (also used for alarms like 'wake me up at 6'). Dates in the user's local time.", obj({ title: S("What to remind"), due: S("Local date-time YYYY-MM-DDTHH:MM"), list: S("Optional Reminders list") }, ["title", "due"]), createReminder],
  ["list_reminders", "List open reminders due in the next N days.", obj({ days: { type: "integer", minimum: 1, maximum: 60 } }), listReminders],
  ["create_event", "Add an event to Apple Calendar. Confirm with the user first if the date or time is ambiguous.", obj({ title: S("Event name"), start: S("Local start YYYY-MM-DDTHH:MM"), end: S("Optional local end YYYY-MM-DDTHH:MM"), calendar: S("Optional calendar name") }, ["title", "start"]), createEvent],
  ["list_events", "List calendar events from a day (default today) for N days.", obj({ from: S("Optional local date YYYY-MM-DD"), days: { type: "integer", minimum: 1, maximum: 31 } }), listEvents],
  ["set_timer", "Start a countdown timer (rings while Nour is running).", obj({ minutes: { type: "number" }, label: S("What it's for") }, ["minutes"]), setTimer],
  ["spotify", "Control Spotify: play, pause, next, previous, toggle, or search for music.", obj({ action: { type: "string", enum: ["play", "pause", "next", "previous", "toggle", "search"] }, query: S("For search: song, artist or playlist") }, ["action"]), spotify],
];
const HANDLERS = Object.fromEntries(TOOLS.map(([n, , , h]) => [n, h]));
const schemas = () => TOOLS.map(([name, description, input_schema]) => ({ name, description, input_schema }));

async function runTool(name, input) {
  if (stopped) return "Stopped by the user.";
  const h = HANDLERS[name]; if (!h) return null;          // not a Mac tool
  const t0 = Date.now();
  let result;
  try { result = await h(input || {}); } catch (e) { result = `Error: ${e.message}`; }
  log({ tool: name, input, result: String(result).slice(0, 300), ms: Date.now() - t0 });
  return result;
}

/** Other modules (memory, comms, LMS, ERP) register their tools here and share the same helpers. */
function extend(list) { for (const t of list) { TOOLS.push(t); HANDLERS[t[0]] = t[3]; } }
const helpers = { exec: (...a) => exec(...a), osa: (...a) => osa(...a), jxa: (...a) => jxa(...a), confirm: (...a) => confirm(...a), q, log, sleep,
  asDate, parseLocal, human, permissionHint, isRunning, cleanName, safePath, obj, S, isStopped: () => stopped, HOME };
module.exports = { extend, helpers, setLaunchHooks: (walk, done) => { launchHook = walk; launchDone = done; }, dockIcon, schemas, runTool, recentActivity, stop, resume, screenshot, setParent: w => (parentWindow = w), onTimer: f => (onTimer = f),
  _test: { setExec: f => (exec = f), setConfirm: f => (confirm = f), safePath, parseLocal, asDate, q } };
