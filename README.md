# Pi Desk

Pi Desk 是基于 **Node.js + Pi SDK + React** 的开源agent

特点
- 支持和原生pi agent共存，共享session会话
- 内置subagent、todo、goal、request_user_input问答插件
- 支持以ssh远程目录作为工作区
- 支持执行轨迹（dsh同款）
- 支持token / 上下文统计（dsh同款）
- 支持导入各类模型，支持设置模型代理，支持prompt、skills、MCP 和插件管理


## 运行

### 桌面版

从[项目主页](https://saucer-man.github.io/pi-desk/)下载最新版。Windows x64 将便携 ZIP 全部解压到可写目录，以后双击目录中的 `Pi Desk.exe` 即可运行。Apple 芯片 Mac 打开 ARM64 DMG，将 Pi Desk 拖入「应用程序」。Linux x64 为 AppImage 添加执行权限后运行。Git 工作区需要安装 Git。

Windows 关闭窗口后会留在系统托盘并继续执行任务。单击图标恢复窗口，右键选择「退出 Pi Desk」结束应用。使用旧安装版或单文件便携版的用户，请先从托盘退出旧版，再下载并解压 ZIP。

在「设置 → 关于软件」中检查并下载更新。Windows 和 Linux 点击「重启并安装」。macOS 点击「打开安装包」，将新版本拖入「应用程序」并替换旧版。

在目标操作系统上用 Node.js 26.x 和 Go 1.25+ 构建。

```powershell
npm ci
npm run pack:desktop
```

Windows 也可以运行 `npm run pack:win`。便携包是 `build/desktop/Pi-Desk-windows-x64-portable.zip`，更新清单是同目录的 `portable-zip.yml`。运行 `node desktop/smoke.cjs` 会解压并启动成品，验证工作区、终端、更新和退出。

### 发布 Release

1. 将根目录、`frontend/` 的包版本和根锁文件同步到目标版本。在[更新日志](CHANGELOG.md)的 `## v<版本>` 标题下记录用户可见的变化。产品变更和主页改动一起合入 `main`。
2. 等待该提交的 `verify` 工作流通过。通用 Go、SDK 和 Web 测试在 Linux 上运行，Windows 另测本机 API 和 Edge 集成，macOS 另测 ARM64 SSH helper。CI 验证 Windows x64、macOS ARM64 和 Linux x64 三种桌面包，并在 Linux 上验证 Web 包。`main` 上的 `homepage` 作业会同步主页并等待 Pages 构建完成。
3. 给这次通过验证的提交打上与包版本一致的标签，例如 `git tag v2.4.0 <提交SHA>`，然后执行 `git push origin v2.4.0`。将示例版本替换为本次版本。
4. `release` 作业复用该提交的 CI 产物，检查版本、安装包和更新清单，生成 `SHA256SUMS` 后发布 GitHub Release。稳定版成为 latest，预发布版保留独立下载地址。
5. 稳定版发布后，检查 `published-update` 作业。它从公开主页下载各平台的包，校验哈希并测试启动和更新。失败时重跑失败作业。也可将指向同一标签提交的 `release/v<版本>` 分支推送到远端重试。CI 会补齐未发布的草稿，对已发布版本核对校验清单。

### 直接运行

使用 **Node.js 26.x 的最新稳定版**和 **Git** 运行 GitHub Releases 中的预构建包。

```sh
npx https://github.com/saucer-man/pi-desk/releases/latest/download/pi-desk.tgz web
```

默认监听 `127.0.0.1:30140`，在「设置 → 模型管理」配置模型后即可开始使用。

如果 npx 复用了旧版缓存，请从[项目主页](https://saucer-man.github.io/pi-desk/#web)复制带版本号的启动命令。

- 使用 `--secret <口令>` 指定登录口令，省略时每次启动随机生成
- 使用 `--no-open` 关闭自动打开浏览器
- 使用 `--host` 指定监听地址
- 使用 `--port` 指定端口

### 从源码运行

另需 **Go 1.25+**，用于构建远端 helper。

```sh
git clone https://github.com/saucer-man/pi-desk.git
cd pi-desk
npm ci
npm run build
npm start
```

## 运行截图

以下截图来自 Pi Desk v2.3.1 Windows 桌面版，使用演示工作区。

![对话中查看笔记排序规则，右侧预览引用的代码文件](docs/screenshots/chat.jpg)

![Agent 设置中的重试次数、Windows 托盘通知和发送快捷键](docs/screenshots/settings.jpg)

## 项目主页

[Pi Desk 项目主页](https://saucer-man.github.io/pi-desk/) 的源文件在 `docs/`。主页、样式、截图及其他静态资源随 `main` 合入，由 CI 同步到 `gh-pages` 并请求 Pages 构建。Markdown 文档保留在源码仓库。仓库的 Pages 发布源应设为 `gh-pages` 分支的根目录。主页的桌面下载链接指向最新稳定 Release，并读取该版本号生成 Web 启动命令。
