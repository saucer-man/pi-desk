const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) contextBridge.exposeInMainWorld("piDeskUpdate", async (action, onProgress) => {
  const progress = (_event, percent) => onProgress(percent);
  if (onProgress) ipcRenderer.on("pi-desk:update-progress", progress);
  try { return await ipcRenderer.invoke("pi-desk:update", action); }
  finally { if (onProgress) ipcRenderer.removeListener("pi-desk:update-progress", progress); }
});
if (process.isMainFrame) contextBridge.exposeInMainWorld("piDeskChooseDirectory", path => ipcRenderer.invoke("pi-desk:choose-directory", path));
if (process.platform === "win32" && process.isMainFrame) {
  contextBridge.exposeInMainWorld("piDeskWindows", {
    language: value => ipcRenderer.send("pi-desk:language", value),
    notify: (id,title,body) => ipcRenderer.send("pi-desk:notify", id,title,body),
    onSelect: callback => {
      const listener = (_event, id) => callback(id);
      ipcRenderer.on("pi-desk:select", listener);
      return () => ipcRenderer.removeListener("pi-desk:select", listener);
    }
  });
}
