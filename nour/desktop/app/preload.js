// Safe bridge between the windows and the main process (no Node access in the renderer).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nour", {
  // companion
  ask: text => ipcRenderer.invoke("brain:ask", text),
  speech: text => ipcRenderer.invoke("voice:speech", text),
  transcribe: wav => ipcRenderer.invoke("voice:transcribe", wav),
  settings: () => ipcRenderer.invoke("settings:get"),
  setIgnoreMouse: ignore => ipcRenderer.send("win:ignore-mouse", ignore),
  dragStart: () => ipcRenderer.send("win:drag-start"),
  dragEnd: () => ipcRenderer.send("win:drag-end"),
  geometry: () => ipcRenderer.invoke("win:geometry"),
  move: (x, y) => ipcRenderer.send("win:move", x, y),
  onLayout: fn => ipcRenderer.on("companion:layout", (_e, l) => fn(l)),
  onState: fn => ipcRenderer.on("brain:state", (_e, s) => fn(s)),
  onCommand: fn => ipcRenderer.on("companion:command", (_e, c) => fn(c)),
  log: msg => ipcRenderer.send("log", msg),
  // settings window
  saveSettings: data => ipcRenderer.invoke("settings:save", data),
  testVoice: () => ipcRenderer.invoke("settings:test-voice"),
  voices: () => ipcRenderer.invoke("voice:list"),
});
