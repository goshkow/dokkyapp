"""Доступ к TinyASR и голосовому каналу текущей сессии Докки."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import ssl

import certifi
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from koddi.dokky.ingress import ENTRIES, HOST
from koddi.dokky.client import ORIGIN, DokkyError, account_identity, dokky

router = APIRouter()
# загружать исполняемый WASM можно только проверенной версии
WASM = {
    "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
    "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d",
}


@router.get("/dictation/access")
async def manifest():
    try:
        files = (await dokky.request("GET", "/dictation/access", max_bytes=4096)).json()
    except (DokkyError, ValueError):
        return {}
    if not isinstance(files, dict) or str(files.get("tinyasr.wasm")) not in WASM:
        return {}
    if str(files.get("tinyasr-relaxed.wasm")) not in WASM:
        files.pop("tinyasr-relaxed.wasm", None)
    return files


@router.get("/dictation/assets/{digest}")
async def asset(digest: str):
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise HTTPException(404)
    try:
        result = await dokky.request("GET", "/dictation/assets/" + digest, max_bytes=48 * 1024 * 1024)
    except DokkyError as exc:
        raise HTTPException(exc.status) from exc
    if hashlib.sha256(result.content).hexdigest() != digest:
        raise HTTPException(502, "Не совпала контрольная сумма модели")
    return Response(result.content, media_type="application/octet-stream", headers={
        "Cache-Control": "private, max-age=2592000, immutable", "X-Content-Type-Options": "nosniff",
    })


async def relay(socket: WebSocket, remote, owner) -> None:
    async def upstream():
        while True:
            frame = await socket.receive()
            if frame["type"] == "websocket.disconnect":
                return
            data = frame.get("bytes")
            if data is None:
                data = frame.get("text", "")
                if not data or len(data) > 512:
                    return
            elif len(data) != 1280:
                return
            await remote.send(data)

    async def downstream():
        async for message in remote:
            if not isinstance(message, str):
                return
            if '"code"' in message and account_identity() != owner:
                return
            await socket.send_text(message)

    async def watch():
        while account_identity() == owner:
            await asyncio.sleep(2)

    tasks = [asyncio.create_task(fn()) for fn in (upstream, downstream, watch)]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


@router.websocket("/coding/live")
async def live(socket: WebSocket):
    # дополнительно к сессии окна требуем точный Origin. Фрейм сайта не управляет IDE.
    if socket.headers.get("origin") != "http://" + socket.headers.get("host", ""):
        return await socket.close(code=1008)
    await socket.accept()
    try:
        owner = account_identity()
        if not owner:
            return await socket.close(code=1008)
        response = await dokky.request("POST", "/coding/live", max_bytes=4096)
        ticket = response.json().get("ticket")
        if not isinstance(ticket, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", ticket) or owner != account_identity():
            return await socket.close(code=1008)
        # подключаемся через тот же вход, который принял билет. Host и TLS остаются dokky.dev
        entry = response.extensions.get("dokky_entry")
        route = {"host": entry, "port": 443, "server_hostname": HOST, "proxy": None} if entry in ENTRIES else {}
        tls = ssl.create_default_context(cafile=certifi.where())
        async with connect(ORIGIN.replace("https://", "wss://") + "/api/live", origin=ORIGIN,
                           ssl=tls, open_timeout=10, close_timeout=2, max_size=2**20, max_queue=12, **route) as remote:
            await remote.send(ticket)
            await relay(socket, remote, owner)
    except (OSError, WebSocketException, WebSocketDisconnect, ValueError, DokkyError) as exc:
        message = str(exc) if isinstance(exc, DokkyError) and exc.status < 500 else "Не удалось подключиться к Докки Live"
        if socket.client_state.name == "CONNECTED":
            await socket.send_text(json.dumps({"type": "error", "message": message}, ensure_ascii=False))
    if socket.client_state.name == "CONNECTED":
        await socket.close()
