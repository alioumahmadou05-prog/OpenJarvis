const $ = id => document.getElementById(id);
async function load() {
  const s = await window.nour.settings();
  $("claudeState").innerHTML = s.hasClaude ? '<span class="ok">✓ saved</span>' : "";
  $("openaiState").innerHTML = s.hasOpenAI ? '<span class="ok">✓ saved</span>' : "";
  $("claude").placeholder = s.hasClaude ? "•••••••• (saved, type to replace)" : "sk-ant-…";
  $("openai").placeholder = s.hasOpenAI ? "•••••••• (saved, type to replace)" : "sk-…";
  $("model").textContent = s.model;
  $("cap").value = s.budgetCap || 5;
  $("spent").textContent = `$${(s.budget?.spent || 0).toFixed(3)} in ${s.budget?.requests || 0} requests`;
  $("voice").value = s.openaiVoice || "ash";
  $("name").value = s.userName || "";
  $("login").checked = !!s.openAtLogin;
  $("listen").checked = s.listening !== false;
}
$("save").onclick = async () => {
  const claudeKey = $("claude").value.trim(), openaiKey = $("openai").value.trim();
  if (claudeKey && !claudeKey.startsWith("sk-ant-")) { $("msg").textContent = "A Claude key starts with sk-ant-"; return; }
  if (openaiKey && !openaiKey.startsWith("sk-")) { $("msg").textContent = "An OpenAI key starts with sk-"; return; }
  try {
    await window.nour.saveSettings({ claudeKey, openaiKey, budgetCap: +$("cap").value, openaiVoice: $("voice").value, userName: $("name").value.trim(),
      openAtLogin: $("login").checked, listening: $("listen").checked });
  } catch (e) { $("msg").textContent = "Could not save: " + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""); return; }
  $("claude").value = ""; $("openai").value = "";
  $("msg").textContent = "Saved ✓"; load();
};
$("test").onclick = () => window.nour.testVoice();
document.addEventListener("click", e => { const a = e.target.closest("a[target=_blank]"); if (a) { /* opened in the browser by the main process */ } });
load();
