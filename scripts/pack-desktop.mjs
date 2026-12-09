import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { build as bundle } from "vite";

if (process.platform === "darwin" && process.arch !== "arm64") throw new Error("Build the macOS desktop package with ARM64 Node.js on Apple Silicon.");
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
  const modules = join(stage, "node_modules");
  const windows = process.platform === "win32";
  const archive = join(stage, "web.asar");
  if (windows) {
    // Keep every public entry and share its modules so extensions see the same TypeBox registries.
    // The runner's 8.3 TEMP alias and Vite's resolved imports must identify the same modules.
    const typebox = await realpath(join(modules, "typebox"));
    const { exports } = JSON.parse(await readFile(join(typebox, "package.json"), "utf8"));
    const entry = Object.fromEntries(Object.values(exports).map(({ import: file }) => [
      file.replace(/^\.\/build\/|\.mjs$/g, ""), resolve(typebox, file)
    ]));
    await bundle({
      configFile: false, publicDir: false,
      build: { outDir: join(typebox, "build"), emptyOutDir: true, target: "esnext", minify: false,
        lib: { entry, formats: ["es"], fileName: (_, name) => name + ".mjs" } }
    });
    // Electron reads JS in place. PTY binaries and Playwright subprocesses need real paths.
    await require("@electron/asar").createPackageWithOptions(stage, archive, { globOptions: { ignore: [
      "**/node_modules/{node-pty,playwright-core,.bin}/**", "**/*.{map,d.ts,d.mts,d.cts}", "**/package-lock.json", "**/.package-lock.json",
      "**/node_modules/{openai,@anthropic-ai/sdk}/src/**"
    ] } });
  }
  await build({
    projectDir: desktop,
    publish: "never",
    config: {
      ...(process.platform === "darwin" && !process.env.CSC_LINK ? { mac: { ...settings.mac, identity: "-", hardenedRuntime: false } } : {}),
      publish: { ...settings.publish, channel: process.platform === "darwin" ? "latest-" + process.arch : "latest" },
      extraMetadata: { version },
      extraResources: windows ? [
        { from: archive, to: "web.asar" },
        { from: modules, to: "node_modules", filter: [
          "playwright-core/**/*", "node-pty/{LICENSE,package.json,lib/**/*,prebuilds/win32-" + process.arch + "/**/*}",
          "!**/*.{pdb,map,d.ts,d.mts,d.cts}"
        ] }
      ] : [
        { from: stage, to: "web", filter: ["**/*", "!package-lock.json"] },
        // Builder skips a root node_modules directory when copying a containing directory.
        {
          from: modules, to: "web/node_modules",
          filter: ["**/*", "!.package-lock.json", "!node-pty/prebuilds/!(" + process.platform + "-" + process.arch + ")/**", "!.bin/**"]
        }
      ]
    }
  });
  if (windows) {
    const url = "Pi-Desk-windows-x64-portable.zip";
    const file = resolve("build/desktop", url);
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const sha512 = hash.digest("base64");
    await writeFile(resolve("build/desktop/portable-zip.yml"), JSON.stringify({version, files:[{url, sha512, size:(await stat(file)).size}], path:url, sha512}));
  }
} finally {
  if (resolve(dirname(stage)) === resolve(tmpdir()) && basename(stage).startsWith("pi-desk-desktop-")) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
