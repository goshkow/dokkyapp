"""Локальная копия сайта и тестовый аккаунт для smoke_macos.py --site PATH/mini_app."""

import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from starlette.responses import HTMLResponse, JSONResponse


def fixture(backend, root, web_host):
    if os.environ.get("KODDI_INTERNAL_TEST") != "1":
        raise RuntimeError("Нужен изолированный тестовый профиль")
    root = Path(root).resolve(strict=True)
    if not (root / "assets/app-surface.js").is_file():
        raise ValueError("Укажите папку mini_app")

    class Page(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(root))

        def log_message(self, *args):
            pass

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/app-surface":
                self.path = "/index.html"
            if path.startswith("/api/"):
                value = {"items": []}
                if path == "/api/bootstrap":
                    value = {"user": {"id": 1}, "mode": "auto", "multi_chat_enabled": True,
                             "subscription": {"plan": "plus", "paid_active": True},
                             "chats": [{"id": 7, "title": "Проверка", "empty": False}]}
                if path == "/api/chats/7/messages":
                    value = {"messages": [] if "after_id" in self.path else [
                        {"id": n, "role": "assistant", "content": "Проверка **стекла** " * 20,
                         "metadata": {}} for n in range(1, 31)], "has_more": False}
                body = json.dumps(value).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            else:
                super().do_GET()

        def end_headers(self):
            self.send_header("Content-Security-Policy", "default-src 'self' 'unsafe-inline' blob: data:; connect-src 'self'")
            super().end_headers()

        do_POST = do_GET

    site = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{site.server_port}"
    web_host.site_origin = lambda: web_host.QUrl(origin)
    original = backend.server.config.app
    ui = Path(web_host.__file__).parent / "web-next" / "index.html"
    html = ui.read_text().replace("frame-src https://dokky.dev", "frame-src " + origin)
    replies = {
        "/api/dokky/session": {"authenticated": True, "user": {"id": 1}, "bootstrap": {"ok": True}},
        "/api/dokky/surface": {"available": True, "url": origin + "/app-surface", "origin": origin},
        "/api/dokky/surface/session": {"token": "dks1.test", "expires_in": 900},
    }

    async def local(scope, receive, send):
        path = scope.get("path", "")
        if path == "/ui/":
            return await HTMLResponse(html)(scope, receive, send)
        if path.startswith("/api/dokky/"):
            return await JSONResponse(replies.get(path, {"items": []}))(scope, receive, send)
        return await original(scope, receive, send)

    backend.server.config.app = local
    return site
