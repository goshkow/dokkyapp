import asyncio
from unittest.mock import Mock

import httpx
import pytest

from koddi.dokky import ingress
from koddi.dokky.ingress import ENTRIES, HOST, Ingress
from koddi.updates import mirrors

BASE = f"https://{HOST}"


@pytest.mark.asyncio
async def test_connect_only_failover_keeps_host_and_rechecks_after_ttl(monkeypatch):
    visits = []

    async def server(req):
        visits.append(req.url.host)
        assert req.extensions["sni_hostname"] == HOST
        assert req.headers["Host"] == HOST
        assert req.extensions["timeout"]["connect"] == 4
        if len(visits) < 3:
            raise httpx.ConnectTimeout("нет соединения")
        return httpx.Response(200, content=b"ok")

    transport = Ingress(httpx.MockTransport(server))
    async with httpx.AsyncClient(base_url=BASE, transport=transport) as client:
        for _ in range(2):
            r = await client.get("/api/frontend-release")
            assert r.url.host == HOST
        assert visits == [*ENTRIES, ENTRIES[-1]]
        transport.until = 0
        await client.get("/chat")
        assert visits[-1] == HOST


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [httpx.ReadTimeout, httpx.WriteError, httpx.RemoteProtocolError])
async def test_no_retry_after_send(error):
    server = Mock(side_effect=error("обрыв"))
    async with httpx.AsyncClient(base_url=BASE, transport=Ingress(httpx.MockTransport(server))) as client:
        with pytest.raises(error):
            await client.post("/operation", json={"test": True})
    assert server.call_count == 1


@pytest.mark.asyncio
async def test_no_retry_http_error_and_no_routing_foreign_hosts():
    seen = []

    async def server(req):
        seen.append((req.url.host, req.extensions.get("sni_hostname")))
        return httpx.Response(503)

    async with httpx.AsyncClient(base_url=BASE, transport=Ingress(httpx.MockTransport(server))) as client:
        assert (await client.get("/")).status_code == 503
        await client.get("https://example.org/")
        with pytest.raises(ValueError):
            await client.get("/", extensions={"dokky_entry": "example.org"})
    assert seen == [(HOST, HOST), ("example.org", None)]


def test_system_proxy_kept(monkeypatch):
    monkeypatch.setattr(ingress, "getproxies", lambda: {"https": "http://localhost:3128"})
    assert ingress.ingress_transport() is None


@pytest.mark.asyncio
async def test_race_requires_range_and_cancels_loser(monkeypatch):
    stopped = asyncio.Event()
    monkeypatch.setattr(mirrors, "SAMPLE", 4)

    async def server(req):
        assert req.headers["Range"] == "bytes=7-10"
        if req.url.host == HOST:
            return httpx.Response(200, content=b"not a range")
        if req.url.host == ENTRIES[1]:
            try:
                await asyncio.sleep(10)
            finally:
                stopped.set()
        return httpx.Response(206, headers={"content-range": "bytes 7-10/20000000"}, content=b"next")

    async with httpx.AsyncClient(base_url=BASE, transport=Ingress(httpx.MockTransport(server))) as client:
        result = await mirrors.fastest(client, "/file", list(ENTRIES), 7, 20000000)
        assert result == (ENTRIES[-1], b"next")
    assert stopped.is_set()
