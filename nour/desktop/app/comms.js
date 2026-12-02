// Nour's communication & secretary tools: email (Apple Mail), contacts, WhatsApp (WhatsApp Desktop via its
// official links + Accessibility), calls (iPhone via Continuity), unread counts, reading/clicking/typing in apps,
// recurring events, reminder edits, weather, and the daily briefing.
// Rules: nothing is sent, called, clicked-to-delete or typed without the user's confirmation in a native dialog;
// results are verified where macOS lets us; everything goes to the activity log (mac.js).
const { clipboard } = require("electron");
const mac = require("./mac");
const { helpers: H } = mac;
const { obj, S, q } = H;

const js = v => JSON.stringify(v);                                // safe literal for JXA scripts
async function jxaJSON(script, timeout = 30000) {
  const r = await H.jxa(script, timeout);
  if (!r.ok) throw new Error(/not allowed|not authori[sz]ed|-1743|-1719|assistive/i.test(r.err) ? "PERMISSION" : r.err.slice(0, 300));
  try { return JSON.parse(r.out || "null"); } catch { throw new Error("unexpected answer: " + r.out.slice(0, 200)); }
}
const perm = (e, what) => e.message === "PERMISSION" ? H.permissionHint("not authorized", what) : `That didn't work: ${e.message}`;
const short = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// ================================================================ EMAIL (Apple Mail: Gmail, iCloud, Outlook… added in Internet Accounts)
const MAIL_SETUP = "To use email, add your account to Apple Mail once: System Settings → Internet Accounts → Google (or your provider) → turn on Mail, then open Mail.";
async function mailUnread({ limit = 10 }) {
  const n = Math.max(1, Math.min(25, Number(limit) || 10));
  try {
    const r = await jxaJSON(`const M = Application('Mail'); if (M.accounts().length === 0) JSON.stringify({noAccount: true}); else {
      const ms = M.inbox.messages.whose({readStatus: false})().slice(0, ${n});
      JSON.stringify({ total: M.inbox.unreadCount(), items: ms.map(m => ({ id: m.id(), from: m.sender(), subject: m.subject(), date: m.dateReceived().toISOString(), preview: (m.content() || '').slice(0, 240) })) }); }`, 45000);
    if (r.noAccount) return MAIL_SETUP;
    if (!r.total) return "No unread emails in your inbox.";
    return `${r.total} unread email(s). Latest:\n` + r.items.map(m => `• id ${m.id} | ${m.date.slice(0, 16).replace("T", " ")} | ${m.from} | ${m.subject}\n  ${short(m.preview, 200)}`).join("\n");
  } catch (e) { return perm(e, "Mail"); }
}
async function mailSearch({ query, limit = 10 }) {
  const qy = String(query || "").trim(); if (!qy) return "What should I search for?";
  try {
    const r = await jxaJSON(`const M = Application('Mail'); const ms = M.inbox.messages.whose({_or: [{subject: {_contains: ${js(qy)}}}, {sender: {_contains: ${js(qy)}}}]})().slice(0, ${Math.min(20, Number(limit) || 10)});
      JSON.stringify(ms.map(m => ({ id: m.id(), from: m.sender(), subject: m.subject(), date: m.dateReceived().toISOString(), read: m.readStatus(), att: m.mailAttachments().length })))`, 60000);
    return r.length ? `Found ${r.length}:\n` + r.map(m => `• id ${m.id} | ${m.date.slice(0, 10)} | ${m.from} | ${m.subject}${m.att ? ` | ${m.att} attachment(s)` : ""}${m.read ? "" : " | unread"}`).join("\n") : `No email in your inbox matches "${qy}".`;
  } catch (e) { return perm(e, "Mail"); }
}
async function mailRead({ id }) {
  try {
    const r = await jxaJSON(`const M = Application('Mail'); const m = M.inbox.messages.whose({id: ${Number(id)}})()[0]; if (!m) JSON.stringify(null); else
      JSON.stringify({ from: m.sender(), to: m.toRecipients().map(x => x.address()), subject: m.subject(), date: m.dateReceived().toISOString(), body: (m.content() || '').slice(0, 12000), att: m.mailAttachments().map(a => a.name()) })`);
    if (!r) return `No email with id ${id} in your inbox.`;
    return `From: ${r.from}\nTo: ${r.to.join(", ")}\nDate: ${r.date}\nSubject: ${r.subject}\nAttachments: ${r.att.join(", ") || "none"}\n\n${r.body}`;
  } catch (e) { return perm(e, "Mail"); }
}
async function mailSaveAttachments({ id }) {
  const dir = require("path").join(H.HOME, "Downloads", "Nour Attachments"); require("fs").mkdirSync(dir, { recursive: true });
  const r = await H.osa(`tell application "Mail"\nset m to first message of inbox whose id is ${Number(id)}\nset out to ""\nrepeat with a in mail attachments of m\nset p to ${q(dir + "/")} & (name of a)\nsave a in POSIX file p\nset out to out & name of a & linefeed\nend repeat\nreturn out\nend tell`, 60000);
  if (!r.ok) return H.permissionHint(r.err, "Mail");
  const saved = r.out.split("\n").filter(Boolean).filter(n => require("fs").existsSync(require("path").join(dir, n)));
  return saved.length ? `Saved ${saved.length} attachment(s) to ~/Downloads/Nour Attachments (verified): ${saved.join(", ")}` : "That email has no attachments I could save.";
}
const validEmail = a => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(a);
async function mailDraft({ to, subject, body, reply_to_id }) {
  const toList = String(to || "").split(/[,;]\s*/).filter(Boolean);
  if (!reply_to_id && (!toList.length || !toList.every(validEmail))) return "I need valid email address(es) to write to.";
  const script = reply_to_id
    ? `tell application "Mail"\nset m to first message of inbox whose id is ${Number(reply_to_id)}\nset r to reply m with opening window\nset content of r to ${q(body || "")} & return & return & content of r\nactivate\nend tell`
    : `tell application "Mail"\nset m to make new outgoing message with properties {subject:${q(subject || "")}, content:${q(body || "")} & return, visible:true}\ntell m\n${toList.map(a => `make new to recipient at end of to recipients with properties {address:${q(a)}}`).join("\n")}\nend tell\nactivate\nend tell`;
  const r = await H.osa(script, 30000);
  return r.ok ? "The draft is open in Mail for you to check and send (nothing was sent)." : H.permissionHint(r.err, "Mail");
}
async function mailSend({ to, subject, body, reply_to_id }) {
  const toList = String(to || "").split(/[,;]\s*/).filter(Boolean);
  if (!reply_to_id && (!toList.length || !toList.every(validEmail))) return "I need valid email address(es).";
  if (!String(body || "").trim()) return "The email is empty.";
  const ok = await H.confirm("Send this email?", `${reply_to_id ? "Reply to email id " + reply_to_id : "To: " + toList.join(", ")}\nSubject: ${subject || "(reply)"}\n\n${short(body, 900)}`, "Send");
  if (!ok) return "Not sent: the user cancelled.";
  const subj = reply_to_id ? null : String(subject || "");
  const script = reply_to_id
    ? `tell application "Mail"\nset m to first message of inbox whose id is ${Number(reply_to_id)}\nset r to reply m without opening window\nset content of r to ${q(body)} & return & return & content of r\nset s to subject of r\nsend r\nreturn s\nend tell`
    : `tell application "Mail"\nset m to make new outgoing message with properties {subject:${q(subj)}, content:${q(body)} & return, visible:false}\ntell m\n${toList.map(a => `make new to recipient at end of to recipients with properties {address:${q(a)}}`).join("\n")}\nend tell\nsend m\nreturn ${q(subj)}\nend tell`;
  const r = await H.osa(script, 30000);
  if (!r.ok) return H.permissionHint(r.err, "Mail");
  H.log({ tool: "mail_send", to: toList, subject: r.out });
  for (let i = 0; i < 20; i++) {                    // verified when it has left the Outbox
    await H.sleep(1000);
    const o = await H.jxa(`Application('Mail').outbox.messages.whose({subject: ${js(r.out)}})().length`);
    if (o.ok && o.out === "0") return `Email "${r.out}" sent (verified: it left the Outbox).`;
  }
  return `I pressed Send, but "${r.out}" is still in the Outbox (no connection?). Mail will retry.`;
}

