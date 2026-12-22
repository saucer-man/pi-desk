const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { basename, dirname, join, resolve } = require("node:path");
const { chromium, _electron } = require("playwright-core");
const { version } = require("../package.json");
const { checkTerminal } = require("../scripts/check-terminal.mjs");

async function downloadFromHomepage(output, name) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const site = "https://saucer-man.github.io/pi-desk/";
    const releases = "https://github.com/saucer-man/pi-desk/releases";
    assert.equal((await page.goto(site)).status(), 200);
    const link = page.locator(`a[href="${releases}/latest/download/${name}"]`);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      link.click()
    ]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(page.url(), site);
    await mkdir(output, { recursive: true });
    const path = join(output, name);
    await download.saveAs(path);
    const sums = await page.request.get(`${releases}/download/${version}/SHA256SUMS`);
    assert.ok(sums.ok());
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    assert.ok((await sums.text()).split(/\r?\n/).includes(hash.digest("hex") + "  " + name));
    if (process.platform === "linux") await chmod(path, 0o755);
    console.log("Verified public homepage download and SHA-256:", name);
  } finally { await browser.close(); }
}

async function smoke() {
  const tempRoot = await realpath(tmpdir());
  const home = await mkdtemp(join(tempRoot, "pi-desk-smoke-"));
  const output = resolve(__dirname, "../build/desktop");
  const win = process.platform === "win32", mac = process.platform === "darwin";
  const name = win ? "Pi-Desk-windows-x64-portable.zip" : mac ? `Pi-Desk-macos-${process.arch}.dmg` : "Pi-Desk-linux-x86_64.AppImage";
  if (process.argv.includes("--release")) await downloadFromHomepage(output, name);
  let previous = process.argv.includes("--release") && process.env.PI_DESK_PREVIOUS_TAG;
  if (win && previous) {
    const response = await fetch(`https://github.com/saucer-man/pi-desk/releases/download/${previous}/${name}`, {method:"HEAD"});
    if (response.status === 404) previous = undefined; // The first folder release follows a single-file EXE.
    else assert.ok(response.ok);
  }
  const manifest = win ? "portable-zip.yml" : mac ? `latest-${process.arch}-mac.yml` : "latest-linux.yml";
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
    const env = { ...process.env, LOCALAPPDATA: home, XDG_CACHE_HOME: home, PI_DESK_POWERSHELL_NO_PROFILE: "1", PI_CODING_AGENT_DIR: join(home, "agent"), PI_DESK_DIR: join(home, "desk") };
    if (win) {
      env.APPDATA = home;
      const appDir = join(home, "portable");
      await mkdir(appDir);
      execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", installer, "-C", appDir]);
      executablePath = join(appDir, "Pi Desk.exe");
      const files = (await readdir(appDir, { recursive:true, withFileTypes:true })).filter(entry => entry.isFile());
      assert.ok(files.length < 500, `Portable ZIP expanded to ${files.length} files`);
      assert.ok((await stat(join(appDir, "resources/web.asar"))).isFile());
      await writeFile(join(appDir, "my-note.txt"), "keep");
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
    const launch = () => _electron.launch({
      executablePath,
      args: ["--user-data-dir=" + join(home, "electron")],
      env
    });
    if (!previous) {
      // Playwright marks a crashed Page permanently, so use a separate launch.
      desktop = await launch();
      const page = await desktop.firstWindow({ timeout: 60000 });
      await page.getByRole("button", { name: "设置", exact: true }).waitFor();
      await page.evaluate(() => history.replaceState(null, "", "/?smoke=recovery"));
      const before = page.url();
      const restored = await desktop.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        const loaded = process.mainModule.require("node:events").once(contents, "did-finish-load", { signal: AbortSignal.timeout(15000) });
        contents.forcefullyCrashRenderer();
        await loaded;
        return contents.executeJavaScript("fetch('/api/state').then(r => r.ok && location.href)");
      });
      assert.equal(restored, before);
      const crash = JSON.parse(await readFile(join(home, "electron", "renderer-crash.log"), "utf8"));
      assert.ok(["crashed", "killed"].includes(crash.reason));
      assert.equal(typeof crash.exitCode, "number");
      await desktop.close();
    }
    const started = performance.now();
    desktop = await launch();
    let diagnostic = "";
    for (const stream of [desktop.process().stdout, desktop.process().stderr]) {
      stream?.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-2400); });
    }
    const page = await desktop.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(15000);
    await page.getByRole("button", { name: "设置", exact: true }).waitFor();
    await desktop.evaluate((_electron, { url, channel, live }) => {
      const updater = process.mainModule.require("electron-updater").autoUpdater;
      updater.disableDifferentialDownload = true;
      if (!live) updater.setFeedURL({ provider: "generic", url, channel });
    }, { url: `http://127.0.0.1:${feed.address().port}`, channel: win ? "portable-zip" : mac ? "latest-" + process.arch : "latest", live: process.argv.includes("--release") });
    if (win) console.log("Portable ZIP launch to usable workspace:", Math.round(performance.now() - started), "ms");
    if (!previous) {
      const heading = page.getByRole("heading", { name:/从想法，到实现/ });
      await heading.click();
      await page.keyboard.press("ControlOrMeta+f");
      const find = page.getByRole("search", { name:"搜索正文" });
      const query = find.getByRole("textbox");
      await query.fill("从想法");
      await find.getByText("1 / 1").waitFor();
      await heading.evaluate(el => el.append(" pi-find".repeat(501)));
      await query.fill("pi-find");
      await find.getByText("501 / 501", { exact:true }).waitFor();
      assert.ok(await page.evaluate(() => {
        const [hit] = CSS.highlights.get("find-current");
        return hit.endOffset === hit.endContainer.length;
      }));
      await query.press("Enter");
      await find.getByText("1 / 501", { exact:true }).waitFor();
      await query.press("Shift+Enter");
      await find.getByText("501 / 501", { exact:true }).waitFor();
      await heading.evaluate(el => el.lastChild.remove());
      await query.fill("no-such-match");
      await find.getByText("0 / 0").waitFor();
      await query.press("Escape");
      await find.waitFor({state:"detached"});
      const project = join(home, "chosen project");
      await mkdir(project);
      await desktop.evaluate(({dialog}, chosen) => {
        const original = dialog.showOpenDialog;
        const starts = globalThis.chooserStarts = [];
        dialog.showOpenDialog = async (parent, options) => {
          if (!parent || !options.properties.includes("openDirectory")) throw Error("Expected a native folder chooser");
          starts.push(options.defaultPath);
          if (starts.length === 3) dialog.showOpenDialog = original;
          return starts.length === 2 ? {canceled:false,filePaths:[chosen]} : {canceled:true,filePaths:[]};
        };
      }, project);
      const open = page.getByRole("button",{name:"添加工作区",exact:true});
      await open.click();
      const add = page.getByRole("dialog",{name:"添加工作区",exact:true});
      const path = add.getByLabel("项目路径",{exact:true});
      await path.fill("original");
      await add.getByRole("button",{name:"浏览"}).click();
      await add.getByRole("button",{name:"浏览"}).click();
      await page.waitForFunction(chosen => document.querySelector("#workspace-path").value === chosen, project);
      await add.getByRole("button",{name:"取消",exact:true}).click();
      await open.click();
      const suggested = await path.inputValue();
      assert.equal(dirname(suggested), join(env.PI_DESK_DIR,"workspaces"));
      await add.getByRole("button",{name:"浏览"}).click();
      await add.getByRole("button",{name:"添加工作区",exact:true}).click();
      await add.waitFor({state:"detached"});
      assert.ok((await stat(suggested)).isDirectory());
      assert.deepEqual(await desktop.evaluate(() => globalThis.chooserStarts), [dirname(executablePath),dirname(executablePath),project]);
    }
    if (win && !previous) {
      execFileSync(executablePath, ["-e", `
        const load = require('node:module').createRequire(require('node:path').resolve('resources/web.asar/dist/server.js'));
        load('typebox/format').Format.Set('pi-desk-test', value => value === 'pass');
        const validator = load('typebox/compile').Compile(load('typebox').Type.String({format: 'pi-desk-test'}));
        require('node:assert/strict').deepEqual(['pass', 'fail'].map(value => validator.Check(value)), [true, false]);
      `], {cwd:dirname(executablePath),env:{...env,ELECTRON_RUN_AS_NODE:"1"}});
    }
    if (win && !previous) await desktop.evaluate(({app,BrowserWindow,Menu}) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (Menu.getApplicationMenu() !== null) throw Error("Windows menu is visible");
      win.close();
      if (win.isDestroyed() || win.isVisible()) throw Error("Closing must hide to tray");
      app.emit("second-instance");
      if (!win.isVisible()) throw Error("Could not restore from tray");
    });
    if (!previous) {
      const workspaceId = await page.evaluate(async path => {
        const response = await fetch("/api/workspaces", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path })
        });
        if (!response.ok) throw new Error("Workspace creation failed: " + await response.text());
        return (await response.json()).id;
      }, home);
      await page.evaluate(checkTerminal, {workspaceId, windows:win});
    }
    await page.getByRole("button", { name: "设置", exact: true }).click();
    if (!previous) {
      await page.getByRole("combobox",{name:"语言",exact:true}).click();
      await page.getByRole("option",{name:"English",exact:true}).click();
      await page.getByRole("button",{name:"Agent settings",exact:true}).click();
      if (win) {
        await page.getByText("Windows tray notifications",{exact:true}).waitFor();
        await page.getByRole("button",{name:"Enable notifications",exact:true}).click();
        await page.getByRole("button",{name:"Turn off notifications",exact:true}).waitFor();
      }
      assert.equal(await page.getByText("Reload session resources",{exact:true}).count(),0);
      await page.getByRole("button",{name:"About",exact:true}).click();
      assert.equal(await page.evaluate(async()=>(await fetch("/api/diagnostics")).status),404);
      await page.getByRole("button",{name:"Appearance",exact:true}).click();
      await page.getByRole("combobox",{name:"Language",exact:true}).click();
      await page.getByRole("option",{name:"简体中文",exact:true}).click();
      await page.getByRole("combobox",{name:"语言",exact:true}).waitFor();
    }
    if (!previous) await page.evaluate(()=>history.replaceState(null,"","/?smoke=update"));
    origin = new URL(page.url()).origin;
    await page.getByRole("button", { name: "关于软件", exact: true }).click();
    await page.getByText("桌面版", { exact: true }).waitFor();
    const initialVersion = previous ? previous.replace(/^v/, "") : version;
    assert.equal(await page.getByLabel("软件版本", { exact: true }).textContent(), "v" + initialVersion);
    assert.equal(await desktop.evaluate(({ app }) => app.getVersion()), initialVersion);
    assert.equal((await fetch(origin + "/api/version")).status, 401);
    const check=page.getByRole("button",{name:"检查更新",exact:true});
    const available=page.getByRole("dialog",{name:"软件有更新",exact:true});
    if (!previous) {
      await check.click();
      const current=page.getByRole("dialog",{name:"当前已是最新版本"});
      await current.getByText("当前版本号：v"+version).waitFor();
      await current.getByRole("button",{name:"确定"}).click();
      await desktop.evaluate(() => {
        const updater = process.mainModule.require("electron-updater").autoUpdater;
        updater.currentVersion = new updater.currentVersion.constructor("0.0.1");
      });
      await page.reload();
      const badge=page.getByRole("button",{name:/有更新/});
      await badge.waitFor();
      assert.equal(await available.count(),0);
      await badge.click();
      await available.getByRole("button",{name:"取消"}).click();
      await page.getByRole("button",{name:"设置",exact:true}).click();
      await page.getByRole("button",{name:"关于软件",exact:true}).click();
    }
    await check.click();
    // A public update can start from a release with the old inline update controls.
    const legacyButton=page.getByRole("button",{name:"下载更新",exact:true});
    await available.or(legacyButton).waitFor();
    const legacy=previous && await legacyButton.isVisible();
    if (legacy) {
      await page.getByText("发现新版本 v"+version,{exact:true}).waitFor();
      await legacyButton.click();
    } else {
      await available.getByText("最新版本号：v"+version).waitFor();
      assert.equal(await available.getByRole("link",{name:/查看发布与升级说明/}).getAttribute("href"),`https://github.com/saucer-man/pi-desk/releases/tag/${version}`);
      await available.getByRole("button",{name:"更新",exact:true}).click();
      await page.getByRole("progressbar",{name:"下载进度"}).waitFor();
    }
    const action = { name: mac ? "打开安装包" : legacy ? "重启并安装" : "确定", exact: true };
    const install = legacy ? page.getByRole("dialog", { name:"设置", exact:true }).getByRole("button", action) : check;
    const prompt = page.getByRole("dialog", { name: legacy ? (mac ? "现在打开安装包吗？" : "现在重启并安装更新吗？") : "更新已下载" });
    await (legacy ? install : prompt).waitFor({ timeout: 240000 });
    const confirm = !legacy || await prompt.isVisible();
    if (confirm) {
      const later = prompt.getByRole("button", { name:legacy || mac ? "稍后" : "暂不重启" });
      await later.waitFor();
      assert.ok((await prompt.innerText()).includes("v" + version));
      assert.ok(await later.evaluate(el => el === document.activeElement));
      await later.click();
      await prompt.waitFor({state:"hidden"});
      await install.click();
      await prompt.waitFor();
      assert.ok(await later.evaluate(el => el === document.activeElement));
      if (!previous) {
        await page.mouse.click(2,2);
        await page.keyboard.press("Escape");
      }
      await prompt.getByRole("button",{name:"关闭",exact:true}).click();
      await prompt.waitFor({state:"hidden"});
    }
    const appDir = dirname(executablePath);
    const file = win ? join(appDir,(await readdir(appDir)).find(name => name.startsWith(".pi-desk-update-")), "update.zip") : await desktop.evaluate(({ app }, name) => process.platform === "darwin"
      ? process.mainModule.require("node:path").join(app.getPath("userData"), name)
      : process.mainModule.require("electron-updater").autoUpdater.installerPath, name);
    const bytes = (await stat(file)).size;
    assert.equal(bytes, (await stat(join(output, name))).size);
    assert.ok(bytes > 0);
    if (mac) execFileSync("hdiutil", ["verify", file]);
    console.log("Verified update payload:", name, bytes);
    if (win || process.env.GITHUB_ACTIONS) {
      const oldImage = !win && !mac ? await stat(env.APPIMAGE) : undefined;
      if (oldImage) await desktop.evaluate(() => {
        process.mainModule.require("electron-updater").autoUpdater.spawnLog = () => {};
      });
      try {
        if (confirm) await install.click();
        const proceed = confirm ? prompt.getByRole("button", action) : install;
        await Promise.all([once(desktop, "close", { signal: AbortSignal.timeout(90000) }), proceed.click()]);
      } catch (error) { throw new Error(`Update handoff failed: ${error.message}\n${diagnostic}`); }
      desktop = undefined;
      if (win) {
        const deadline = Date.now()+120000;
        while (await stat(dirname(file)).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) {
          if (Date.now() > deadline) throw Error("Timed out waiting for portable folder update");
          await new Promise(resolve=>setTimeout(resolve,500));
        }
        // Close only the newly launched copy inside this test's temporary directory.
        execFileSync("powershell",["-NoProfile","-Command",`
          $ErrorActionPreference = 'Stop'
          Add-Type -Name ConsoleProbe -Namespace Test -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool AttachConsole(int pid);'
          $limit = (Get-Date).AddSeconds(60)
          do {
            $main = Get-Process | Where-Object Path -eq $env:PI_TEST_PORTABLE | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1
            if ($main) {
              $attached = [Test.ConsoleProbe]::AttachConsole($main.Id)
              $main.Kill()
              if ($attached) { throw 'Relaunched Pi Desk is attached to a console' }
              if ($main.WaitForExit(10000)) { exit 0 }
              exit 1
            }
            Start-Sleep -Milliseconds 250
          } while ((Get-Date) -lt $limit)
          exit 1`], {env:{...process.env,PI_TEST_PORTABLE:executablePath},windowsHide:true,stdio:"pipe"});
        const runtime = execFileSync(executablePath, [join(appDir,"resources/web.asar/dist/server.js"), "--version"],
          {env:{...env,ELECTRON_RUN_AS_NODE:"1"},encoding:"utf8"}).trim();
        assert.equal(runtime, version);
        assert.equal(await readFile(join(appDir, "my-note.txt"), "utf8"), "keep");
      } else if (oldImage) {
        assert.notEqual((await stat(env.APPIMAGE)).ino, oldImage.ino);
        assert.equal((await stat(env.APPIMAGE)).size, bytes);
      }
      console.log("Verified installer handoff and Host shutdown.", previous ? `${previous} -> ${version}` : "");
    }
  } finally {
    feed.closeAllConnections();
    feed.close();
    await desktop?.close();
    if (resolve(dirname(home)) === tempRoot && basename(home).startsWith("pi-desk-smoke-")) {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  await assert.rejects(fetch(origin + "/api/version", { signal: AbortSignal.timeout(2000) }));
  console.log("Desktop window, update check and Host shutdown verified.");
}

smoke().catch(error => {
  console.error(error);
  if (process.env.GITHUB_ACTIONS) console.error("::error::" + String(error.stack).replaceAll("%", "%25").replaceAll("\n", "%0A").replaceAll("\r", "%0D"));
  process.exitCode = 1;
});
