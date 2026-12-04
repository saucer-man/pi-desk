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

### Windows x64 单文件版

双击 `Pi-Desk-<版本>-windows-x64.exe`，在默认浏览器中使用。EXE 自带 Node.js。首次启动会在 `%LOCALAPPDATA%\Pi Desk\runtime` 缓存运行时、应用归档和许可证，后续启动复用这些文件。Git 工作区需要安装 Git。

在 Windows x64 上用支持 `--vfs-load` 的 Node.js（已验证 26.14.0）和 Go 构建：

```powershell
npm ci
npm run pack:win
```

生成的 EXE 位于 `build/npm/`，支持下方的端口和登录参数。

### 直接运行

使用 **Node.js 26.x 的最新稳定版**和 **Git** 运行 GitHub Releases 中的预构建包。

```sh
npx https://github.com/saucer-man/pi-desk/releases/download/v2.1.5/pi-desk.tgz web
```

默认监听 `127.0.0.1:30140`，在「设置 → 模型管理」配置模型后即可开始使用。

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

真实运行界面，使用演示会话。

![对话页面](docs/screenshots/chat.jpg)

![设置页面](docs/screenshots/settings.jpg)