// ================================================================ CONTACTS, PHONE NUMBERS
async function findContacts(name) {
  return jxaJSON(`const C = Application('Contacts'); JSON.stringify(C.people.whose({name: {_contains: ${js(String(name))}}})().slice(0, 8).map(p => ({ name: p.name(),
    phones: p.phones().map(x => ({ label: (x.label() || '').replace(/[_$!<>]/g, ''), value: x.value() })), emails: p.emails().map(e => e.value()) })))`);
}
async function contactsFind({ name }) {
  const n = String(name || "").trim(); if (!n) return "Who should I look for?";
  try {
    const r = await findContacts(n);
    return r.length ? r.map(p => `${p.name}: ${p.phones.map(x => `${x.value}${x.label ? ` (${x.label})` : ""}`).join(", ") || "no phone"}${p.emails.length ? " | " + p.emails.join(", ") : ""}`).join("\n") : `No contact matching "${n}".`;
  } catch (e) { return perm(e, "Contacts"); }
}
/** international digits for wa.me / tel: (uses the default country code for local numbers starting with 0) */
function normalizePhone(p) {
  let s = String(p || "").trim(); const plus = s.startsWith("+") || s.startsWith("00");
  s = s.replace(/\D/g, ""); if (s.startsWith("00")) s = s.slice(2);
  if (!plus && s.startsWith("0")) { const cc = String(require("./secrets").getSettings().countryCode || "").replace(/\D/g, ""); if (!cc) return null; s = cc + s.slice(1); }
  return s.length >= 8 && s.length <= 15 ? s : null;
}
/** a name or a number → {name, phone} (asks to be more precise when several contacts match) */
async function resolvePerson(who) {
  const w = String(who || "").trim(); if (!w) throw new Error("Who?");
  if (/^[+\d][\d\s().-]{6,}$/.test(w)) { const ph = normalizePhone(w); if (!ph) throw new Error("That number needs a country code (or set your country code in Settings)."); return { name: w, phone: ph }; }
  let r; try { r = await findContacts(w); } catch (e) { throw new Error(e.message === "PERMISSION" ? H.permissionHint("not authorized", "Contacts") : e.message); }
  const withPhone = r.filter(p => p.phones.length);
  if (!withPhone.length) throw new Error(r.length ? `${r[0].name} has no phone number in Contacts.` : `I can't find "${w}" in your Contacts.`);
  if (withPhone.length > 1 && !withPhone.some(p => p.name.toLowerCase() === w.toLowerCase())) throw new Error(`Several contacts match "${w}": ${withPhone.map(p => p.name).join(", ")}. Which one?`);
  const p = withPhone.find(p => p.name.toLowerCase() === w.toLowerCase()) || withPhone[0];
  const mobile = p.phones.find(x => /mobile|iphone|cell|whatsapp/i.test(x.label)) || p.phones[0];
  const ph = normalizePhone(mobile.value); if (!ph) throw new Error(`${p.name}'s number ${mobile.value} has no country code. Set your country code in Settings.`);
  return { name: p.name, phone: ph };
}

