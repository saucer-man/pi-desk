const { app, BrowserWindow, dialog, ipcMain, Menu, shell, Tray } = require("electron");
const { fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");
const { appendFile, mkdtemp, rm } = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const windows = process.platform === "win32";
const icon = join(__dirname, "pi-desk.ico");
let tray, balloonSession, english = false, trayHint = true, portableDir, autoUpdater;

function showWindow() {
  if (!window || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function trayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: english ? "Open Pi Desk" : "打开 Pi Desk", click: showWindow },
    { type: "separator" },
    { label: english ? "Quit Pi Desk" : "退出 Pi Desk", click: () => void exit() }
  ]));
}

function trusted(event) {
  const frame = event.senderFrame;
  if (!origin || !frame || event.sender !== window?.webContents || frame !== event.sender.mainFrame) return false;
  const url = new URL(frame.url);
  return url.origin === origin && url.pathname === "/";
}

let window, origin, host, hostClosed;
let quitting = false, allowQuit = false, installing = false;
let updateVersion = "", releaseNotes, downloaded = false, updating = false, diskImage;

function downloadProgress({ percent }) {
  if (window && !window.isDestroyed()) window.webContents.send("pi-desk:update-progress", percent);
}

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
  tray?.destroy();
  if (portableDir && !installing) await rm(portableDir, {recursive:true, force:true}).catch(console.error);
  if (install) {
    installing = true;
    autoUpdater.quitAndInstall(false, true);
  } else app.quit();
}

async function openWindow() {
  if (quitting) return;
  window = new BrowserWindow({
    title: "Pi Desk", width: 1280, height: 850,
    ...(windows ? {icon, autoHideMenuBar:true} : {}),
    webPreferences: { preload: join(__dirname, "preload.cjs"), partition: "pi-desk", sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  if (windows) {
    Menu.setApplicationMenu(null);
    tray = new Tray(icon);
    tray.setToolTip("Pi Desk");
    trayMenu();
    tray.on("click", showWindow);
    tray.on("balloon-click", () => {
      showWindow();
      if (balloonSession) window.webContents.send("pi-desk:select", balloonSession);
    });
    window.on("close", event => {
      if (quitting) return;
      event.preventDefault();
      window.hide();
      if (trayHint) {
        trayHint = false;
        balloonSession = undefined;
        tray.displayBalloon({ title:"Pi Desk", content:english ? "Tasks keep running. Click the tray icon to return, or right-click to quit." : "任务继续运行。单击托盘图标返回，右键可退出。" });
      }
    });
  }
  window.once("closed", () => { window = undefined; });
  const loading = app.getLocale().startsWith("zh") ? "正在启动 Pi Desk…" : "Starting Pi Desk…";
  await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    `<title>Pi Desk</title><body style="margin:0;display:grid;place-items:center;height:100vh;font:16px system-ui;color:#444">${loading}</body>`
  ));
  autoUpdater = require("electron-updater").autoUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on("download-progress", downloadProgress);
  if (windows) autoUpdater.setFeedURL({provider:"github", owner:"saucer-man", repo:"pi-desk", channel:"portable-zip"});
  autoUpdater.on("error", error => {
    console.error("Pi Desk update:", error);
    if (installing) {
      dialog.showErrorBox("Pi Desk", "无法启动更新安装程序。请重新打开应用后重试。");
      app.quit();
    }
  });
}

async function start() {
  const root = app.isPackaged ? join(process.resourcesPath, windows ? "web.asar" : "web") : join(__dirname, "..");
  host = fork(join(root, "dist", "server.js"), ["web", "--desktop", "--host", "127.0.0.1", "--port", "0", "--no-open"], {
    cwd: homedir(), execPath: process.execPath, execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "inherit", "inherit", "ipc"]
  });
  hostClosed = new Promise(resolve => host.once("close", resolve));
  const hostReady = Promise.race([
    once(host, "message", { signal: AbortSignal.timeout(30000) }),
    hostClosed.then(() => { throw new Error("Pi Desk 服务在启动时退出。"); })
  ]);
  const [[ready]] = await Promise.all([hostReady, app.whenReady().then(openWindow)]);
  if (quitting) return;
  if (!host.connected) throw new Error("Pi Desk 服务在启动时退出。");
  origin = ready.origin;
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
  let lastCrash = 0, retryMs = 0;
  contents.on("render-process-gone", (_event, { reason, exitCode }) => {
    if (quitting || reason === "clean-exit") return;
    const now = Date.now();
    retryMs = now - lastCrash < 60000 ? Math.min(30000, retryMs * 2 || 1000) : 0;
    lastCrash = now;
    // Reload only the current session page. The host keeps running its tasks.
    setTimeout(() => {
      if (!quitting && host.connected && !contents.isDestroyed() && contents.isCrashed()) contents.reload();
    }, retryMs);
    const entry = {
      at: new Date(now).toISOString(), reason, exitCode, retryMs, version: app.getVersion(),
      electron: process.versions.electron, platform: process.platform, arch: process.arch,
      hostPid: host.pid, systemMemoryKB: process.getSystemMemoryInfo()
    };
    void appendFile(join(app.getPath("userData"), "renderer-crash.log"), JSON.stringify(entry) + "\n").catch(console.error);
  });
  await window.loadURL(origin + "/").catch(error => { if (!lastCrash) throw error; });
}

