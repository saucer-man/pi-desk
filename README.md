# Pi Desk

Pi Desk 为终端里的编程助手 [Pi](https://pi.dev/) 提供开源图形界面。它在本机运行 Pi SDK，与 Pi CLI 共享会话。终端里开始的任务，可以在桌面或浏览器中继续。

打开本地项目或 SSH 远程目录后，可以一边和 Agent 对话，一边查看它执行的命令、修改的文件和代码差异。

[界面预览](docs/screenshots/chat.jpg) · [更新日志](CHANGELOG.md)

## 启动

### [下载桌面版](https://saucer-man.github.io/pi-desk/)

- **Windows x64** 将 ZIP 完整解压到可写目录，运行 `Pi Desk.exe`。关闭窗口后任务会继续运行，彻底退出请右键单击托盘图标。
- **macOS（Apple 芯片）** 打开 DMG，将 Pi Desk 拖入「应用程序」。
- **Linux x64** 为 AppImage 添加执行权限后运行。

### 运行网页版

安装 Node.js 26.x 和 Git 后，在终端运行以下命令。浏览器会自动打开本地页面。

```sh
npx https://github.com/saucer-man/pi-desk/releases/latest/download/pi-desk.tgz web
```

默认地址为 `http://127.0.0.1:30140`，每次启动会生成随机口令。若 npx 启动了旧版，请使用[带版本号的命令](https://saucer-man.github.io/pi-desk/#web)。

## 开始使用

1. 在「设置 → 模型管理」登录模型服务或填写 API Key。已有 Pi 配置可直接复用。
2. 在侧栏添加工作区，选择本地目录或通过 SSH 连接远程目录。使用 Git 工作区需安装 Git。
3. 打开已有会话，或点击「新建任务」并选择模型。输入任务后，在「轨迹」中查看工具调用，在右侧面板检查文件改动。

桌面版可在「设置 → 关于软件」检查更新。

## 发布 Release

1. 同步根目录和 `frontend` 的版本号、`package-lock.json`、`CHANGELOG.md` 和 `docs/index.html` 中的启动命令。提交前在本地运行 `npm test`，Windows 便携版可用 `npm run pack:win` 和 `node desktop/smoke.cjs` 验证。
2. 将发布提交推送到 `main`，再推送与版本号一致的标签，例如 `git tag -a 2.6.4 -m "Pi Desk 2.6.4"` 和 `git push origin 2.6.4`。正式版标签不带 `v`，其他标签发布为预发布版。
3. `main` 独立同步官网。标签触发三平台并行编译打包，发布后核对公开校验清单和下载链接。PR 和手动运行只构建产物。

推送触发的任务失败后，GitHub Actions 最多自动重试两次，只重跑失败项和依赖它们的任务。仍失败时，在原运行中查看日志并选择 **Re-run failed jobs**，无需空提交或重新打标签。
