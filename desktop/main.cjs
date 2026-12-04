const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { autoUpdater } = require("electron-updater");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { homedir } = require("node:os");
const { join } = require("node:path");

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.on("error", error => {
  console.error("Pi Desk update:", error);
  if (installing) {
    dialog.showErrorBox("Pi Desk", "无法启动更新安装程序。请重新打开应用后重试。");
    app.quit();
  }
});

let window, origin, host, hostClosed;
let quitting = false, allowQuit = false, installing = false;
let updateVersion = "", downloaded = false, updating = false, diskImage;

async function exit(install = false) {
  if (quitting) return;
  quitting = true;
  window?.hide();
  if (host) {
    if (host.connected) host.send("shutdown", error => { if (error) host.kill(); });
    const timeout = setTimeout(() => host.kill(), 5000);
    await hostClosed;
    clearTimeout(timeout);
  }
  allowQuit = true;
  if (install) {
    installing = true;
    autoUpdater.quitAndInstall(false, true);
  } else app.quit();
}

async function start() {
  const root = app.isPackaged ? join(process.resourcesPath, "web") : join(__dirname, "..");
  host = fork(join(root, "dist", "server.js"), ["web", "--desktop", "--host", "127.0.0.1", "--port", "0", "--no-open"], {
    cwd: homedir(), execPath: process.execPath, execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "inherit", "inherit", "ipc"]
  });
  hostClosed = new Promise(resolve => host.once("close", resolve));
  const [ready] = await Promise.race([
    once(host, "message", { signal: AbortSignal.timeout(30000) }),
    hostClosed.then(() => { throw new Error("Pi Desk 服务在启动时退出。"); })
  ]);
  if (quitting) return;
  origin = ready.origin;
  window = new BrowserWindow({
    title: "Pi Desk", width: 1280, height: 850, show: false,
    webPreferences: { preload: join(__dirname, "preload.cjs"), partition: "pi-desk", sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  window.once("closed", () => { window = undefined; });
  hostClosed.then(() => {
    if (!quitting) {
      dialog.showErrorBox("Pi Desk", "Pi Desk 服务已退出，请重新启动应用。");
      void exit();
    }
  });
  const contents = window.webContents;
  for (const type of ["will-navigate", "will-redirect"]) {
    contents.on(type, (event, url) => { if (!url.startsWith(origin + "/")) event.preventDefault(); });
  }
  contents.setWindowOpenHandler(({ url }) => {
    const link = new URL(url);
    if (["http:", "https:"].includes(link.protocol) && link.origin !== origin) {
      void shell.openExternal(link.href).catch(console.error);
    }
    return { action: "deny" };
  });
  await contents.session.cookies.set({ url: origin, name: "pi-desk-" + new URL(origin).port, value: ready.cookie, httpOnly: true, sameSite: "lax" });
  if (quitting) return;
  window.once("ready-to-show", () => window.show());
  await window.loadURL(origin + "/");
}

ipcMain.handle("pi-desk:update", async (event, action) => {
  if (!origin || event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url.split("#")[0] !== origin + "/") throw new Error("无效的更新请求");
  if (!app.isPackaged) return { error: "安装桌面版后可检查更新。" };
  if (updating || quitting) return { error: "正在处理更新，请稍候。" };
  updating = true;
  try {
    if (action === "check") {
      if (!downloaded) {
        const result = await autoUpdater.checkForUpdates();
        updateVersion = result?.isUpdateAvailable ? result.updateInfo.version : "";
        if (process.platform === "darwin" && updateVersion) {
          const name = `Pi-Desk-macos-${process.arch}.dmg`;
          const file = autoUpdater.updateInfoAndProvider.provider.resolveFiles(result.updateInfo).find(file => file.info.url === name);
          if (!file?.info.sha512) throw new Error("Missing macOS disk image");
          diskImage = { url: file.url, path: join(app.getPath("userData"), name), options: { sha512: file.info.sha512, cancellationToken: result.cancellationToken } };
        }
      }
    } else if (action === "download" && updateVersion) {
      if (!downloaded) {
        if (diskImage) await autoUpdater.httpExecutor.download(diskImage.url, diskImage.path, diskImage.options);
        else await autoUpdater.downloadUpdate();
      }
      downloaded = true;
    } else if (action === "install" && downloaded) {
      if (diskImage) {
        const error = await shell.openPath(diskImage.path);
        if (error) return { error: "无法打开安装包，请重试。" };
      }
      void exit(!diskImage);
    } else {
      return { error: "请先检查并下载更新。" };
    }
    return { version: updateVersion, downloaded, diskImage: !!diskImage };
  } catch (error) {
    if (error.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND") return { error: "GitHub Release 暂无适用于此平台的更新包。" };
    return { error: action === "download" ? "下载更新失败，请重试。" : "检查更新失败，请稍后重试。" };
  } finally {
    updating = false;
  }
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (quitting) return;
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (allowQuit) return;
    event.preventDefault();
    void exit();
  });
  void app.whenReady().then(start).catch(error => {
    if (!quitting) dialog.showErrorBox("Pi Desk 启动失败", error.message);
    void exit();
  });
}
