import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {pipeline} from "node:stream/promises";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("Build this package on Windows x64.");
if (!execFileSync(process.execPath, ["--help"], {encoding:"utf8"}).includes("--vfs-load")) throw Error("This Node.js build does not support --vfs-load.");
const root = process.cwd(), version = JSON.parse(await readFile("package.json", "utf8")).version;
const output = resolve("build/npm"), stage = await mkdtemp(join(tmpdir(), "pi-desk-win-"));
const app = join(stage, "app"), payload = join(stage, "payload");
const npm = process.env.npm_execpath || join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
try {
  await mkdir(app);
  await mkdir(payload);
  await mkdir(output, {recursive:true});
  const [pack] = JSON.parse(execFileSync(process.execPath, [npm, "pack", "--dry-run", "--ignore-scripts", "--json"], {encoding:"utf8"}));
  for (const {path} of pack.files) {
    if (path.startsWith("docs/screenshots/")) continue;
    await mkdir(dirname(join(app, path)), {recursive:true});
    await copyFile(join(root, path), join(app, path));
  }
  await copyFile("package-lock.json", join(app, "package-lock.json"));
  execFileSync(process.execPath, [npm, "ci", "--omit=dev", "--workspaces=false", "--prefer-offline", "--no-audit", "--no-fund"], {cwd:app, stdio:"inherit"});

  // Workers inherit the mounted archive. A Node fork passes its own script as the first argument.
  await writeFile(join(app, "index.js"), `import {createRequire} from "node:module";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
if (process.send && isAbsolute(process.argv[2] || "")) {
  process.argv.splice(1, 1);
  await import(pathToFileURL(createRequire(import.meta.url).resolve(process.argv[1])).href);
} else {
  await import("./dist/server.js");
}
`);
  const exclude = ["*.map", "*.pdb", "*.d.ts", "*.d.mts", "*.d.cts", "node_modules/.bin", "node_modules/.package-lock.json",
    "node_modules/node-pty/deps", "node_modules/node-pty/src", "node_modules/node-pty/prebuilds/darwin-*",
    "node_modules/node-pty/prebuilds/linux-*", "node_modules/node-pty/prebuilds/win32-arm64"];
  execFileSync("tar.exe", ["-acf", join(payload, "app.zip"), ...exclude.map(pattern => "--exclude=" + pattern),
    "-C", app, "index.js", "package.json", "LICENSE", "README.md", "dist", "frontend", "internal", "build", "node_modules"], {stdio:"inherit"});
  await copyFile(process.execPath, join(payload, "node.exe"));
  const license = execFileSync("curl.exe", ["--fail", "--silent", "--show-error", "--location", "--retry", "2", "--max-time", "45",
    "https://raw.githubusercontent.com/nodejs/node/" + process.version + "/LICENSE"], {encoding:"utf8"});
  const goRoot = execFileSync("go", ["env", "GOROOT"], {encoding:"utf8"}).trim();
  await writeFile(join(payload, "LICENSE.txt"), [await readFile("LICENSE", "utf8"), license, await readFile(join(goRoot, "LICENSE"), "utf8")].join("\n\n"));
  const archive = join(stage, "payload.zip");
  execFileSync("tar.exe", ["-acf", archive, "-C", payload, "node.exe", "app.zip", "LICENSE.txt"], {stdio:"inherit"});
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  const id = digest.digest("hex").slice(0, 24);
  const file = join(output, `Pi-Desk-${version}-windows-x64.exe`), temporary = file + "." + process.pid + ".tmp";
  try {
    execFileSync("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -X main.bundleID=" + id, "-o", temporary, "./cmd/pi-desk-windows"], {stdio:"inherit", env:{...process.env, GOOS:"windows", GOARCH:"amd64", CGO_ENABLED:"0"}});
    await pipeline(createReadStream(archive), createWriteStream(temporary, {flags:"a"}));
    await rename(temporary, file);
  } finally { await rm(temporary, {force:true}); }
  console.log(file);
} finally {
  if (dirname(stage) === tmpdir()) await rm(stage, {recursive:true, force:true, maxRetries:3});
}