// ================================================================ READING THE SCREEN OF AN APP (Accessibility)
async function windowTexts(appName, max = 8000) {
  const target = appName ? `process ${q(H.cleanName(appName))}` : `(first process whose frontmost is true)`;
  const r = await H.osa(`tell application "System Events" to tell ${target}
set out to (name as text) & linefeed
repeat with e in (entire contents of window 1)
try
set rl to role of e
if rl is "AXStaticText" or rl is "AXTextArea" or rl is "AXTextField" then
set v to value of e
if v is not missing value and v is not "" then set out to out & v & linefeed
else if rl is "AXButton" then
set d to description of e
if d is not missing value and d is not "" then set out to out & "[button: " & d & "]" & linefeed
end if
end try
end repeat
return out
end tell`, 45000);
  if (!r.ok) throw new Error(/not allowed|assistive|-1719|-1743/i.test(r.err) ? "PERMISSION" : /Invalid index|window 1/i.test(r.err) ? "NOWINDOW" : r.err.slice(0, 200));
  return r.out.slice(0, max);
}
async function readWindow({ app }) {
  try { return "Visible text in " + await windowTexts(app); }
  catch (e) { return e.message === "PERMISSION" ? H.permissionHint("assistive", "Accessibility") : e.message === "NOWINDOW" ? `${app || "That app"} has no open window.` : `I couldn't read it: ${e.message}`; }
}

