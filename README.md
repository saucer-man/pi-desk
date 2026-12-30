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

## 手机扫码访问

点击左下角版本号前的手机图标「扫码链接」，进入「远程访问设置」。远程访问默认关闭，服务器地址和 Key 默认留空。

- **局域网**　选择与手机同网的电脑地址，开启访问。Pi Desk 使用 OpenSSL（Windows 优先使用 Git 自带版本）生成本机 HTTPS 证书。首次连接需核对扫码面板中的 SHA-256 指纹并在手机上信任对应证书。地址或证书变化后需重新核对。
- **公网中继**　填入自己管理的服务器地址及服务器 Key，开启访问。支持普通 `http://` 地址，电脑会相应使用 `ws://` 连接。中继可接触经它转发的任务数据，请只使用可信服务器。清空地址并保存可切回局域网，更换服务器、Key 或局域网地址会撤销原设备授权。

选择有效期并生成二维码。服务器 Key 只用于电脑连接中继，不写入二维码。扫码链接使用一次性登录 Secret，与电脑启动口令独立。浏览器读取 `#secret=…` 后会清除地址栏中的口令，确认连接后换取独立的 HttpOnly Cookie。有效期从生成链接时计算，默认 10 分钟。长期授权可在「已授权设备」中手动撤销，清除浏览器 Cookie 后需重新扫码。请保护 Pi Desk 数据目录中的 `mobile.json` 和证书私钥。

**扫码即授予完整的电脑端 Pi Desk 权限。** 持有链接的人可以登录、读写文件、执行命令、修改设置及授权其他设备。只把二维码提供给可信设备。旧版受限授权和二维码会失效，需要重新生成。撤销授权会断开该设备的实时连接，不会终止已经启动的任务或命令。

打开会话后扫码会进入同一个 `?sessionId=…` 网页。公网和局域网都直接使用电脑端的网页、接口、实时事件及终端，电脑需保持在线。中继只转发请求和 WebSocket 帧，不提供网页、不缓存资源，也不保存任务数据。电脑短暂离线时页面会在连接恢复后自动重试。右侧面板可打开文件、终端和浏览器。终端命令、系统剪贴板和本机应用操作在运行 Pi Desk 的电脑上执行。切换标签或关闭面板后可重新连接终端，点击「结束终端」会结束该工作区的共享终端。

### 自托管中继

中继是根目录的单文件 `relay.py`，只依赖 Python 3.9 及以上版本的标准库。复制这个文件到服务器后直接运行即可，不需要 Node.js、npm、证书、CDN 或 Nginx。

```sh
python3 relay.py --host 0.0.0.0 --port 50000 --key "$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
```

也可以使用环境变量启动。`PI_RELAY_KEY` 需要和 Pi Desk 设置中的服务器 Key 完全一致。

```sh
PI_RELAY_KEY='replace-with-a-long-random-key' PORT=50000 python3 relay.py
```

然后在 Pi Desk 的远程访问设置中填入 `http://服务器地址:50000` 和相同的 Key。中继只接受 `/connect/<desk-id>` 的电脑 WebSocket，以及 `/d/<desk-id>/...` 的网页请求和终端 WebSocket。它不提供静态网页、不缓存构建文件、不保存任务数据。电脑离线时返回 503，重新连接后浏览器会自动重试。

服务器需要在云安全组或主机防火墙中放行 TCP 50000。例如使用 UFW 时执行 `sudo ufw allow 50000/tcp`。如果使用其他端口，把命令和 Pi Desk 地址中的 `50000` 一起替换即可。

这是明文 HTTP 和 `ws://` 部署，登录口令、文件内容和命令会经过网络传输。请在可信局域网、VPN 或其他受控网络中使用，并在服务器防火墙中只开放需要的端口。需要公网加密时可在网络边界自行增加 TLS，但 Pi Desk 不再强制要求 HTTPS 或 WSS。

## 发布 Release

1. 同步根目录和 `frontend` 的版本号、`package-lock.json`、`CHANGELOG.md` 和 `docs/index.html` 中的启动命令。提交前在本地运行 `npm test`，Windows 便携版可用 `npm run pack:win` 和 `node desktop/smoke.cjs` 验证。
2. 将发布提交推送到 `main`，再推送与版本号一致的标签，例如 `git tag -a 2.6.4 -m "Pi Desk 2.6.4"` 和 `git push origin 2.6.4`。正式版标签不带 `v`，其他标签发布为预发布版。
3. `main` 独立同步官网。标签触发三平台并行编译打包，发布后核对公开校验清单和下载链接。PR 和手动运行只构建产物。

推送触发的任务失败后，GitHub Actions 最多自动重试两次，只重跑失败项和依赖它们的任务。仍失败时，在原运行中查看日志并选择 **Re-run failed jobs**，无需空提交或重新打标签。
