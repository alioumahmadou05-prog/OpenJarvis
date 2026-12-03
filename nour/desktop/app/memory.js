// Nour's long-term memory: a local SQLite database (Electron's built-in node:sqlite, full-text search),
// stored in the app's data folder on this Mac only. The user can list, correct and delete everything.
// Nothing here trains any model; memories are only shown to Claude as context when relevant.
const { app } = require("electron");
const path = require("path");
const { helpers: H } = require("./mac");

let db = null;
function open() {
  if (db) return db;
  const { DatabaseSync } = require("node:sqlite");
  db = new DatabaseSync(path.join(app.getPath("userData"), "nour-memory.sqlite"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, content='memories', content_rowid='id');
    CREATE TRIGGER IF NOT EXISTS m_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts(rowid, text) VALUES (new.id, new.text); END;
    CREATE TRIGGER IF NOT EXISTS m_ad AFTER DELETE ON memories BEGIN INSERT INTO memories_fts(memories_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
    CREATE TRIGGER IF NOT EXISTS m_au AFTER UPDATE ON memories BEGIN INSERT INTO memories_fts(memories_fts, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO memories_fts(rowid, text) VALUES (new.id, new.text); END;
    CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', notes TEXT DEFAULT '', due TEXT, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conversation (id INTEGER PRIMARY KEY, role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS routines (name TEXT PRIMARY KEY, steps TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  if (!db.prepare("SELECT v FROM meta WHERE k = 'routines_seeded'").get()) {     // a few ready-made routines for a lazy morning
    const ins = db.prepare("INSERT OR IGNORE INTO routines(name, steps, updated) VALUES (?, ?, ?)");
    ins.run("good morning", "1. daily_briefing and tell me the most important things. 2. weather for my city. 3. If an LMS deadline is within 3 days, offer a study pack.", new Date().toISOString());
    ins.run("study time", "1. Open Notes. 2. Search Spotify for lo-fi study beats. 3. Set a 50 minute timer called Study session. 4. Say one short motivating line.", new Date().toISOString());
    ins.run("good night", "1. List tomorrow's events and reminders. 2. Set the volume to 20%. 3. Say good night.", new Date().toISOString());
    db.prepare("INSERT INTO meta(k, v) VALUES ('routines_seeded', '1')").run();
  }
  return db;
}
const now = () => new Date().toISOString();
const KINDS = ["preference", "fact", "project", "date", "study", "person"];
// things Nour must never store, even if asked (they belong in the Keychain or nowhere)
const SENSITIVE = /\b(password|passcode|mot de passe|pin code|\bpin\b|cvv|cvc|card number|numéro de carte|iban|seed phrase|private key|secret key|api key|\bsk-[a-z0-9-]{8,}|\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4})/i;

function remember({ text, kind = "fact" }) {
  const t = String(text || "").trim().slice(0, 500); if (!t) return "Nothing to remember.";
  if (SENSITIVE.test(t)) return "I won't store passwords, card numbers, PINs or keys in my memory. (Keys belong in Settings, where they are encrypted.)";
  const k = KINDS.includes(kind) ? kind : "fact";
  const dup = open().prepare("SELECT id FROM memories WHERE lower(text) = lower(?)").get(t);
  if (dup) return `I already remember that (memory #${dup.id}).`;
  const r = open().prepare("INSERT INTO memories(kind, text, created, updated) VALUES (?, ?, ?, ?)").run(k, t, now(), now());
  return `Remembered (memory #${r.lastInsertRowid}, ${k}).`;
}
// prefix search on word stems: "chemistry" also finds "chemical", "assignments" finds "assignment" (EN/FR-friendly)
const STOP = new Set(["the", "and", "for", "with", "about", "what", "help", "please", "les", "des", "une", "pour", "avec", "est", "que", "qui", "dans", "sur", "mon", "mes"]);
const ftsQuery = q => [...new Set((String(q || "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(w => !STOP.has(w)).map(w => w.length > 5 ? w.slice(0, 5) : w))]
  .slice(0, 10).map(w => `"${w}"*`).join(" OR ");
function search(q, limit = 8) {
  const f = ftsQuery(q); if (!f) return [];
  try { return open().prepare(`SELECT m.id, m.kind, m.text, m.updated FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid WHERE memories_fts MATCH ? ORDER BY rank LIMIT ?`).all(f, limit); }
  catch { return []; }
}
function recall({ query }) {
  const rows = search(query, 10);
  return rows.length ? rows.map(r => `#${r.id} [${r.kind}] ${r.text}`).join("\n") : "I don't have anything about that in my memory.";
}
function list({ kind } = {}) {
  const rows = kind ? open().prepare("SELECT * FROM memories WHERE kind = ? ORDER BY updated DESC").all(kind) : open().prepare("SELECT * FROM memories ORDER BY updated DESC").all();
  return rows;
}
function forget({ id }) {
  const r = open().prepare("DELETE FROM memories WHERE id = ?").run(Number(id));
  return r.changes ? `Forgotten (memory #${id}).` : `There is no memory #${id}.`;
}
function correct({ id, text }) {
  const t = String(text || "").trim().slice(0, 500); if (!t) return "What should it say instead?";
  if (SENSITIVE.test(t)) return "I won't store that kind of information.";
  const r = open().prepare("UPDATE memories SET text = ?, updated = ? WHERE id = ?").run(t, now(), Number(id));
  return r.changes ? `Updated memory #${id}.` : `There is no memory #${id}.`;
}
function forgetAll() { open().exec("DELETE FROM memories; DELETE FROM tasks; DELETE FROM conversation;"); return "Everything is forgotten."; }

// ---------------------------------------------------------------- tasks (ongoing / unfinished work)
function taskAdd({ title, due, notes }) {
  const t = String(title || "").trim().slice(0, 200); if (!t) return "What's the task?";
  const r = open().prepare("INSERT INTO tasks(title, notes, due, created, updated) VALUES (?, ?, ?, ?, ?)").run(t, String(notes || "").slice(0, 1000), due ? String(due).slice(0, 20) : null, now(), now());
  return `Task #${r.lastInsertRowid} added: ${t}${due ? ` (due ${due})` : ""}.`;
}
function taskUpdate({ id, status, notes }) {
  const row = open().prepare("SELECT * FROM tasks WHERE id = ?").get(Number(id)); if (!row) return `There is no task #${id}.`;
  const st = ["open", "in_progress", "done", "cancelled"].includes(status) ? status : row.status;
  open().prepare("UPDATE tasks SET status = ?, notes = ?, updated = ? WHERE id = ?").run(st, notes !== undefined ? String(notes).slice(0, 1000) : row.notes, now(), row.id);
  return `Task #${row.id} "${row.title}" is now ${st}.`;
}
function tasks({ all = false } = {}) {
  return open().prepare(`SELECT * FROM tasks ${all ? "" : "WHERE status IN ('open','in_progress')"} ORDER BY COALESCE(due, '9999'), id`).all();
}
const taskList = ({ all } = {}) => { const r = tasks({ all }); return r.length ? r.map(t => `#${t.id} [${t.status}] ${t.title}${t.due ? ` — due ${t.due}` : ""}${t.notes ? ` (${t.notes})` : ""}`).join("\n") : "No open tasks."; };

// ---------------------------------------------------------------- conversation (survives restarts)
function saveTurn(role, text) { open().prepare("INSERT INTO conversation(role, text, at) VALUES (?, ?, ?)").run(role, String(text).slice(0, 4000), now());
  open().exec("DELETE FROM conversation WHERE id NOT IN (SELECT id FROM conversation ORDER BY id DESC LIMIT 200)"); }
function lastTurns(n = 16) { return open().prepare("SELECT role, text FROM conversation ORDER BY id DESC LIMIT ?").all(n).reverse(); }

// ---------------------------------------------------------------- routines: one phrase → several steps ("study time")
const routineSave = ({ name, steps }) => { const n = String(name || "").trim().toLowerCase().slice(0, 60), st = String(steps || "").trim().slice(0, 2000);
  if (!n || !st) return "A routine needs a name and steps."; open().prepare("INSERT INTO routines(name, steps, updated) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET steps = excluded.steps, updated = excluded.updated").run(n, st, now());
  return `Routine "${n}" saved. Say "Nour, ${n}" to run it.`; };
const routines = () => open().prepare("SELECT name, steps FROM routines ORDER BY name").all();
const routineRun = ({ name }) => { const r = open().prepare("SELECT * FROM routines WHERE name = ?").get(String(name || "").trim().toLowerCase());
  return r ? `Routine "${r.name}". Do these steps now, in order, with your tools, then give one short summary:\n${r.steps}` : `No routine called "${name}". Routines: ${routines().map(x => x.name).join(", ")}.`; };
const routineDelete = ({ name }) => { const r = open().prepare("DELETE FROM routines WHERE name = ?").run(String(name || "").trim().toLowerCase()); return r.changes ? `Routine "${name}" deleted.` : `No routine called "${name}".`; };

/** Context given to Claude on every request: preferences, relevant memories, open tasks (kept short). */
function contextFor(userText) {
  const prefs = open().prepare("SELECT id, text FROM memories WHERE kind = 'preference' ORDER BY updated DESC LIMIT 8").all();
  const rel = search(userText, 6).filter(r => !prefs.some(p => p.id === r.id));
  const open_ = tasks().slice(0, 8);
  const parts = [];
  if (prefs.length) parts.push("User preferences:\n" + prefs.map(p => `- #${p.id} ${p.text}`).join("\n"));
  if (rel.length) parts.push("Possibly relevant memories:\n" + rel.map(r => `- #${r.id} [${r.kind}] ${r.text}`).join("\n"));
  if (open_.length) parts.push("Open tasks:\n" + open_.map(t => `- #${t.id} ${t.title}${t.due ? ` (due ${t.due})` : ""} [${t.status}]`).join("\n"));
  const rs = routines(); if (rs.length) parts.push("Routines (say the name to run): " + rs.map(r => r.name).join(", "));
  return parts.join("\n\n");
}

const { obj, S } = H;
const TOOLS = [
  ["remember", "Save something to long-term memory (preferences, projects, study goals, important dates, people). Ask the user first if it is personal or sensitive. Never store passwords, PINs, card numbers or keys.",
    obj({ text: S("What to remember, as a short sentence"), kind: { type: "string", enum: KINDS } }, ["text"]), remember],
  ["recall", "Search long-term memory.", obj({ query: S("What to look for") }, ["query"]), recall],
  ["forget_memory", "Delete one memory by its number.", obj({ id: { type: "integer" } }, ["id"]), forget],
  ["correct_memory", "Change the text of a memory.", obj({ id: { type: "integer" }, text: S("Corrected text") }, ["id", "text"]), correct],
  ["task_add", "Track an ongoing or unfinished task (assignment, project step, errand).", obj({ title: S("Task"), due: S("Optional due date YYYY-MM-DD"), notes: S("Optional notes") }, ["title"]), taskAdd],
  ["task_update", "Update a tracked task: status open, in_progress, done or cancelled; or its notes (progress so far).", obj({ id: { type: "integer" }, status: { type: "string", enum: ["open", "in_progress", "done", "cancelled"] }, notes: S("Progress notes") }, ["id"]), taskUpdate],
  ["task_list", "List tracked tasks (open ones by default).", obj({ all: { type: "boolean" } }), taskList],
  ["routine_save", "Save a routine: a name the user can say + the steps to do (in plain words), e.g. 'study time': open Notes, play lo-fi, 50 min timer.", obj({ name: S("Name to say"), steps: S("Steps, in order") }, ["name", "steps"]), routineSave],
  ["run_routine", "Run one of the user's routines by name (returns the steps to do now).", obj({ name: S("Routine name") }, ["name"]), routineRun],
  ["routine_delete", "Delete a routine.", obj({ name: S("Routine name") }, ["name"]), routineDelete],
];
require("./mac").extend(TOOLS);

module.exports = { routines, routineSave, routineRun, remember, recall, list, forget, correct, forgetAll, taskAdd, taskUpdate, tasks, taskList, saveTurn, lastTurns, contextFor, SENSITIVE };
