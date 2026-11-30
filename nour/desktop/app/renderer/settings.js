const $ = id => document.getElementById(id);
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
  $("wander").checked = s.wander !== false;
  $("listen").checked = s.listening !== false;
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
      openAtLogin: $("login").checked, sizeMode: $("size").value, wander: $("wander").checked, listening: $("listen").checked });
  } catch (e) { $("msg").textContent = "Could not save: " + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""); return; }
  $("claude").value = ""; $("openai").value = ""; $("eleven").value = "";
  $("msg").textContent = "Saved ✓"; load();
};
$("test").onclick = () => window.nour.testVoice();
document.addEventListener("click", e => { const a = e.target.closest("a[target=_blank]"); if (a) { /* opened in the browser by the main process */ } });
load();
