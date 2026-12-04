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

从[项目主页](https://saucer-man.github.io/pi-desk/)下载最新版。Windows x64 将便携 EXE 保存到可写目录，双击即可运行，macOS 按芯片选择 Apple 芯片或 Intel 版 DMG，并将 Pi Desk 拖入「应用程序」。Linux x64 为 AppImage 添加执行权限后运行。Git 工作区需要安装 Git。

Windows 关闭窗口后会留在系统托盘并继续执行任务。单击图标恢复窗口，右键选择「退出 Pi Desk」结束应用。使用旧 Setup 版的用户，请从主页下载一次便携版。

在「设置 → 关于软件」中检查并下载更新。Windows 和 Linux 点击「重启并安装」。macOS 点击「打开安装包」，将新版本拖入「应用程序」并替换旧版。

在目标操作系统上用 Node.js 26.x 和 Go 1.25+ 构建。

```powershell
npm ci
npm run pack:desktop
```

安装包和更新清单位于 `build/desktop/`。在对应提交的 main 分支 CI 全部通过后推送版本标签。GitHub Actions 会将这次 CI 已验证的桌面安装包和网页预构建包原样发布。要重试已有标签的发布，可推送同名的 release 分支，如 `release/v2.2.0`。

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

[Pi Desk 项目主页](https://saucer-man.github.io/pi-desk/) 由 GitHub Pages 发布。更新 [gh-pages 分支](https://github.com/saucer-man/pi-desk/tree/gh-pages) 根目录中的主页文件后，GitHub 会自动部署。
