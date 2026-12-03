const $ = id => document.getElementById(id);
const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const hhmm = v => (/^\d{1,2}:\d{2}$/.test(v.trim()) ? v.trim() : "");
async function loadMemory() {
  const { memories, tasks } = await window.nour.memoryList();
  const rows = memories.map(m => `<div class="mem"><button data-id="${m.id}" title="Delete">×</button><span>[${esc(m.kind)}] ${esc(m.text)}</span></div>`);
  const t = tasks.map(x => `<div class="mem"><span>task #${x.id} [${esc(x.status)}] ${esc(x.title)}</span></div>`);
  $("memList").innerHTML = rows.concat(t).join("") || "Nothing remembered yet.";
}
document.addEventListener("click", async e => { const b = e.target.closest(".mem button[data-id]"); if (b) { await window.nour.memoryForget(+b.dataset.id); loadMemory(); } });
async function load() {
  const s = await window.nour.settings();
  $("claudeState").innerHTML = s.hasClaude ? '<span class="ok">✓ saved</span>' : "";
  $("openaiState").innerHTML = s.hasOpenAI ? '<span class="ok">✓ saved</span>' : "";
  $("elevenState").innerHTML = s.hasEleven ? '<span class="ok">✓ saved</span>' : "";
  $("eleven").placeholder = s.hasEleven ? "•••••••• (saved, type to replace)" : "sk_…";
  $("elModel").value = s.elevenModel || "eleven_v4";
  if (s.hasEleven) loadVoices(s);
  $("claude").placeholder = s.hasClaude ? "•••••••• (saved, type to replace)" : "sk-ant-…";
  $("openai").placeholder = s.hasOpenAI ? "•••••••• (saved, type to replace)" : "sk-…";
  $("model").textContent = s.model;
  $("cap").value = s.budgetCap || 5;
  $("spent").textContent = `$${(s.budget?.spent || 0).toFixed(3)} in ${s.budget?.requests || 0} requests`;
  $("voice").value = s.openaiVoice || "ash";
  $("name").value = s.userName || "";
  $("login").checked = !!s.openAtLogin;
  $("size").value = s.sizeMode || "small";
  $("mode").value = s.mode || "assistant"; $("briefingEnabled").checked = !!s.briefingEnabled; $("briefingTime").value = s.briefingTime || "";
  $("city").value = s.city || ""; $("quietStart").value = s.quietStart || ""; $("quietEnd").value = s.quietEnd || ""; $("countryCode").value = s.countryCode || "";
  $("lmsUrl").value = s.lmsUrl || "https://lms.aun.edu.ng"; $("lmsState").innerHTML = s.hasLms ? `<span class="ok">✓ ${esc(s.lmsUser || "connected")}</span>` : "";
  $("erpUrl").value = s.erpUrl || ""; $("erpDb").value = s.erpDb || ""; $("erpUser").value = s.erpUser || ""; $("erpState").innerHTML = s.hasErp ? '<span class="ok">✓ password saved</span>' : "";
  loadMemory();
  $("wander").checked = s.wander !== false;
  $("listen").checked = s.listening !== false;
  $("followUp").checked = s.followUp !== false;
  $("voiceState").textContent = s.voiceName?.templates ? "✓ Nour knows how you say his name" : "Say his name 5 times so he answers to you";
}
async function loadVoices(s) {
  const sel = $("elVoice"); sel.innerHTML = '<option value="">Loading your voices…</option>';
  const r = await window.nour.voices();
  if (r.error || !r.voices.length) { sel.innerHTML = `<option value="">${r.error ? "Could not load voices (" + r.error + ")" : "No voices in your account"}</option>`; return; }
  const chosen = s.elevenVoice || r.suggested;
  const label = v => [v.name, v.labels.gender, v.labels.age, v.labels.accent].filter(Boolean).join(" · ") + (v.id === r.suggested ? "  ★ suggested" : "");
  sel.innerHTML = r.voices.map(v => `<option value="${v.id}" ${v.id === chosen ? "selected" : ""}>${label(v).replace(/</g, "&lt;")}</option>`).join("");
}
$("save").onclick = async () => {
  const claudeKey = $("claude").value.trim(), openaiKey = $("openai").value.trim(), elevenKey = $("eleven").value.trim();
  if (claudeKey && !claudeKey.startsWith("sk-ant-")) { $("msg").textContent = "A Claude key starts with sk-ant-"; return; }
  if (openaiKey && !openaiKey.startsWith("sk-")) { $("msg").textContent = "An OpenAI key starts with sk-"; return; }
  try {
    const sel = $("elVoice"), opt = sel.options[sel.selectedIndex];
    await window.nour.saveSettings({ claudeKey, openaiKey, elevenKey, elevenModel: $("elModel").value,
      ...(sel.value ? { elevenVoice: sel.value, elevenVoiceName: opt.textContent.split(" · ")[0] } : {}), budgetCap: +$("cap").value, openaiVoice: $("voice").value, userName: $("name").value.trim(),
      openAtLogin: $("login").checked, mode: $("mode").value, briefingEnabled: $("briefingEnabled").checked, briefingTime: hhmm($("briefingTime").value),
      city: $("city").value.trim(), quietStart: hhmm($("quietStart").value), quietEnd: hhmm($("quietEnd").value), countryCode: $("countryCode").value.replace(/\D/g, ""), sizeMode: $("size").value, wander: $("wander").checked, followUp: $("followUp").checked, listening: $("listen").checked });
  } catch (e) { $("msg").textContent = "Could not save: " + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""); return; }
  $("claude").value = ""; $("openai").value = ""; $("eleven").value = "";
  $("msg").textContent = "Saved ✓"; load();
};
$("test").onclick = () => window.nour.testVoice();
$("lmsConnect").onclick = async () => {
  $("lmsMsg").textContent = "Connecting…";
  const r = await window.nour.lmsConnect({ url: $("lmsUrl").value.trim(), username: $("lmsUser").value.trim(), password: $("lmsPass").value });
  $("lmsPass").value = ""; $("lmsMsg").textContent = r.message; load();
};
$("lmsDisconnect").onclick = async () => { await window.nour.lmsDisconnect(); $("lmsMsg").textContent = "Disconnected."; load(); };
$("erpTest").onclick = async () => {
  await window.nour.saveSettings({ erpUrl: $("erpUrl").value.trim(), erpDb: $("erpDb").value.trim(), erpUser: $("erpUser").value.trim(), ...($("erpPass").value ? { erpPassword: $("erpPass").value } : {}) });
  $("erpPass").value = ""; $("erpMsg").textContent = "Testing…";
  const r = await window.nour.erpTest(); $("erpMsg").textContent = r.message; load();
};
$("memRefresh").onclick = loadMemory;
$("trainName").onclick = () => window.nour.trainName();
$("memForgetAll").onclick = async () => { await window.nour.memoryForgetAll(); loadMemory(); };
document.addEventListener("click", e => { const a = e.target.closest("a[target=_blank]"); if (a) { /* opened in the browser by the main process */ } });
load();
