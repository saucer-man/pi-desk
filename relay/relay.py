#!/usr/bin/env python3
"""Tiny Pi Desk relay.

The relay has no web server, static files, cache, TLS, or external dependency.
It only forwards HTTP requests and WebSocket frames between a browser and the
Pi Desk process that owns the requested desk id.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import queue
import secrets
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_BODY = 32 * 1024 * 1024


def json_bytes(value: dict) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def websocket_accept(key: str) -> str:
    return base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()


def clean_headers(headers) -> dict[str, str]:
    blocked = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
               "te", "trailer", "transfer-encoding", "upgrade", "content-length",
               "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions",
               "sec-websocket-protocol"}
    return {k.lower(): v for k, v in headers.items() if k.lower() not in blocked}


class WebSocket:
    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.lock = threading.Lock()

    def send(self, opcode: int, data: bytes = b"") -> None:
        length = len(data)
        if length < 126:
            header = bytes((0x80 | opcode, length))
        elif length <= 0xFFFF:
            header = bytes((0x80 | opcode, 126)) + length.to_bytes(2, "big")
        else:
            header = bytes((0x80 | opcode, 127)) + length.to_bytes(8, "big")
        with self.lock:
            self.sock.sendall(header + data)

    def recv(self) -> tuple[int, bytes] | None:
        header = self._read(2)
        if not header:
            return None
        first, second = header
        opcode, masked, length = first & 0x0F, bool(second & 0x80), second & 0x7F
        if length == 126:
            length = int.from_bytes(self._read(2), "big")
        elif length == 127:
            length = int.from_bytes(self._read(8), "big")
        if length > MAX_BODY:
            raise ValueError("WebSocket frame too large")
        mask = self._read(4) if masked else b""
        data = self._read(length)
        if masked:
            data = bytes(byte ^ mask[i % 4] for i, byte in enumerate(data))
        return opcode, data

    def _read(self, size: int) -> bytes:
        data = bytearray()
        while len(data) < size:
            chunk = self.sock.recv(size - len(data))
            if not chunk:
                return b""
            data.extend(chunk)
        return bytes(data)

    def close(self) -> None:
        try:
            self.send(8, b"\x03\xe8")
        except OSError:
            pass
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


class BrowserChannel:
    def __init__(self, ws: WebSocket, desk: "DeskConnection", cid: str):
        self.ws, self.desk, self.cid = ws, desk, cid

    def handle(self, message: dict) -> None:
        kind = message.get("type")
        if kind == "ws.ready":
            return
        if kind == "ws.data":
            data = base64.b64decode(message.get("data", ""))
            self.ws.send(2 if message.get("binary") else 1, data)
        elif kind == "ws.close":
            code = int(message.get("code") or 1000).to_bytes(2, "big")
            reason = str(message.get("reason") or "").encode()[:123]
            self.ws.send(8, code + reason)
            self.ws.close()


class DeskConnection:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.pending: dict[str, queue.Queue[dict]] = {}
        self.channels: dict[str, BrowserChannel] = {}
        self.lock = threading.Lock()
        self.closed = threading.Event()

    def send(self, message: dict) -> None:
        self.ws.send(1, json_bytes(message))

    def request(self, message: dict) -> queue.Queue[dict]:
        rid = message["rid"]
        result: queue.Queue[dict] = queue.Queue()
        with self.lock:
            self.pending[rid] = result
        try:
            self.send(message)
        except OSError:
            with self.lock:
                self.pending.pop(rid, None)
            raise
        return result

    def dispatch(self, message: dict) -> None:
        kind = message.get("type")
        if kind.startswith("http.response."):
            with self.lock:
                result = self.pending.get(str(message.get("rid")))
            if result:
                result.put(message)
        elif kind.startswith("ws."):
            channel = self.channels.get(str(message.get("cid")))
            if channel:
                channel.handle(message)

    def close(self) -> None:
        if self.closed.is_set():
            return
        self.closed.set()
        with self.lock:
            pending = list(self.pending.values())
            self.pending.clear()
            self.channels.clear()
        for result in pending:
            result.put({"type": "relay.error", "error": "desktop disconnected"})
        self.ws.close()


class RelayState:
    def __init__(self, key: str):
        self.key = key
        self.desks: dict[str, DeskConnection] = {}
        self.lock = threading.Lock()

    def replace(self, desk_id: str, connection: DeskConnection) -> None:
        with self.lock:
            old = self.desks.get(desk_id)
            self.desks[desk_id] = connection
        if old:
            old.close()

    def get(self, desk_id: str) -> DeskConnection | None:
        with self.lock:
            return self.desks.get(desk_id)

    def remove(self, desk_id: str, connection: DeskConnection) -> None:
        with self.lock:
            if self.desks.get(desk_id) is connection:
                del self.desks[desk_id]


class RelayHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PiDeskRelay/1"

    @property
    def state(self) -> RelayState:
        return self.server.relay_state  # type: ignore[attr-defined]

    def log_message(self, fmt, *args):
        print(f"{self.client_address[0]} - {fmt % args}", flush=True)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path.startswith("/connect/") and self._is_websocket():
            self._desktop(path.removeprefix("/connect/"))
            return
        if path.startswith("/d/") and self._is_websocket():
            self._terminal(path)
            return
        self._forward()

    def do_POST(self): self._forward()
    def do_PUT(self): self._forward()
    def do_PATCH(self): self._forward()
    def do_DELETE(self): self._forward()
    def do_HEAD(self): self._forward()

    def _is_websocket(self) -> bool:
        return self.headers.get("Upgrade", "").lower() == "websocket"

    def _upgrade(self) -> WebSocket:
        key = self.headers.get("Sec-WebSocket-Key")
        if not key:
            raise ValueError("missing Sec-WebSocket-Key")
        self.send_response(101, "Switching Protocols")
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", websocket_accept(key))
        self.end_headers()
        return WebSocket(self.connection)

    def _desktop(self, desk_id: str) -> None:
        if not desk_id or not secrets.compare_digest(self._bearer(), self.state.key):
            self.send_error(401, "invalid relay key")
            return
        try:
            ws = self._upgrade()
            connection = DeskConnection(ws)
            self.state.replace(desk_id, connection)
            while True:
                frame = ws.recv()
                if frame is None:
                    break
                opcode, data = frame
                if opcode == 8:
                    break
                if opcode == 9:
                    ws.send(10, data)
                elif opcode in (1, 2):
                    connection.dispatch(json.loads(data))
        except (OSError, ValueError, json.JSONDecodeError) as error:
            print(f"desktop connection ended: {error}", flush=True)
        finally:
            if 'connection' in locals():
                connection.close()
                self.state.remove(desk_id, connection)

    def _bearer(self) -> str:
        value = self.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") else ""

    def _desk_path(self) -> tuple[str, str] | None:
        parts = urlsplit(self.path).path.split("/", 3)
        if len(parts) < 3 or parts[1] != "d" or not parts[2]:
            return None
        return parts[2], "/" + parts[3] if len(parts) == 4 else "/"

    def _forward(self) -> None:
        parsed = self._desk_path()
        if not parsed:
            self.send_error(404, "relay only forwards /d/<desk-id>/...")
            return
        desk_id, _ = parsed
        connection = self.state.get(desk_id)
        if not connection or connection.closed.is_set():
            self.send_error(503, "desktop is offline")
            return
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > MAX_BODY:
            self.send_error(413, "request body too large")
            return
        body = self.rfile.read(length) if length else b""
        rid = secrets.token_urlsafe(12)
        forwarded = clean_headers(self.headers)
        forwarded["x-forwarded-proto"] = self.headers.get("X-Forwarded-Proto", "http")
        message = {"type": "http.request", "rid": rid, "method": self.command,
                   "path": urlsplit(self.path).path + ("?" + urlsplit(self.path).query if urlsplit(self.path).query else ""),
                   "headers": forwarded, "body": base64.b64encode(body).decode()}
        try:
            result = connection.request(message)
            started = False
            while True:
                response = result.get(timeout=60)
                kind = response.get("type")
                if kind == "relay.error":
                    raise ConnectionError(response.get("error", "desktop disconnected"))
                if kind == "http.response.start":
                    headers = clean_headers(response.get("headers", {}))
                    self.send_response(int(response.get("status", 502)))
                    for name, value in headers.items():
                        for item in (value if isinstance(value, list) else [value]):
                            self.send_header(name, item)
                    if "connection" not in headers:
                        self.send_header("Connection", "close")
                    self.end_headers()
                    started = True
                elif kind == "http.response.chunk":
                    if not started:
                        raise ConnectionError("response started without headers")
                    self.wfile.write(base64.b64decode(response.get("data", "")))
                    self.wfile.flush()
                elif kind == "http.response.end":
                    if not started:
                        self.send_error(502, "invalid desktop response")
                    self.close_connection = True
                    break
        except (queue.Empty, OSError, ConnectionError, ValueError) as error:
            with connection.lock:
                connection.pending.pop(rid, None)
            if not self.wfile.closed:
                try:
                    if not self.wfile.closed:
                        self.send_error(502, str(error))
                except OSError:
                    pass
        finally:
            with connection.lock:
                connection.pending.pop(rid, None)

    def _terminal(self, path: str) -> None:
        parts = path.split("/", 3)
        if len(parts) < 3:
            self.send_error(404)
            return
        desk_id = parts[2]
        connection = self.state.get(desk_id)
        if not connection or connection.closed.is_set():
            self.send_error(503, "desktop is offline")
            return
        try:
            browser = self._upgrade()
            cid = secrets.token_urlsafe(12)
            channel = BrowserChannel(browser, connection, cid)
            connection.channels[cid] = channel
            connection.send({"type": "ws.open", "cid": cid, "path": path,
                             "headers": clean_headers(self.headers)})
            while True:
                frame = browser.recv()
                if frame is None:
                    break
                opcode, data = frame
                if opcode == 8:
                    connection.send({"type": "ws.close", "cid": cid, "code": 1000, "reason": ""})
                    break
                if opcode == 9:
                    browser.send(10, data)
                elif opcode in (1, 2):
                    connection.send({"type": "ws.data", "cid": cid,
                                     "binary": opcode == 2,
                                     "data": base64.b64encode(data).decode()})
        except (OSError, ValueError) as error:
            print(f"browser channel ended: {error}", flush=True)
        finally:
            connection.channels.pop(cid, None) if 'connection' in locals() else None
            try:
                browser.close()
            except UnboundLocalError:
                pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Pi Desk plain HTTP/WebSocket relay")
    parser.add_argument("--host", default=os.getenv("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "50000")))
    parser.add_argument("--key", default=os.getenv("PI_RELAY_KEY", ""))
    args = parser.parse_args()
    if not args.key or any(ord(char) < 33 or ord(char) > 126 for char in args.key):
        parser.error("--key or PI_RELAY_KEY must be printable and non-empty")
    server = ThreadingHTTPServer((args.host, args.port), RelayHandler)
    server.relay_state = RelayState(args.key)  # type: ignore[attr-defined]
    print(f"Pi Desk relay listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