// ================================================================ WHATSAPP (WhatsApp Desktop; personal accounts have no official API)
const WA_SETUP = "WhatsApp Desktop isn't installed. Get it from the Mac App Store, link it to your phone, then ask me again.";
async function waInstalled() { const r = await H.exec("mdfind", ["kMDItemCFBundleIdentifier == 'net.whatsapp.WhatsApp' || kMDItemCFBundleIdentifier == 'desktop.WhatsApp'"]); return !r.ok || !!r.out; }
async function dockBadges() {
  const r = await H.osa(`tell application "System Events" to tell process "Dock"
set out to ""
repeat with e in UI elements of list 1
try
set b to value of attribute "AXStatusLabel" of e
if b is not missing value and b is not "" then set out to out & name of e & ": " & b & linefeed
end try
end repeat
return out
end tell`);
  if (!r.ok) throw new Error(/assistive|not allowed|-1719|-1743/i.test(r.err) ? "PERMISSION" : r.err);
  return r.out.split("\n").filter(Boolean).map(l => { const i = l.lastIndexOf(": "); return { app: l.slice(0, i), count: l.slice(i + 2) }; });
}
async function waUnread() {
  if (!(await waInstalled())) return WA_SETUP;
  try {
    const b = (await dockBadges()).find(x => /whatsapp/i.test(x.app));
    let chats = "";
    if (await H.isRunning("WhatsApp")) { try { chats = await windowTexts("WhatsApp", 6000); } catch { /* window closed or no permission */ } }
    return `WhatsApp unread: ${b ? b.count : "0 (no badge)"}.` + (chats ? `\nWhat the WhatsApp window shows (chat list, experimental screen reading):\n${chats}` : "\nOpen WhatsApp if you want me to read the chat list.");
  } catch (e) { return e.message === "PERMISSION" ? H.permissionHint("assistive", "Accessibility") : `That didn't work: ${e.message}`; }
}
async function waOpenChat({ to }) {
  if (!(await waInstalled())) return WA_SETUP;
  try { const p = await resolvePerson(to); const r = await H.exec("open", [`whatsapp://send?phone=${p.phone}`]); return r.ok ? `Opened your WhatsApp chat with ${p.name}.` : `Couldn't open WhatsApp: ${r.err}`; }
  catch (e) { return e.message; }
}
async function waReadChat({ to }) {
  if (!(await waInstalled())) return WA_SETUP;
  try {
    if (to) { const p = await resolvePerson(to); await H.exec("open", [`whatsapp://send?phone=${p.phone}`]); await H.sleep(2500); }
    return "Visible WhatsApp conversation (experimental screen reading):\n" + await windowTexts("WhatsApp", 8000);
  } catch (e) { return e.message === "PERMISSION" ? H.permissionHint("assistive", "Accessibility") : e.message; }
}
async function waSend({ to, message }) {
  const msg = String(message || "").trim(); if (!msg) return "What should the message say?";
  if (!(await waInstalled())) return WA_SETUP;
  let p; try { p = await resolvePerson(to); } catch (e) { return e.message; }
  if (!(await H.confirm(`Send this WhatsApp message to ${p.name}?`, `To: ${p.name} (+${p.phone})\n\n${short(msg, 900)}`, "Send"))) return "Not sent: the user cancelled.";
  const r = await H.exec("open", [`whatsapp://send?phone=${p.phone}&text=${encodeURIComponent(msg)}`]);
  if (!r.ok) return `Couldn't open WhatsApp: ${r.err}`;
  await H.sleep(3000);
  await H.osa(`tell application "WhatsApp" to activate`); await H.sleep(600);
  const k = await H.osa(`tell application "System Events" to tell process "WhatsApp" to key code 36`);   // Return = send
  if (!k.ok) return `The message is typed in your chat with ${p.name}, but I couldn't press Send: ${H.permissionHint(k.err, "Accessibility")} You can press Return yourself.`;
  H.log({ tool: "whatsapp_send", to: p.name, phone: p.phone, chars: msg.length });
  await H.sleep(1500);
  try { const seen = await windowTexts("WhatsApp", 20000); if (seen.includes(msg.slice(0, 40))) return `Sent to ${p.name} on WhatsApp (verified: the message shows in the chat).`; } catch { /* can't read: unverified */ }
  return `I pressed Send in your chat with ${p.name}, but couldn't verify it on screen. Please glance at WhatsApp.`;
}

// ================================================================ CALLS (via iPhone with Continuity, or FaceTime)
async function call({ to, kind = "phone" }) {
  let p; try { p = await resolvePerson(to); } catch (e) { return e.message; }
  const scheme = kind === "facetime_audio" ? "facetime-audio" : kind === "facetime_video" ? "facetime" : "tel";
  if (!(await H.confirm(`Call ${p.name}?`, `+${p.phone} (${kind === "phone" ? "phone call through your iPhone" : kind.replace("_", " ")})`, "Call"))) return "Call cancelled.";
  const r = await H.exec("open", [`${scheme}://+${p.phone}`]);
  H.log({ tool: "call", to: p.name, kind });
  return r.ok ? `Calling ${p.name}: macOS shows the call window (for phone calls your iPhone must be nearby with "Calls on Other Devices" on).` : `Couldn't start the call: ${r.err}`;
}

