"""Микрофон открывает только приложение. Код с сервера не выполняется."""
import asyncio
import hashlib
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from koddi.dokky import voice


@pytest.mark.asyncio
async def test_voice_models(monkeypatch):
    request = AsyncMock(return_value=httpx.Response(200, json={"tinyasr.wasm": "a" * 64}))
    monkeypatch.setattr(voice.dokky, "request", request)
    assert await voice.manifest() == {}
    request.return_value = httpx.Response(200, json={"tinyasr.wasm": next(iter(voice.WASM))})
    assert await voice.manifest()
    request.reset_mock()
    with pytest.raises(HTTPException):
        await voice.asset("../x")
    request.assert_not_called()
    request.return_value = httpx.Response(200, content=b"model")
    with pytest.raises(HTTPException) as bad:
        await voice.asset("a" * 64)
    assert bad.value.status_code == 502
    assert (await voice.asset(hashlib.sha256(b"model").hexdigest())).body == b"model"


def test_reject_foreign_origin(monkeypatch):
    app = FastAPI()
    app.include_router(voice.router)
    request = AsyncMock()
    monkeypatch.setattr(voice.dokky, "request", request)
    with TestClient(app) as client:
        with pytest.raises(voice.WebSocketDisconnect) as error:
            with client.websocket_connect("/coding/live", headers={"Origin": "https://dokky.dev"}):
                pass
        assert error.value.code == 1008
    request.assert_not_called()


@pytest.mark.asyncio
async def test_bad_frame_closes_relay(monkeypatch):
    socket, remote = AsyncMock(), AsyncMock()
    socket.receive.return_value = {"type": "websocket.receive", "bytes": bytes(1281)}
    monkeypatch.setattr(voice, "account_identity", lambda: "a")
    await asyncio.wait_for(voice.relay(socket, remote, "a"), 1)
    remote.send.assert_not_awaited()


@pytest.mark.asyncio
async def test_live_ticket_only_goes_to_server(monkeypatch):
    from unittest.mock import MagicMock

    ticket = "T" * 43
    response = httpx.Response(200, json={"ticket": ticket}, extensions={"dokky_entry": voice.ENTRIES[-1]})
    request = AsyncMock(return_value=response)
    remote = AsyncMock()
    remote.__aiter__.return_value = ['{"type":"ready"}']
    connect = MagicMock()
    connect.return_value.__aenter__.return_value = remote
    monkeypatch.setattr(voice, "connect", connect)
    monkeypatch.setattr(voice.dokky, "request", request)
    monkeypatch.setattr(voice, "account_identity", lambda: 1)
    socket = AsyncMock(headers={"origin": "http://127.0.0.1:7654", "host": "127.0.0.1:7654"})
    socket.receive.side_effect = asyncio.Event().wait
    await asyncio.wait_for(voice.live(socket), 3)
    remote.send.assert_awaited_once_with(ticket)
    socket.send_text.assert_awaited_once_with('{"type":"ready"}')
    assert connect.call_args.args == ("wss://dokky.dev/api/live",)
    assert connect.call_args.kwargs["server_hostname"] == voice.HOST
    assert connect.call_args.kwargs["host"] == voice.ENTRIES[-1]


@pytest.mark.asyncio
async def test_no_delegation_after_account_change(monkeypatch):
    socket, remote = AsyncMock(), AsyncMock()
    socket.receive.side_effect = asyncio.Event().wait
    remote.__aiter__.return_value = ['{"type":"code","action":"task","id":"a","question":"проверь проект"}']
    monkeypatch.setattr(voice, "account_identity", lambda: 2)
    await asyncio.wait_for(voice.relay(socket, remote, 1), 1)
    socket.send_text.assert_not_awaited()
