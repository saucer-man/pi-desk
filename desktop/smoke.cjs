const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chmod, cp, copyFile, mkdir, mkdtemp, readFile, rm, stat } = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { basename, dirname, join, resolve } = require("node:path");
const { chromium, _electron } = require("playwright-core");
const { version } = require("../package.json");

async function downloadFromHomepage(output, name) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const site = "https://saucer-man.github.io/pi-desk/";
    const releases = "https://github.com/saucer-man/pi-desk/releases";
    assert.equal((await page.goto(site)).status(), 200);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      page.locator(`a[href="${releases}/latest/download/${name}"]`).click()
    ]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(page.url(), site);
    await mkdir(output, { recursive: true });
    const path = join(output, name);
    await download.saveAs(path);
    const sums = await page.request.get(`${releases}/download/v${version}/SHA256SUMS`);
    assert.ok(sums.ok());
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    assert.ok((await sums.text()).split(/\r?\n/).includes(hash.digest("hex") + "  " + name));
    if (process.platform === "linux") await chmod(path, 0o755);
    console.log("Verified public homepage download and SHA-256:", name);
  } finally { await browser.close(); }
}

async function smoke() {
  const home = await mkdtemp(join(tmpdir(), "pi-desk-smoke-"));
  const output = resolve(__dirname, "../build/desktop");
  const win = process.platform === "win32", mac = process.platform === "darwin";
  const name = win ? "Pi-Desk-windows-x64-setup.exe" : mac ? `Pi-Desk-macos-${process.arch}.dmg` : "Pi-Desk-linux-x86_64.AppImage";
  if (process.argv.includes("--release")) await downloadFromHomepage(output, name);
  const previous = process.argv.includes("--release") && process.env.PI_DESK_PREVIOUS_TAG;
  const manifest = win ? "latest.yml" : mac ? `latest-${process.arch}-mac.yml` : "latest-linux.yml";
  const feed = createServer(async (request, response) => {
    const file = new URL(request.url, "http://localhost").pathname.slice(1);
    if (![manifest, name].includes(file)) return response.writeHead(404).end();
    const path = join(output, file);
    response.setHeader("Content-Length", (await stat(path)).size);
    createReadStream(path).pipe(response);
  });
  feed.listen(0, "127.0.0.1");
  await once(feed, "listening");
  let desktop, origin;
  try {
    let executablePath;
    let installer = join(output, name);
    if (previous) {
      installer = join(home, name);
      execFileSync("curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "3", "--output", installer,
        `https://github.com/saucer-man/pi-desk/releases/download/${previous}/${name}`]);
      if (!win && !mac) await chmod(installer, 0o755);
    }
    const env = { ...process.env, LOCALAPPDATA: home, XDG_CACHE_HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_DESK_DIR: join(home, "desk") };
    if (win) {
      const appDir = join(home, "app");
      if (process.env.GITHUB_ACTIONS) execFileSync(installer, ["/S", "/D=" + appDir]);
      else await cp(join(output, "win-unpacked"), appDir, { recursive: true });
      executablePath = join(appDir, "Pi Desk.exe");
    } else if (mac) {
      const mount = join(home, "volume"), app = join(home, "Pi Desk.app");
      await mkdir(mount);
      execFileSync("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, installer]);
      try { execFileSync("ditto", [join(mount, "Pi Desk.app"), app]); }
      finally { execFileSync("hdiutil", ["detach", mount]); }
      executablePath = join(app, "Contents/MacOS/Pi Desk");
    } else {
      env.APPIMAGE = join(home, "installed.AppImage");
      await copyFile(installer, env.APPIMAGE);
      execFileSync(env.APPIMAGE, ["--appimage-extract"], { cwd: home, stdio: "ignore" });
      executablePath = join(home, "squashfs-root/pi-desk");
    }
    desktop = await _electron.launch({
      executablePath,
      args: ["--user-data-dir=" + join(home, "electron")],
      env
    });
    let diagnostic = "";
    for (const stream of [desktop.process().stdout, desktop.process().stderr]) {
      stream?.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-2400); });
    }
    const page = await desktop.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(15000);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    origin = new URL(page.url()).origin;
    await page.getByRole("button", { name: "关于软件", exact: true }).click();
    await page.getByText("桌面版", { exact: true }).waitFor();
    const initialVersion = previous ? previous.slice(1) : version;
    assert.equal(await page.getByLabel("软件版本", { exact: true }).textContent(), "v" + initialVersion);
    assert.equal(await desktop.evaluate(({ app }) => app.getVersion()), initialVersion);
    assert.equal((await fetch(origin + "/api/version")).status, 401);
    await desktop.evaluate((_electron, { url, channel, live }) => {
      const updater = process.mainModule.require("electron-updater").autoUpdater;
      updater.disableDifferentialDownload = true;
      if (!live) updater.setFeedURL({ provider: "generic", url, channel });
    }, { url: `http://127.0.0.1:${feed.address().port}`, channel: mac ? "latest-" + process.arch : "latest", live: process.argv.includes("--release") });
    if (!previous) {
      await page.getByRole("button", { name: "检查更新", exact: true }).click();
      await page.getByText("当前版本已是最新。", { exact: true }).waitFor();
    }

    const terminal = await page.evaluate(async ({ workspace, command }) => {
      const response = await fetch("/api/workspaces", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: workspace })
      });
      if (!response.ok) throw new Error("Workspace creation failed: " + await response.text());
      const { id } = await response.json();
      return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/api/terminal/${id}`);
        const timer = setTimeout(() => done(new Error("Desktop terminal timed out")), 15000);
        let output = "";
        function done(error) {
          clearTimeout(timer);
          socket.close();
          if (error) reject(error);
          else resolve(output);
        }
        socket.onopen = () => socket.send(JSON.stringify({ type: "input", data: command + "\r" }));
        socket.onerror = () => done(new Error("Desktop terminal connection failed"));
        socket.onmessage = event => {
          const data = JSON.parse(event.data);
          if (data.type === "error") done(new Error(data.message));
          if (data.type === "data") output += data.data;
          if (output.includes("PI_DESK_PTY_OK")) done();
        };
      });
    }, { workspace: home, command: win ? "Write-Output ('PI_DESK_' + 'PTY_OK')" : "printf '%s%s\\n' PI_DESK_ PTY_OK" });
    assert.match(terminal, /PI_DESK_PTY_OK/);
    if (!previous) await desktop.evaluate(() => {
      const updater = process.mainModule.require("electron-updater").autoUpdater;
      updater.currentVersion = new updater.currentVersion.constructor("0.0.1");
    });
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await page.getByText("发现新版本 v" + version, { exact: true }).waitFor();
    await page.getByRole("button", { name: "下载更新", exact: true }).click();
    const install = page.getByRole("button", { name: mac ? "打开安装包" : "重启并安装", exact: true });
    await install.waitFor({ timeout: 240000 });
    const file = await desktop.evaluate(({ app }, name) => process.platform === "darwin"
      ? process.mainModule.require("node:path").join(app.getPath("userData"), name)
      : process.mainModule.require("electron-updater").autoUpdater.installerPath, name);
    const bytes = (await stat(file)).size;
    assert.equal(bytes, (await stat(join(output, name))).size);
    assert.ok(bytes > 0);
    if (mac) execFileSync("hdiutil", ["verify", file]);
    console.log("Verified update payload:", name, bytes);
    if (process.env.GITHUB_ACTIONS) {
      const installedLicense = join(home, "app/resources/web/frontend/src/web/dsh/LICENSE.txt");
      const oldImage = !win && !mac ? await stat(env.APPIMAGE) : undefined;
      if (win) await rm(installedLicense);
      const launchRecord = join(home, "installer.json");
      await desktop.evaluate((_electron, launchRecord) => {
        const updater = process.mainModule.require("electron-updater").autoUpdater;
        if (process.platform === "win32") {
          const install = updater.quitAndInstall.bind(updater);
          updater.quitAndInstall = () => install(true, false);
          // Run NSIS after Playwright releases the application files on Windows.
          updater.spawnLog = async (exe, args) => {
            process.mainModule.require("node:fs").writeFileSync(launchRecord, JSON.stringify({exe, args}));
          };
        } else if (process.platform === "linux") {
          updater.spawnLog = () => {}; // verify replacement without leaving a second GUI running
        }
      }, launchRecord);
      try {
        await Promise.all([once(desktop, "close", { signal: AbortSignal.timeout(90000) }), install.click()]);
      } catch (error) { throw new Error(`Update handoff failed: ${error.message}\n${diagnostic}`); }
      desktop = undefined;
      if (win) {
        const {exe, args} = JSON.parse(await readFile(launchRecord, "utf8"));
        assert.equal(exe, file);
        assert.deepEqual(args, ["--updated", "/S"]);
        execFileSync(exe, [...args, "/D=" + join(home, "app")], { timeout: 240000 });
        assert.ok((await stat(installedLicense)).size > 0);
        const installedVersion = execFileSync("powershell", ["-NoProfile", "-Command", "[Diagnostics.FileVersionInfo]::GetVersionInfo($env:PI_DESK_TEST_EXE).ProductVersion"],
          { encoding: "utf8", env: { ...process.env, PI_DESK_TEST_EXE: executablePath } }).trim();
        assert.ok([version, version + ".0"].includes(installedVersion), installedVersion);
      } else if (oldImage) {
        assert.notEqual((await stat(env.APPIMAGE)).ino, oldImage.ino);
        assert.equal((await stat(env.APPIMAGE)).size, bytes);
      }
      console.log("Verified installer handoff and Host shutdown.", previous ? `${previous} -> v${version}` : "");
    }
  } finally {
    feed.closeAllConnections();
    feed.close();
    await desktop?.close();
    if (resolve(dirname(home)) === resolve(tmpdir()) && basename(home).startsWith("pi-desk-smoke-")) {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  await assert.rejects(fetch(origin + "/api/version", { signal: AbortSignal.timeout(2000) }));
  console.log("Desktop window, update check, authenticated terminal and Host shutdown verified.");
}

smoke().catch(error => {
  console.error(error);
  if (process.env.GITHUB_ACTIONS) console.error("::error::" + String(error.stack).replaceAll("%", "%25").replaceAll("\n", "%0A").replaceAll("\r", "%0D"));
  process.exitCode = 1;
});
