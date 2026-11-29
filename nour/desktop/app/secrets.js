// Keys and settings for Nour. API keys are encrypted with Electron's safeStorage, which on macOS
// uses a key held in the user's Keychain, and are never written to disk in clear text.
const { app, safeStorage } = require("electron");
const fs = require("fs");
const path = require("path");

const file = () => path.join(app.getPath("userData"), "nour-settings.json");
const DEFAULTS = { listening: true, wakeWord: true, voice: "auto", openaiVoice: "ash", position: null, budgetCap: 5 };

function readAll() {
  try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; }
}
function writeAll(data) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(data, null, 2), { mode: 0o600 });
}

function getSecret(name) {
  // development/testing only (never in the packaged app): keys from the environment
  if (!app.isPackaged && process.env[`NOUR_DEV_${name.toUpperCase()}_KEY`]) return process.env[`NOUR_DEV_${name.toUpperCase()}_KEY`];
  const enc = readAll().secrets?.[name];
  if (!enc) return "";
  try { return safeStorage.decryptString(Buffer.from(enc, "base64")); } catch { return ""; }
}
function setSecret(name, value) {
  const all = readAll(); all.secrets = all.secrets || {};
  if (!value) delete all.secrets[name];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage (Keychain) is not available on this Mac.");
    all.secrets[name] = safeStorage.encryptString(value).toString("base64");
  }
  writeAll(all);
}
function hasSecret(name) { return !!readAll().secrets?.[name] || (!app.isPackaged && !!process.env[`NOUR_DEV_${name.toUpperCase()}_KEY`]); }

function getSettings() { return { ...DEFAULTS, ...(readAll().settings || {}) }; }
function setSettings(patch) { const all = readAll(); all.settings = { ...getSettings(), ...patch }; writeAll(all); return all.settings; }

module.exports = { getSecret, setSecret, hasSecret, getSettings, setSettings };
