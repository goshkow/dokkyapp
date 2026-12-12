from __future__ import annotations

import secrets
from ipaddress import ip_address
from http.cookies import CookieError, SimpleCookie
from urllib.parse import urlsplit


class DesktopAccess:
    def __init__(self):
        self.key: str | None = None
        self.origin: str | None = None
        # koddi-backend без окна: ключа нет, но запросы принимаются только со своего loopback
        self.loopback_only = False

    def enable(self) -> str:
        if self.key is None:
            self.key = secrets.token_urlsafe(48)
        return self.key


desktop_access = DesktopAccess()
HEADER = b"x-koddi-desktop-session"
COOKIE = "koddi_desktop_session"


def _cookie_value(raw: bytes) -> bytes:
    """Сессия нативного веб-вида macOS приходит HttpOnly-кукой: заголовок туда подставить нельзя."""
    try:
        jar = SimpleCookie(raw.decode("latin-1"))
    except CookieError:
        return b""
    morsel = jar.get(COOKIE)
    return morsel.value.encode("latin-1") if morsel is not None else b""


_LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def _loopback(value: bytes | None, *, origin: bool = False) -> bool:
    if not value:
        return False
    text = value.decode("latin-1")
    try:
        host = urlsplit(text if origin else "//" + text).hostname
    except ValueError:
        return False
    return host in _LOOPBACK


def _local_peer(scope: dict) -> bool:
    client = scope.get("client")
    if not client:
        return False
    try:
        address = ip_address(client[0])
        return address.is_loopback or bool(getattr(address, "ipv4_mapped", None) and address.ipv4_mapped.is_loopback)
    except ValueError:
        return False


def _own_origin(origin: bytes, host: bytes, scheme: str) -> bool:
    try:
        parsed = urlsplit(origin.decode("latin-1"))
        return (parsed.scheme == scheme and parsed.netloc == host.decode("latin-1")
                and not parsed.username and not parsed.password and not parsed.path and not parsed.query and not parsed.fragment)
    except ValueError:
        return False


class DesktopTransportGuard:
    def __init__(self, app, access=None):
        self.app = app
        self.access = access or desktop_access

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        if self.access.key is None:
            sender = headers.get(b"origin")
            host = headers.get(b"host", b"")
            scheme = "https" if scope.get("scheme") in {"https", "wss"} else "http"
            local = (_local_peer(scope) and _loopback(host)
                     and (sender is None or _own_origin(sender, host, scheme))
                     and headers.get(b"sec-fetch-site", b"same-origin") in {b"same-origin", b"none"})
            if not self.access.loopback_only or local:
                await self.app(scope, receive, send)
                return
            await self._deny(scope, send)
            return
        value = headers.get(HEADER, b"") or _cookie_value(headers.get(b"cookie", b""))
        expected = self.access.key.encode("ascii")
        callback = (
            scope["type"] == "http"
            and scope.get("method") == "GET"
            and scope.get("path") == "/api/dokky/auth/callback"
        )
        # Origin шлют POST, WebSocket и запросы из чужих страниц: интерфейс приложения - только со своего адреса,
        # даже если ключ к запросу как-то приложился (iframe сайта внутри окна, у WebSocket нет CORS)
        sender = headers.get(b"origin")
        foreign = sender is not None and self.access.origin is not None and sender != self.access.origin.encode("ascii")
        # GET картинкой или скриптом с другой страницы идёт без Origin, но с кукой окна macOS: такие запросы выдаёт
        # Sec-Fetch-Site (другой порт того же 127.0.0.1 - same-site, тоже чужой)
        foreign = foreign or headers.get(b"sec-fetch-site", b"same-origin") not in {b"same-origin", b"none"}
        if callback or (not foreign and secrets.compare_digest(value, expected)):
            await self.app(scope, receive, send)
            return
        await self._deny(scope, send)

    @staticmethod
    async def _deny(scope, send):
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await send(
            {
                "type": "http.response.start",
                "status": 404,
                "headers": [
                    (b"content-type", b"text/plain; charset=utf-8"),
                    (b"cache-control", b"no-store"),
                    (b"x-content-type-options", b"nosniff"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": "Недоступно".encode()})