// ================================================================ NOTIFICATIONS / UNREAD (what macOS lets apps see)
async function notifications() {
  const out = [];
  try { const b = await dockBadges(); out.push(b.length ? "Unread badges: " + b.map(x => `${x.app} ${x.count}`).join(", ") : "No unread badges in the Dock."); }
  catch (e) { out.push(e.message === "PERMISSION" ? "Badges: " + H.permissionHint("assistive", "Accessibility") : "Badges: unavailable."); }
  out.push("Note: macOS doesn't let apps read other apps' notification history, so this is unread counts (Dock badges), plus email/calendar/reminders when asked.");
  return out.join("\n");
}

// ================================================================ CONTROLLING OTHER APPS (Accessibility)
const RISKY = /delete|remove|erase|empty|trash|quit|close|send|buy|purchase|pay|order|confirm|submit|unsubscribe|sign out|log ?out|format|reset|supprimer|envoyer|payer|acheter/i;
async function activate(appName) { if (appName) { await H.osa(`tell application ${q(H.cleanName(appName))} to activate`); await H.sleep(400); } }
async function typeText({ text, app }) {
  const t = String(text || ""); if (!t) return "Nothing to type.";
  if (!(await H.confirm(`Type this${app ? " in " + app : ""}?`, short(t, 900), "Type"))) return "Not typed: the user cancelled.";
  await activate(app || null);
  const old = String(clipboard.readText() ?? ""); clipboard.writeText(t);     // paste: works with accents and emojis
  const r = await H.osa(`tell application "System Events" to keystroke "v" using command down`);
  await H.sleep(300); if (old) clipboard.writeText(old); else clipboard.clear();   // put the user's clipboard back
  return r.ok ? `Typed ${t.length} characters${app ? " in " + app : ""}.` : H.permissionHint(r.err, "Accessibility");
}
const KEYS = { return: 36, enter: 76, tab: 48, escape: 53, space: 49, delete: 51, up: 126, down: 125, left: 123, right: 124, pageup: 116, pagedown: 121, home: 115, end: 119 };
const CMD_OK = /^[acvxzsnftlrpk]$/;                                               // no cmd+q / cmd+w / cmd+delete
async function pressKeys({ keys, app }) {
  const k = String(keys || "").toLowerCase().replace(/\s/g, ""), parts = k.split("+"), key = parts.pop(), mods = parts;
  const using = mods.map(m => ({ cmd: "command down", command: "command down", shift: "shift down", option: "option down", alt: "option down", ctrl: "control down", control: "control down" })[m]);
  if (using.some(u => !u)) return "Modifiers allowed: cmd, shift, option, ctrl.";
  if (mods.includes("cmd") || mods.includes("command")) { if (!CMD_OK.test(key)) return "For safety I only use cmd with a, c, v, x, z, s, n, f, t, l, r, p, k."; }
  const action = KEYS[key] !== undefined ? `key code ${KEYS[key]}` : /^[a-z0-9]$/.test(key) ? `keystroke ${q(key)}` : null;
  if (!action) return `Unknown key "${key}".`;
  await activate(app);
  const r = await H.osa(`tell application "System Events" to ${action}${using.length ? ` using {${using.join(", ")}}` : ""}`);
  return r.ok ? `Pressed ${keys}${app ? " in " + app : ""}.` : H.permissionHint(r.err, "Accessibility");
}
async function clickMenu({ app, menu, item, submenu }) {
  const a = H.cleanName(app); if (!a || !menu || !item) return "I need the app, the menu and the item.";
  if (RISKY.test(`${item} ${submenu || ""}`) && !(await H.confirm(`Click "${menu} → ${item}${submenu ? " → " + submenu : ""}" in ${a}?`, "This menu item can change or remove things.", "Click"))) return "Cancelled.";
  await activate(a);
  const path = submenu ? `menu item ${q(submenu)} of menu ${q(item)} of menu item ${q(item)} of menu ${q(menu)} of menu bar item ${q(menu)} of menu bar 1`
    : `menu item ${q(item)} of menu ${q(menu)} of menu bar item ${q(menu)} of menu bar 1`;
  const r = await H.osa(`tell application "System Events" to tell process ${q(a)} to click ${path}`);
  return r.ok ? `Clicked ${menu} → ${item}${submenu ? " → " + submenu : ""} in ${a}.` : /Can.t get/i.test(r.err) ? `I can't find that menu item in ${a}.` : H.permissionHint(r.err, "Accessibility");
}
async function clickButton({ app, name }) {
  const a = H.cleanName(app), n = String(name || "").trim(); if (!a || !n) return "I need the app and the button's name.";
  if (RISKY.test(n) && !(await H.confirm(`Click "${n}" in ${a}?`, "This button can send, delete, buy or close something.", "Click"))) return "Cancelled.";
  await activate(a);
  const r = await H.osa(`tell application "System Events" to tell process ${q(a)}
repeat with e in (entire contents of window 1)
try
if role of e is "AXButton" and ((name of e is ${q(n)}) or (description of e is ${q(n)}) or (title of e is ${q(n)})) then
click e
return "ok"
end if
end try
end repeat
return "none"
end tell`, 45000);
  if (!r.ok) return H.permissionHint(r.err, "Accessibility");
  return r.out === "ok" ? `Clicked "${n}" in ${a}.` : `I can't see a button called "${n}" in ${a}'s window.`;
}
const clipGet = () => { const t = clipboard.readText(); return t ? "Clipboard:\n" + t.slice(0, 6000) : "The clipboard has no text."; };
const clipSet = ({ text }) => { clipboard.writeText(String(text || "")); return clipboard.readText() === String(text || "") ? "Copied to the clipboard (verified)." : "Couldn't set the clipboard."; };

