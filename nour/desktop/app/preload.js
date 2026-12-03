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
  heard: text => ipcRenderer.send("heard", text),
  stopTasks: () => ipcRenderer.send("brain:stop"),
  onGotoApp: fn => ipcRenderer.on("companion:goto-app", (_e, m) => fn(m)),
  tapped: id => ipcRenderer.send("companion:tapped", id),
  onAppOpened: fn => ipcRenderer.on("companion:app-opened", (_e, m) => fn(m)),
  onTimer: fn => ipcRenderer.on("companion:timer", (_e, w) => fn(w)),
  // settings window
  saveSettings: data => ipcRenderer.invoke("settings:save", data),
  testVoice: () => ipcRenderer.invoke("settings:test-voice"),
  trainName: () => ipcRenderer.send("train-name"),
  voices: () => ipcRenderer.invoke("voice:list"),
  lmsConnect: d => ipcRenderer.invoke("lms:connect", d),
  lmsDisconnect: () => ipcRenderer.invoke("lms:disconnect"),
  erpTest: () => ipcRenderer.invoke("erp:test"),
  memoryList: () => ipcRenderer.invoke("memory:list"),
  memoryForget: id => ipcRenderer.invoke("memory:forget", id),
  memoryForgetAll: () => ipcRenderer.invoke("memory:forget-all"),
  onAnimate: fn => ipcRenderer.on("companion:animate", (_e, m) => fn(m)),
  onSecretary: fn => ipcRenderer.on("companion:secretary", (_e, t) => fn(t)),
});
