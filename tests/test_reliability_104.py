"""Занятая база и отказ токена не обрывают работу агента."""

import sqlite3
import threading

import httpx
import pytest

from koddi.agents import orchestrator
from koddi.dokky.client import DokkyError
from koddi.logs import log_event
from koddi.storage import db as storage

from test_remote_auth_rotation import Store, chat, collect, error, make_client, success  # noqa: F401


@pytest.fixture
def base(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "koddi.db")
    monkeypatch.setenv("KODDI_INTERNAL_TEST", "1")
    storage.init_db()
    return tmp_path


def lock(path):
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.execute("BEGIN IMMEDIATE")
    return conn


def test_locked_write_is_repeated(base, monkeypatch):
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(storage, "LOCKED_PAUSES", (0.05, 0.3))
    holder = lock(storage.DB_PATH)
    threading.Timer(0.2, holder.rollback).start()

    def write():
        with storage.db() as conn:
            conn.execute("INSERT INTO chats(title) VALUES ('ok')")

    storage.retry_locked(write)
    with storage.db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chats WHERE title='ok'").fetchone()[0] == 1


def test_other_database_errors_are_not_repeated(monkeypatch):
    monkeypatch.setattr(storage, "LOCKED_PAUSES", (0, 0))
    calls = []

    def broken():
        calls.append(1)
        raise sqlite3.OperationalError("no such table: x")

    with pytest.raises(sqlite3.OperationalError):
        storage.retry_locked(broken)
    assert len(calls) == 1


def test_log_event_survives_locked_database(base, monkeypatch):
    original = storage.connect
    monkeypatch.setattr(storage, "connect", lambda timeout=None: original(0.05))
    holder = lock(storage.DB_PATH)
    try:
        log_event("WARNING", "x", "y", {})
    finally:
        holder.rollback()


def test_user_never_sees_database_error():
    assert "locked" not in orchestrator.failure_text(sqlite3.OperationalError("database is locked"))
    assert orchestrator.failure_text(ValueError("Файл не найден")) == "Файл не найден"


@pytest.mark.asyncio
async def test_rejected_token_waits_like_any_outage(chat, monkeypatch):  # noqa: F811
    from koddi.remote import client as remote

    monkeypatch.setattr(remote, "_backoff", lambda *_args: 0)
    store, requests, refreshes = Store(), [], []

    def handler(request):
        if request.url.path == "/oauth/token":
            refreshes.append(1)
            if len(refreshes) == 2:
                return httpx.Response(502, text="<html>")
            return httpx.Response(200, json={"access_token": f"t{len(refreshes)}", "refresh_token": "r", "expires_in": 900, "token_type": "Bearer"})
        requests.append(request.headers["Idempotency-Key"])
        return error("invalid_token") if len(requests) < 4 else success()

    client, _ = make_client(handler, store, monkeypatch)
    events = await collect(client, chat)
    assert any(event.get("content") == "Done" for event in events)
    assert sum("retrying" in event for event in events) == 2
    assert len(set(requests)) == 1


@pytest.mark.asyncio
async def test_finished_session_still_asks_to_sign_in(chat, monkeypatch):  # noqa: F811
    store = Store()

    def handler(request):
        if request.url.path == "/oauth/token":
            return httpx.Response(400, json={"error": "invalid_grant"})
        return error("invalid_token")

    client, _ = make_client(handler, store, monkeypatch)
    with pytest.raises(DokkyError) as result:
        await collect(client, chat)
    assert result.value.code == "invalid_grant"


def new_chat(title="Новый чат"):
    with storage.db() as conn:
        return int(conn.execute("INSERT INTO chats(title,owner_id) VALUES (?,'')", (title,)).lastrowid)


def stored_title(chat_id):
    with storage.db() as conn:
        return conn.execute("SELECT title FROM chats WHERE id=?", (chat_id,)).fetchone()[0]


class TitleClient:
    reply = "«Налоговый вычет за лечение».\n"

    def __init__(self, _config):
        pass

    async def stream(self, **_kwargs):
        if self.reply is None:
            raise RuntimeError("сеть")
        yield {"content": self.reply}


@pytest.mark.asyncio
@pytest.mark.parametrize("reply,expected", [(TitleClient.reply, "Налоговый вычет за лечение"), (None, "посчитай вычет")])
async def test_background_title_always_names_the_chat(base, monkeypatch, reply, expected):
    monkeypatch.setattr(orchestrator, "RemoteAIClient", TitleClient)
    monkeypatch.setattr(orchestrator, "_owner_or_empty", lambda: "owner")
    monkeypatch.setattr(TitleClient, "reply", reply)
    chat_id = new_chat()
    assert await orchestrator.background_title({}, "m", "посчитай вычет\nза зубы", chat_id, "Новый чат") == expected
    assert stored_title(chat_id) == expected


def test_title_request_takes_only_the_beginning():
    from koddi.agents.progress import TITLE_CHARS, title_source

    assert title_source("посчитай вычет\nза зубы") == "посчитай вычет за зубы"
    long = "Почини сборку на Windows. Она падает после обновления зависимостей, лог ниже. " + "ошибка компиляции модуля " * 400
    assert title_source(long) == "Почини сборку на Windows. Она падает после обновления зависимостей, лог ниже."
    words = title_source("слово " * 400)
    assert len(words) <= TITLE_CHARS and words.endswith("слово")


def test_manual_title_is_kept(base):
    chat_id = new_chat("Моё название")
    assert orchestrator.rename_fresh(chat_id, "Другое", "Новый чат") == ""
    assert stored_title(chat_id) == "Моё название"