// ================================================================ RECURRING EVENTS, REMINDER CHANGES
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
async function recurringEvent({ title, start, repeat, until, minutes = 60, alert_minutes_before = 0 }) {
  const t = String(title || "").trim(); if (!t) return "What's it called?";
  const s = H.parseLocal(start), e = new Date(s.getTime() + Math.max(5, Math.min(24 * 60, Number(minutes) || 60)) * 60e3);
  const rules = { daily: "FREQ=DAILY", weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly: `FREQ=WEEKLY;BYDAY=${DAYS[s.getDay()]}`, monthly: "FREQ=MONTHLY" };
  if (!rules[repeat]) return "Repeat can be daily, weekdays, weekly or monthly.";
  let rule = rules[repeat];
  if (until) { const u = H.parseLocal(until); rule += `;UNTIL=${u.getFullYear()}${String(u.getMonth() + 1).padStart(2, "0")}${String(u.getDate()).padStart(2, "0")}T235959Z`; }
  const alertMin = Math.max(0, Math.min(1440, Number(alert_minutes_before) || 0));
  const r = await H.osa(`${H.asDate("s", s)}\n${H.asDate("e", e)}\ntell application "Calendar"\nset c to first calendar whose writable is true\nset ev to make new event at end of events of c with properties {summary:${q(t)}, start date:s, end date:e, recurrence:${q(rule)}}\nmake new sound alarm at end of sound alarms of ev with properties {trigger interval:${-alertMin}, sound name:"Glass"}\nreturn uid of ev\nend tell`, 30000);
  if (!r.ok) return H.permissionHint(r.err, "Calendars");
  H.log({ tool: "recurring_event", title: t, rule });
  const v = await H.osa(`tell application "Calendar" to return recurrence of (first event of (first calendar whose writable is true) whose uid is ${q(r.out)})`, 20000);
  return v.ok && v.out.includes(rule.split(";")[0]) ? `Repeating "${t}" ${repeat} from ${H.human(s)}${until ? " until " + until : ""}, with an alert${alertMin ? ` ${alertMin} min before` : ""} (verified in Calendar).` : "I created it but couldn't read the repeat rule back to verify.";
}
async function reminderChange({ title, action, due }) {
  const t = String(title || "").trim(); if (!t) return "Which reminder?";
  const find = `(first reminder whose completed is false and name contains ${q(t)})`;
  if (action === "delete" && !(await H.confirm(`Delete the reminder "${t}"?`, "", "Delete"))) return "Kept.";
  let body;
  if (action === "complete") body = `set completed of ${find} to true`;
  else if (action === "delete") body = `delete ${find}`;
  else if (action === "reschedule") { const d = H.parseLocal(due); body = `${H.asDate("d", d)}\nset r to ${find}\nset due date of r to d\nset remind me date of r to d`; }
  else return "Action can be complete, delete or reschedule.";
  const r = await H.osa(`tell application "Reminders"\n${body}\nend tell`, 20000);
  if (!r.ok) return /Can.t get/i.test(r.err) ? `I can't find an open reminder called "${t}".` : H.permissionHint(r.err, "Reminders");
  const left = await H.osa(`tell application "Reminders" to return count of (reminders whose completed is false and name contains ${q(t)})`);
  return `Reminder "${t}": ${action === "reschedule" ? "moved to " + H.human(H.parseLocal(due)) : action + "d"}.${left.ok ? ` (${left.out} open reminder(s) still match that name.)` : ""}`;
}

