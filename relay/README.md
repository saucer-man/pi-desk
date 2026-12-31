# Pi Desk 中继

`relay.py` 是 Pi Desk 的单文件中继，依赖 Python >= 3.9

## 直接运行

把 `relay.py` 复制到服务器后执行：

```sh
python3 relay.py \
  --host 0.0.0.0 \
  --port 50000 \
  --key "$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
```

## Pi Desk 设置

在远程访问设置中填写：

```text
服务器地址：http://服务器地址:50000
服务器 Key：与启动命令相同的 Key
```

使用 `http://` 时，电脑端会使用 `ws://` 连接中继。中继离线时返回 503，浏览器会在桌面端重新连接后自动重试。

## Docker 运行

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