# Pi Desk 中继

`relay.py` 是 Pi Desk 的单文件中继，依赖 Python >= 3.9

## 直接运行

把仓库中的 `relay/relay.py` 复制到服务器后执行：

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