// ================================================================ WEATHER (Open-Meteo, free, no key)
const WMO = { 0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "cloudy", 45: "fog", 48: "fog", 51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "showers", 81: "showers", 82: "violent showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail" };
async function weather({ city }) {
  const c = String(city || require("./secrets").getSettings().city || "").trim(); if (!c) return "Which city? (You can set your city in Settings.)";
  try {
    const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(c)}&count=1`)).json();
    const p = g.results?.[0]; if (!p) return `I can't find a place called "${c}".`;
    const w = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=2`)).json();
    const d = w.daily;
    return `${p.name}, ${p.country}: now ${Math.round(w.current.temperature_2m)}°C, ${WMO[w.current.weather_code] || "—"}, wind ${Math.round(w.current.wind_speed_10m)} km/h. Today ${Math.round(d.temperature_2m_min[0])}–${Math.round(d.temperature_2m_max[0])}°C, rain chance ${d.precipitation_probability_max[0] ?? "?"}%. Tomorrow ${Math.round(d.temperature_2m_min[1])}–${Math.round(d.temperature_2m_max[1])}°C, ${WMO[d.weather_code[1]] || "—"}.`;
  } catch (e) { return `I couldn't get the weather (no internet?): ${e.message}`; }
}

// ================================================================ DAILY BRIEFING (collects real data; Claude turns it into a short spoken summary)
let extraBriefing = async () => [];           // LMS deadlines etc. plug in here
async function briefing() {
  const memory = require("./memory"), run = (n, i) => mac.runTool(n, i).catch(e => `unavailable: ${e.message}`);
  const timed = (p, ms = 40000) => Promise.race([p, new Promise(r => setTimeout(() => r("unavailable (took too long)"), ms))]);
  const settings = require("./secrets").getSettings();
  const [events, reminders, mail, badges, more, wx] = await Promise.all([
    timed(run("list_events", { days: 1 })), timed(run("list_reminders", { days: 1 })), timed(mailUnread({ limit: 8 })), timed(notifications()),
    timed(extraBriefing()), settings.city ? timed(weather({})) : Promise.resolve(null)]);
  const parts = [`Date: ${new Date().toDateString()}`, `CALENDAR TODAY:\n${events}`, `REMINDERS DUE:\n${reminders}`, `EMAIL:\n${mail}`, `UNREAD COUNTS:\n${badges}`,
    `OPEN TASKS:\n${memory.taskList()}`, ...(Array.isArray(more) ? more : [more]).filter(Boolean)];
  if (wx) parts.push(`WEATHER:\n${wx}`);
  return parts.join("\n\n") + "\n\nSummarize only what is above, most important first. Say clearly if a source was unavailable.";
}

