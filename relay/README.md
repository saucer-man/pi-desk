# Pi Desk 中继

`relay.py` 是 Pi Desk 的单文件中继，只依赖 Python 3.9 及以上版本的标准库。它不提供静态网页，不缓存构建资源，不保存任务数据，也不需要 Node.js、npm、证书、CDN 或 Nginx。

中继只转发以下连接：

- `/connect/<desk-id>`，电脑端连接中继的 WebSocket
- `/d/<desk-id>/...`，浏览器访问电脑端的 HTTP 请求
- `/d/<desk-id>/api/terminal/...`，终端 WebSocket

## 直接运行

把 `relay.py` 复制到服务器后执行：

```sh
python3 relay.py \
  --host 0.0.0.0 \
  --port 50000 \
  --key "$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
```

也可以使用环境变量：

```sh
PI_RELAY_KEY='replace-with-a-long-random-key' \
PORT=50000 \
python3 relay.py
```

`PI_RELAY_KEY` 需要和 Pi Desk 远程访问设置中的服务器 Key 完全一致。
服务器 Key 至少需要 24 个可打印 ASCII 字符，建议使用上面的随机生成命令。

## Pi Desk 设置

在远程访问设置中填写：

```text
服务器地址：http://服务器地址:50000
服务器 Key：与启动命令相同的 Key
```

使用 `http://` 时，电脑端会使用 `ws://` 连接中继。中继离线时返回 503，浏览器会在桌面端重新连接后自动重试。

## 防火墙

云安全组或主机防火墙需要放行 TCP 50000。使用 UFW 时可以执行：

```sh
sudo ufw allow 50000/tcp
```

如果使用其他端口，把启动命令和 Pi Desk 地址中的 `50000` 一起替换。

## Docker 运行

不需要构建镜像，直接使用官方 Python 镜像挂载这个文件：

```sh
docker run -d --name pi-desk-relay --restart unless-stopped \
  -p 50000:50000 \
  -e PI_RELAY_KEY='replace-with-a-long-random-key' \
  -e PI_RELAY_MAX_CONNECTIONS=256 \
  -v "$PWD/relay.py:/relay.py:ro" \
  python:3.12-alpine \
  python /relay.py --host 0.0.0.0 --port 50000
```

默认最多保持 256 个并发连接，可以通过 `--max-connections` 或 `PI_RELAY_MAX_CONNECTIONS` 调整。HTTP 请求头和请求体读取超时为 30 秒，WebSocket 空闲超时为 180 秒。中继会定期发送 WebSocket ping，正常连接会自动保持。

## 安全提示

这是明文 HTTP 和 `ws://` 部署，登录口令、文件内容和命令会经过网络传输。请只在可信局域网、VPN 或其他受控网络中使用，并限制服务器端口的访问来源。需要公网加密时可以在网络边界自行增加 TLS，但 Pi Desk 不强制要求 HTTPS 或 WSS。
