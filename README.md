# Pi Desk

Pi Desk是基于[PI SDK](https://pi.dev/)的开源agent，可与官方Pi CLI共享会话，可在 Windows、macOS、Linux 和浏览器中运行。支持：
- mcp、skill、插件管理等agent常用功能
- 角色管理：可自定义角色，等同于编辑system prompt
- 模式管理：可自定义模式，每种模式都可以选择加载的插件、skill、mcp等，只加载所需的东西，减少上下文
- ssh remote：可设置ssh remote作为工作区来进行远程开发
- 远程访问：支持手机端局域网访问，如需公网访问，需要公网服务器部署专有 relay 服务

![界面预览1](docs/screenshots/readme-home.png)

![界面预览2](docs/screenshots/readme-settings.png)

## 开始使用

从[release](https://github.com/saucer-man/pi-desk/releases)中下载对应平台程序，或者直接运行网页版本

```
npx https://github.com/saucer-man/pi-desk/releases/latest/download/pi-desk.tgz web
```

1. 在「设置 → 模型管理」登录模型服务或填写 API Key。如果已有 Pi 配置会直接复用
2. 在侧栏添加工作区，选择本地目录或通过 SSH 连接远程目录
3. 打开已有会话，或点击「新建任务」并选择模型。输入任务后，在「轨迹」中查看工具调用，在右侧面板检查文件改动


## 远程访问

### 自托管中继

如果在局域网内远程访问则跳过此步骤，如需公网访问的话，需要搭建自托管中继，详见 [`relay/README.md`](relay/README.md)。


### 扫码访问

点击左下角版本号前的手机图标「扫码链接」，进入「远程访问设置」

- **局域网**　选择与手机同网的电脑地址，开启访问
- **公网中继**　填入自己管理的服务器地址及服务器 Key，开启访问。清空地址并保存则自动切回局域网

选择有效期并生成二维码，默认 10 分钟。长期授权可在「已授权设备」中手动撤销，清除浏览器 Cookie 后需重新扫码




