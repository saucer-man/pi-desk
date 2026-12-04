import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const npm = process.env.npm_execpath;
const stage = await mkdtemp(join(tmpdir(), "pi-desk-desktop-"));
const desktop = resolve("desktop");
try {
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const [pack] = JSON.parse(execFileSync(process.execPath, [npm, "pack", "--dry-run", "--ignore-scripts", "--json"], { encoding: "utf8" }));
  for (const { path } of pack.files) {
    if (path.startsWith("docs/screenshots/")) continue;
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await copyFile(path, join(stage, path));
  }
  await copyFile("package-lock.json", join(stage, "package-lock.json"));
  execFileSync(process.execPath, [npm, "ci", "--omit=dev", "--workspaces=false", "--no-audit", "--no-fund"], { cwd: stage, stdio: "inherit" });

  const require = createRequire(join(desktop, "package.json"));
  const { build } = require("electron-builder");
  const { build: settings } = require("./package.json");
  await build({
    projectDir: desktop,
    publish: "never",
    config: {
      ...(process.platform === "darwin" && !process.env.CSC_LINK ? { mac: { ...settings.mac, identity: "-", hardenedRuntime: false } } : {}),
      publish: { ...settings.publish, channel: process.platform === "darwin" ? "latest-" + process.arch : "latest" },
      extraMetadata: { version },
      extraResources: [
        { from: stage, to: "web", filter: ["**/*", "!package-lock.json"] },
        // Builder skips a root node_modules directory when copying a containing directory.
        {
          from: join(stage, "node_modules"), to: "web/node_modules",
          filter: ["**/*", "!.package-lock.json", "!node-pty/prebuilds/!(" + process.platform + "-" + process.arch + ")/**", "!.bin/**"]
        }
      ]
    }
  });
  if (process.platform === "win32") {
    const url = "Pi-Desk-windows-x64-portable.exe";
    const file = resolve("build/desktop", url);
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const sha512 = hash.digest("base64");
    await writeFile(resolve("build/desktop/portable.yml"), JSON.stringify({version, files:[{url, sha512, size:(await stat(file)).size}], path:url, sha512}));
  }
} finally {
  if (resolve(dirname(stage)) === resolve(tmpdir()) && basename(stage).startsWith("pi-desk-desktop-")) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
