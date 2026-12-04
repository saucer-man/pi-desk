const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("piDeskUpdate", action => ipcRenderer.invoke("pi-desk:update", action));
