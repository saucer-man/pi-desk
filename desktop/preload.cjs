const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("piDeskUpdate", action => ipcRenderer.invoke("pi-desk:update", action));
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