ipcMain.handle("pi-desk:choose-directory", async (event, path) => {
  if (!trusted(event)) throw new Error("无效的目录选择请求");
  const result = await dialog.showOpenDialog(window, {properties:["openDirectory"], defaultPath:typeof path === "string" ? path : undefined});
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.on("pi-desk:language", (event, language) => {
  if (tray && trusted(event)) { english = language === "en"; trayMenu(); }
});
ipcMain.on("pi-desk:notify", (event, id, title, body) => {
  if (!tray || !trusted(event) || ![id,title,body].every(value => typeof value === "string")) return;
  balloonSession = id;
  tray.displayBalloon({title:title.slice(0,63) || "Pi Desk", content:body.slice(0,255) || "Pi Desk"});
});

ipcMain.handle("pi-desk:update", async (event, action) => {
  if (!trusted(event)) throw new Error("无效的更新请求");
  if (!app.isPackaged) return { error: "安装桌面版后可检查更新。" };
  if (updating || quitting) return { error: "正在处理更新，请稍候。" };
  updating = true;
  try {
    if (action === "check") {
      if (!downloaded) {
        const result = await autoUpdater.checkForUpdates();
        updateVersion = result?.isUpdateAvailable ? result.updateInfo.version : "";
        releaseNotes = updateVersion && result.updateInfo.releaseNotes;
        if (Array.isArray(releaseNotes)) releaseNotes = releaseNotes.find(item => item.version === updateVersion)?.note;
        diskImage = undefined;
        if ((windows || process.platform === "darwin") && updateVersion) {
          const name = windows ? "Pi-Desk-windows-x64-portable.zip" : `Pi-Desk-macos-${process.arch}.dmg`;
          const file = autoUpdater.updateInfoAndProvider.provider.resolveFiles(result.updateInfo).find(file => file.info.url === name);
          if (!file?.info.sha512) throw new Error("Missing update checksum");
          diskImage = { url: file.url, path: join(app.getPath("userData"), name), options: { sha512: file.info.sha512, cancellationToken: result.cancellationToken, onProgress: downloadProgress } };
        }
      }
    } else if (action === "download" && updateVersion) {
      if (!downloaded) {
        if (windows) {
          portableDir ??= await mkdtemp(join(dirname(process.execPath), ".pi-desk-update-"));
          diskImage.path = join(portableDir, "update.zip");
        }
        if (diskImage) await autoUpdater.httpExecutor.download(diskImage.url, diskImage.path, diskImage.options);
        else await autoUpdater.downloadUpdate();
      }
      downloaded = true;
    } else if (action === "install" && downloaded) {
      if (windows) {
        // Start the installer outside Node's job so it survives app exit without a console.
        const script = readFileSync(join(__dirname,"replace-portable.ps1"),"utf8");
        const launcher = spawn(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          ["-NoProfile","-NonInteractive","-Command",`
            $ErrorActionPreference = 'Stop'
            $info = [Diagnostics.ProcessStartInfo]::new("$PSHOME\\powershell.exe", '-NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script,"utf16le").toString("base64")}')
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            [void][Diagnostics.Process]::Start($info)`], {
            windowsHide:true, stdio:"ignore",
            env:{...process.env, ELECTRON_NO_ATTACH_CONSOLE:"1", PI_DESK_REPLACE_PID:String(process.pid), PI_DESK_REPLACE_FROM:diskImage.path,
              PI_DESK_REPLACE_TO:process.execPath, PI_DESK_USER_DATA:app.getPath("userData"), PI_DESK_UI_LANG:english?"en":"zh-CN"}
          });
        const [code] = await once(launcher,"exit");
        if (code !== 0) return { error: "无法打开安装包，请重试。" };
        installing = true;
      } else if (diskImage) {
        const error = await shell.openPath(diskImage.path);
        if (error) return { error: "无法打开安装包，请重试。" };
      }
      void exit(!diskImage);
    } else {
      return { error: "请先检查并下载更新。" };
    }
    return { version: updateVersion, releaseNotes, downloaded, diskImage: !windows && !!diskImage };
  } catch (error) {
    if (action === "install") return { error: "无法打开安装包，请重试。" };
    if (windows && ["EACCES","EPERM","EROFS"].includes(error.code)) return {error:"请将便携版移到可写目录后重试。"};
    if (error.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND") return { error: "GitHub Release 暂无适用于此平台的更新包。" };
    return { error: action === "download" ? "下载更新失败，请重试。" : "检查更新失败，请稍后重试。" };
  } finally {
    updating = false;
  }
});

// Older portable updaters start Electron attached to their PowerShell console.
if (windows && process.env.PI_DESK_REPLACE_TO === process.execPath && !process.env.ELECTRON_NO_ATTACH_CONSOLE) {
  process.env.ELECTRON_NO_ATTACH_CONSOLE = "1";
  app.relaunch();
  app.exit();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (allowQuit) return;
    event.preventDefault();
    void exit();
  });
  void start().catch(error => {
    if (!quitting) dialog.showErrorBox("Pi Desk 启动失败", error.message);
    void exit();
  });
}
