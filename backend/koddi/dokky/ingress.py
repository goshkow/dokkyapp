"""Доступ к одному HTTPS-сервису через несколько входов Докки."""

from __future__ import annotations

import time
from urllib.request import getproxies

import httpx

HOST = "dokky.dev"
ENTRIES = (HOST, "de.cdn.dokky.dev", "ru2.cdn.dokky.dev")


def ingress_transport(*, limits: httpx.Limits | None = None) -> httpx.AsyncBaseTransport | None:
    # при заданном прокси выбор маршрута и исключений остаётся за HTTPX
    if {"http", "https", "all"}.intersection(getproxies()):
        return None
    return Ingress(httpx.AsyncHTTPTransport(limits=limits or httpx.Limits()))


class Ingress(httpx.AsyncBaseTransport):
    def __init__(self, transport: httpx.AsyncBaseTransport):
        self.transport = transport
        self.preferred = HOST
        self.until = 0.0

    async def aclose(self) -> None:
        await self.transport.aclose()

    def order(self) -> tuple[str, ...]:
        if self.preferred == HOST or time.monotonic() >= self.until:
            return ENTRIES
        return (self.preferred, *(name for name in ENTRIES if name != self.preferred))

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        if url.scheme != "https" or url.host != HOST or url.port not in (443, None):
            return await self.transport.handle_async_request(request)
        fixed = request.extensions.get("dokky_entry")
        if fixed is not None and fixed not in ENTRIES:
            raise ValueError("Неизвестный вход Докки")
        order = (fixed,) if fixed else self.order()
        for index, name in enumerate(order):
            # меняется только адрес соединения. Host, имя TLS и URL ответа остаются исходными
            timeout = dict(request.extensions.get("timeout", {}))
            if timeout.get("connect") is None or timeout["connect"] > 4:
                timeout["connect"] = 4.0
            attempt = httpx.Request(
                request.method,
                url.copy_with(host=name),
                headers=request.headers,
                stream=request.stream,
                extensions=dict(request.extensions, sni_hostname=HOST, timeout=timeout),
            )
            try:
                response = await self.transport.handle_async_request(attempt)
            except (httpx.ConnectError, httpx.ConnectTimeout):
                # соединение не установлено. Ошибки записи и чтения сюда не попадают
                if index + 1 == len(order):
                    raise
                continue
            if fixed is None and (name != self.preferred or time.monotonic() >= self.until):
                self.preferred = name
                self.until = time.monotonic() + 300
            response.extensions["dokky_entry"] = name
            return response
        raise RuntimeError("Нет входов Докки")
