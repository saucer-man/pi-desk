# Pi Desk

Pi Desk 是基于 **Node.js + Pi SDK + React** 的开源编码工作台，在浏览器中运行。

支持独立会话、子 agent、执行轨迹、Token / 上下文统计，以及模型、prompt、skills、MCP 和插件管理。SSH 工作区由本机 Pi SDK 调用远端 Go helper；会话保存在 `~/.pi`，与 Pi 原生客户端共用，同一会话避免同时写入。

## 运行

### 直接运行

使用 **Node.js 26.x 的最新稳定版**和 **Git** 运行 GitHub Releases 中的预构建包。

```sh
npx https://github.com/saucer-man/pi-desk/releases/download/v2.1.1/pi-desk.tgz web
```

默认监听 `127.0.0.1:30140`。使用 `--secret <口令>` 指定登录口令，省略时每次启动随机生成。服务会输出并打开登录链接，浏览器验证口令后移除地址栏中的 `secret`，通过 Cookie 保持登录。持有完整链接的人可以操作 Pi Desk，请将链接当作口令保管。服务重启后需要重新登录。在「设置 → 模型管理」配置模型后即可开始使用。

使用 `--no-open` 关闭自动打开浏览器，使用 `--port` 指定端口。

无需 npm 账号，也无需手动下载或本机构建。SSH 需要本机 OpenSSH，远端无需 Node.js 或 Go。部分环境安装 PTY 依赖时需要 Python 3 和 C++ 编译工具。

### 从源码运行

另需 **Go 1.25+**，用于构建远端 helper。

```sh
git clone https://github.com/saucer-man/pi-desk.git
cd pi-desk
npm ci
npm run build
npm start
```

使用 `--host` 指定监听地址。例如，在所有 IPv4 网卡上监听：

```sh
npm start -- --host 0.0.0.0 --port 30140 --no-open
```

在同一局域网的设备上，打开启动输出中对应网卡的 `Pi Desk (LAN)` 完整链接。只需监听一张网卡时，将 `0.0.0.0` 换成本机的局域网 IP，例如 `192.168.1.20`，然后使用启动时输出的登录链接。

使用 `npm run dev` 启动开发服务，使用 `npm run check` 构建并运行测试。程序升级会保留 `~/.pi` 中的数据。

## 运行截图

真实运行界面，使用演示会话。

![对话页面](docs/screenshots/chat.jpg)

![设置页面](docs/screenshots/settings.jpg)

## 反馈与许可

问题反馈：[GitHub Issues](https://github.com/saucer-man/pi-desk/issues)。

[Apache-2.0](LICENSE)。部分界面组件与样式来自 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，相关许可见 [DSH LICENSE](frontend/src/web/dsh/LICENSE.txt)。