const TOOLS = [
  ["email_unread", "List unread emails in the inbox (Apple Mail: Gmail, iCloud, Outlook… accounts the user added).", obj({ limit: { type: "integer", minimum: 1, maximum: 25 } }), mailUnread],
  ["email_search", "Search inbox emails by sender or subject.", obj({ query: S("Name, address or words in the subject"), limit: { type: "integer" } }, ["query"]), mailSearch],
  ["email_read", "Read one email (by its id from email_unread/email_search) to summarize, translate or reply.", obj({ id: { type: "integer" } }, ["id"]), mailRead],
  ["email_save_attachments", "Save an email's attachments to ~/Downloads/Nour Attachments.", obj({ id: { type: "integer" } }, ["id"]), mailSaveAttachments],
  ["email_draft", "Open a draft in Mail for the user to review (does NOT send). Use reply_to_id to draft a reply.", obj({ to: S("Address(es), comma-separated"), subject: S("Subject"), body: S("Text"), reply_to_id: { type: "integer" } }), mailDraft],
  ["email_send", "Send an email or a reply (the user confirms recipient and text in a dialog first; verified when it leaves the Outbox).", obj({ to: S("Address(es)"), subject: S("Subject"), body: S("Text"), reply_to_id: { type: "integer" } }, ["body"]), mailSend],
  ["contacts_find", "Look up people in Contacts (phones, emails).", obj({ name: S("Name or part of it") }, ["name"]), contactsFind],
  ["whatsapp_unread", "WhatsApp unread count and, if WhatsApp is open, the visible chat list (experimental screen reading).", obj({}), waUnread],
  ["whatsapp_read_chat", "Read the visible messages of a WhatsApp chat (opens the chat with that contact first if given). Experimental screen reading.", obj({ to: S("Optional contact name or number") }), waReadChat],
  ["whatsapp_open_chat", "Open the WhatsApp chat with a contact.", obj({ to: S("Contact name or phone number") }, ["to"]), waOpenChat],
  ["whatsapp_send", "Send a WhatsApp message (the user confirms recipient and text first).", obj({ to: S("Contact name or number"), message: S("The message") }, ["to", "message"]), waSend],
  ["call", "Start a call (the user confirms first): phone call through the user's iPhone, or FaceTime audio/video.", obj({ to: S("Contact name or number"), kind: { type: "string", enum: ["phone", "facetime_audio", "facetime_video"] } }, ["to"]), call],
  ["notifications_summary", "Unread counts of all apps (Dock badges: Mail, WhatsApp, Messages, Slack…).", obj({}), notifications],
  ["read_window", "Read the visible text and buttons of an app's front window (or the frontmost app) to understand or explain what's on it.", obj({ app: S("Optional app name") }), readWindow],
  ["type_text", "Type text into the focused field of an app (user confirms first).", obj({ text: S("Text to type"), app: S("App to type into") }, ["text"]), typeText],
  ["press_keys", "Press a key or shortcut in an app, e.g. return, tab, escape, cmd+c, cmd+v, cmd+f, cmd+t.", obj({ keys: S("e.g. cmd+c"), app: S("Optional app") }, ["keys"]), pressKeys],
  ["click_menu", "Click a menu bar item of an app, e.g. app Safari, menu File, item New Window.", obj({ app: S("App"), menu: S("Menu title"), item: S("Menu item"), submenu: S("Optional submenu item") }, ["app", "menu", "item"]), clickMenu],
  ["click_button", "Click a button in an app's front window by its name (risky buttons need confirmation).", obj({ app: S("App"), name: S("Button name") }, ["app", "name"]), clickButton],
  ["clipboard_read", "Read the text on the clipboard.", obj({}), clipGet],
  ["clipboard_write", "Copy text to the clipboard.", obj({ text: S("Text") }, ["text"]), clipSet],
  ["create_recurring_event", "Create a repeating calendar event with an alert (for recurring reminders like 'every Monday review assignments').", obj({ title: S("Title"), start: S("First occurrence, local YYYY-MM-DDTHH:MM"), repeat: { type: "string", enum: ["daily", "weekdays", "weekly", "monthly"] }, until: S("Optional end date YYYY-MM-DD"), minutes: { type: "integer" }, alert_minutes_before: { type: "integer" } }, ["title", "start", "repeat"]), recurringEvent],
  ["change_reminder", "Complete, delete (asks first) or reschedule an open reminder by (part of) its name.", obj({ title: S("Reminder name"), action: { type: "string", enum: ["complete", "delete", "reschedule"] }, due: S("New local date-time for reschedule") }, ["title", "action"]), reminderChange],
  ["weather", "Current weather and forecast for a city (default: the user's city from Settings).", obj({ city: S("City") }), weather],
  ["daily_briefing", "Collect today's calendar, reminders, unread email, unread counts, open tasks, deadlines and weather, to give the user their briefing.", obj({}), briefing],
];
mac.extend(TOOLS);

/** titles of calendar events starting in the next N minutes (for secretary mode) */
async function eventsSoon(minutes = 15) {
  const r = await H.osa(`set s to current date\nset e to s + (${Math.max(1, Math.min(120, minutes))} * minutes)\ntell application "Calendar"\nset out to ""\nrepeat with c in calendars\nrepeat with ev in (events of c whose start date ≥ s and start date < e)\nset out to out & summary of ev & linefeed\nend repeat\nend repeat\nreturn out\nend tell`, 30000);
  return r.ok ? r.out.split("\n").filter(Boolean) : [];
}
module.exports = { eventsSoon, mailUnread, notifications, dockBadges, briefing, weather, normalizePhone, resolvePerson, setExtraBriefing: f => (extraBriefing = f), RISKY };
