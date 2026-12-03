// Nour ↔ the university LMS (Moodle, e.g. https://lms.aun.edu.ng) through Moodle's official web services,
// the same ones the Moodle mobile app uses. Connecting exchanges the username/password ONCE for a token
// (the password is never stored); the token is kept encrypted with the Keychain (secrets.js).
const fs = require("fs");
const path = require("path");
const mac = require("./mac");
const { helpers: H } = mac;
const { obj, S } = H;
const secrets = require("./secrets");

const base = () => String(secrets.getSettings().lmsUrl || "").replace(/\/+$/, "");
const NOT_CONNECTED = "Your LMS isn't connected yet: open Settings → LMS, enter the LMS address, your username and password, and press Connect.";

async function connect(url, username, password) {
  const u = String(url || "").trim().replace(/\/+$/, "");
  const devLocal = !require("electron").app.isPackaged && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u);   // test servers only
  if (!/^https:\/\//.test(u) && !devLocal) throw new Error("The LMS address must start with https://");
  const r = await fetch(`${u}/login/token.php`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password, service: "moodle_mobile_app" }) });
  const j = await r.json().catch(() => ({}));
  if (!j.token) throw new Error(j.error || `The LMS answered ${r.status}. Is mobile-app access enabled on this LMS?`);
  secrets.setSettings({ lmsUrl: u }); secrets.setSecret("lms", j.token);
  const info = await call("core_webservice_get_site_info");
  secrets.setSettings({ lmsUser: info.fullname, lmsUserId: info.userid, lmsSite: info.sitename });
  return `Connected to ${info.sitename} as ${info.fullname}.`;
}
function flat(params, prefix = "", out = {}) {        // Moodle REST wants key[0][name]=… for arrays/objects
  for (const [k, v] of Object.entries(params)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === "object") flat(v, key, out); else if (v !== undefined) out[key] = String(v);
  }
  return out;
}
async function call(fn, params = {}) {
  const token = secrets.getSecret("lms"); if (!token || !base()) throw new Error(NOT_CONNECTED);
  const r = await fetch(`${base()}/webservice/rest/server.php`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: "json", ...flat(params) }) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(`LMS error ${r.status}`);
  if (j.exception) throw new Error(/invalidtoken/i.test(j.errorcode || "") ? "The LMS connection expired: reconnect in Settings → LMS." : j.message || j.errorcode);
  return j;
}
const when = s => new Date(s * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function deadlines({ days = 14 }) {
  try {
    const now = Math.floor(Date.now() / 1000), to = now + Math.max(1, Math.min(90, Number(days) || 14)) * 86400;
    const j = await call("core_calendar_get_action_events_by_timesort", { timesortfrom: now, timesortto: to, limitnum: 50 });
    const ev = j.events || [];
    if (!ev.length) return `No LMS deadlines in the next ${days} days.`;
    return `LMS deadlines (next ${days} days):\n` + ev.map(e => `• ${when(e.timesort)} — ${e.name}${e.course?.fullname ? ` (${e.course.fullname})` : ""}${e.action?.name ? ` [${e.action.name}]` : ""}`).join("\n");
  } catch (e) { return e.message; }
}
async function courseList() {
  const uid = secrets.getSettings().lmsUserId; if (!uid) throw new Error(NOT_CONNECTED);
  return call("core_enrol_get_users_courses", { userid: uid });
}
async function courses() {
  try { const c = await courseList(); return c.length ? "Your courses:\n" + c.map(x => `• ${x.fullname} (${x.shortname})`).join("\n") : "You're not enrolled in any course."; }
  catch (e) { return e.message; }
}
async function findCourse(name) {
  const c = await courseList(), n = String(name || "").toLowerCase();
  const hits = c.filter(x => x.fullname.toLowerCase().includes(n) || x.shortname.toLowerCase().includes(n));
  if (!hits.length) throw new Error(`No course matches "${name}". Your courses: ${c.map(x => x.shortname).join(", ")}.`);
  if (hits.length > 1 && !hits.some(x => x.shortname.toLowerCase() === n)) throw new Error(`Several courses match "${name}": ${hits.map(x => x.shortname).join(", ")}. Which one?`);
  return hits.find(x => x.shortname.toLowerCase() === n) || hits[0];
}
async function courseFilesList(course) {
  const sections = await call("core_course_get_contents", { courseid: course.id });
  const files = [];
  for (const s of sections) for (const m of s.modules || []) for (const f of m.contents || [])
    if (f.type === "file") files.push({ section: s.name, module: m.name, name: f.filename, size: f.filesize, url: f.fileurl, modified: f.timemodified });
  return files;
}
async function files({ course }) {
  try {
    const c = await findCourse(course), f = await courseFilesList(c);
    return f.length ? `${c.fullname}: ${f.length} file(s)\n` + f.slice(0, 60).map(x => `• [${x.section}] ${x.name} (${Math.round(x.size / 1024)} KB)`).join("\n") : `${c.fullname} has no files.`;
  } catch (e) { return e.message; }
}
const safeName = s => String(s).replace(/[\/:*?"<>|\\]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "file";
async function download({ course, file }) {
  try {
    const c = await findCourse(course); let f = await courseFilesList(c);
    if (file) f = f.filter(x => x.name.toLowerCase().includes(String(file).toLowerCase()));
    if (!f.length) return file ? `No file matching "${file}" in ${c.fullname}.` : `${c.fullname} has no files.`;
    const dir = path.join(H.HOME, "Documents", "LMS", safeName(c.shortname));
    if (f.length > 5 && !(await H.confirm(`Download ${f.length} files from ${c.fullname}?`, `They go to ~/Documents/LMS/${safeName(c.shortname)}`, "Download"))) return "Cancelled.";
    const token = secrets.getSecret("lms"); let ok = 0, skipped = 0;
    for (const x of f) {
      if (H.isStopped()) break;
      const to = path.join(dir, safeName(x.section), safeName(x.name));
      if (fs.existsSync(to) && fs.statSync(to).size === x.size) { skipped++; continue; }
      const r = await fetch(x.url + (x.url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token));
      if (!r.ok) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
      if (fs.statSync(to).size > 0) ok++;
    }
    H.log({ tool: "lms_download", course: c.shortname, ok, skipped });
    return `Downloaded ${ok} file(s)${skipped ? `, ${skipped} already there` : ""} to ~/Documents/LMS/${safeName(c.shortname)} (verified on disk).`;
  } catch (e) { return e.message; }
}
/** deadlines in the next N hours, as data (for the proactive nudge) */
async function soon(hours = 24) {
  const now = Math.floor(Date.now() / 1000);
  const j = await call("core_calendar_get_action_events_by_timesort", { timesortfrom: now, timesortto: now + hours * 3600, limitnum: 20 });
  return (j.events || []).map(e => ({ id: e.id || e.name, name: e.name, course: e.course?.fullname || "", at: e.timesort * 1000 }));
}
const connected = () => !!(secrets.hasSecret("lms") && base());

mac.extend([
  ["lms_deadlines", "Upcoming deadlines and assignments from the university LMS (Moodle).", obj({ days: { type: "integer", minimum: 1, maximum: 90 } }), deadlines],
  ["lms_courses", "List the user's LMS courses.", obj({}), courses],
  ["lms_course_files", "List the files (lecture notes, slides…) of an LMS course.", obj({ course: S("Course name or short code") }, ["course"]), files],
  ["lms_download", "Download an LMS course's files (or the ones matching a name) to ~/Documents/LMS.", obj({ course: S("Course name or code"), file: S("Optional part of a file name") }, ["course"]), download],
]);
module.exports = { connect, deadlines, connected, call, soon };
