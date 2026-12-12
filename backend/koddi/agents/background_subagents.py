"""Фоновые исследователи одного чата: состояние хранится в задачах, процессы - в памяти."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Awaitable, Callable

from koddi.storage.db import db

_active: dict[int, tuple[asyncio.Task, threading.Event]] = {}
_pending: dict[int, list[str]] = {}
_limit = 3


def _record(owner: str, parent: int, agent_id: int) -> dict | None:
    with db() as conn:
        row = conn.execute(
            "SELECT t.id,t.chat_id,t.title,t.status,t.progress_json,t.result_json,c.project_id "
            "FROM tasks t JOIN chats c ON c.id=t.chat_id JOIN chats p ON p.id=c.parent_chat_id "
            "WHERE t.id=? AND c.parent_chat_id=? AND c.owner_id=? AND p.owner_id=?",
            (agent_id, parent, owner, owner),
        ).fetchone()
    if not row:
        return None
    return _decode(row)


def _decode(row) -> dict | None:
    result = dict(row)
    agent_id = result["id"]
    try:
        meta = json.loads(result.pop("result_json") or "{}")
        progress = json.loads(result.pop("progress_json") or "{}")
    except (TypeError, ValueError):
        return None
    if not isinstance(meta, dict) or meta.get("kind") != "background_subagent":
        return None
    result.update(agent=meta.get("agent", "explore"), result=progress)
    result["pending_messages"] = len(_pending.get(agent_id, []))
    running = _active.get(agent_id)
    if running is not None and not running[0].done():
        result["status"] = "running"
    elif result["status"] in {"running", "queued"}:
        result["status"] = "interrupted"
    return result


def list_agents(owner: str, parent: int) -> list[dict]:
    with db() as conn:
        rows = conn.execute(
            "SELECT t.id,t.chat_id,t.title,t.status,t.progress_json,t.result_json,c.project_id "
            "FROM tasks t JOIN chats c ON c.id=t.chat_id "
            "JOIN chats p ON p.id=c.parent_chat_id WHERE c.parent_chat_id=? AND c.owner_id=? AND p.owner_id=? "
            "AND CASE WHEN json_valid(t.result_json) THEN json_extract(t.result_json,'$.kind') END='background_subagent' "
            "ORDER BY t.status IN ('running','queued') DESC, t.id DESC LIMIT 100", (parent, owner, owner),
        ).fetchall()
    return [record for row in rows if (record := _decode(row))]


def get(owner: str, parent: int, agent_id: int) -> dict | None:
    return _record(owner, parent, agent_id)


def create(owner: str, parent: int, project_id: int | None, title: str, agent: str, mode: str, model: str) -> dict:
    if not owner:
        raise ValueError("Войдите в аккаунт, чтобы запустить агента")
    if sum(1 for item in list_agents(owner, parent) if item["status"] == "running") >= _limit:
        raise ValueError("Одновременно могут работать не больше трёх фоновых агентов")
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT project_id FROM chats WHERE id=? AND owner_id=?", (parent, owner)).fetchone()
        if row is None or row[0] != project_id:
            raise ValueError("Чат или проект недоступен")
        child = int(conn.execute(
            "INSERT INTO chats(project_id,title,mode,model,owner_id,parent_chat_id) VALUES (?,?,?,?,?,?)",
            (project_id, title, mode, model, owner, parent),
        ).lastrowid)
        metadata = json.dumps({"kind": "background_subagent", "agent": agent}, ensure_ascii=False)
        task = int(conn.execute(
            "INSERT INTO tasks(project_id,chat_id,title,mode,role,status,result_json) VALUES (?,?,?,?,?,'queued',?)",
            (project_id, child, title, mode, "researcher", metadata),
        ).lastrowid)
    return {"id": task, "chat_id": child, "title": title, "agent": agent, "status": "queued"}


def launch(owner: str, parent: int, agent_id: int,
           run: Callable[[dict, threading.Event, str | None], Awaitable[dict]], message: str | None = None) -> dict:
    record = get(owner, parent, agent_id)
    if record is None:
        raise ValueError("Агент не найден")
    if agent_id in _active and not _active[agent_id][0].done():
        raise ValueError("Агент ещё работает")
    if sum(1 for item in list_agents(owner, parent) if item["status"] == "running") >= _limit:
        raise ValueError("Одновременно могут работать не больше трёх фоновых агентов")
    cancel = threading.Event()

    async def work():
        try:
            from koddi.events import event_bus

            await event_bus.publish("subagent.started", {"chat_id": parent, "agent_id": agent_id})
            next_message = message
            while True:
                result = await run(record, cancel, next_message)
                status = result.get("status", "failed")
                if cancel.is_set() or status != "completed" or not _pending.get(agent_id):
                    break
                next_message = _pending[agent_id].pop(0)
        except asyncio.CancelledError:
            cancel.set()
            result, status = {"ok": False, "error": "Выполнение прервано"}, "cancelled"
            raise
        except Exception as exc:
            result, status = {"ok": False, "error": f"Агент завершился с ошибкой: {type(exc).__name__}"}, "failed"
        finally:
            undelivered = len(_pending.pop(agent_id, []))
            if undelivered:
                result["undelivered_messages"] = undelivered
            with db() as conn:
                conn.execute("UPDATE tasks SET status=?,progress_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                             (status, json.dumps(result, ensure_ascii=False), agent_id))
            await event_bus.publish("subagent.finished", {"chat_id": parent, "agent_id": agent_id, "status": status})

    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT c.id FROM chats c JOIN chats p ON p.id=c.parent_chat_id "
            "WHERE c.id=? AND p.id=? AND p.owner_id=? AND c.owner_id=? "
            "AND c.project_id IS p.project_id AND p.project_id IS ?",
            (record["chat_id"], parent, owner, owner, record["project_id"]),
        ).fetchone()
        if not row:
            raise ValueError("Чат или проект изменился")
        conn.execute("UPDATE tasks SET status='running',updated_at=CURRENT_TIMESTAMP WHERE id=?", (agent_id,))
        task = asyncio.create_task(work(), name=f"dokky-subagent-{agent_id}")
        _active[agent_id] = (task, cancel)
    task.add_done_callback(lambda done: _active.pop(agent_id, None) if _active.get(agent_id, (None,))[0] is done else None)
    return {"ok": True, "agent_id": agent_id, "status": "running"}


def send(owner: str, parent: int, agent_id: int, message: str,
         run: Callable[[dict, threading.Event, str | None], Awaitable[dict]]) -> dict:
    record = get(owner, parent, agent_id)
    if record is None:
        raise ValueError("Агент не найден")
    message = message.strip()
    if not message or len(message) > 20000:
        raise ValueError("Сообщение должно содержать от 1 до 20000 знаков")
    active = _active.get(agent_id)
    if active and not active[0].done():
        if record["status"] != "running":
            raise ValueError("Агент завершает работу; повторите отправку через момент")
        pending = _pending.setdefault(agent_id, [])
        if len(pending) >= 5:
            raise ValueError("Агенту уже ожидают доставки пять сообщений")
        pending.append(message)
        return {"ok": True, "status": "queued", "note": "Сообщение будет передано после текущего хода; при перезапуске оно не сохраняется."}
    if record["status"] == "interrupted":
        raise ValueError("Результат прерванного запуска неизвестен; проверьте его перед новым поручением")
    return launch(owner, parent, agent_id, run, message)


def cancel(owner: str, parent: int, agent_id: int) -> dict:
    record = get(owner, parent, agent_id)
    if record is None:
        raise ValueError("Агент не найден")
    active = _active.get(agent_id)
    if active and not active[0].done():
        active[1].set()
        return {"ok": True, "status": "stopping"}
    return {"ok": True, "status": record["status"]}


async def wait(owner: str, parent: int, agent_id: int, timeout: int) -> dict:
    record = get(owner, parent, agent_id)
    if record is None:
        raise ValueError("Агент не найден")
    active = _active.get(agent_id)
    if active and not active[0].done():
        await asyncio.wait({active[0]}, timeout=timeout)
    return get(owner, parent, agent_id) or {"error": "Агент больше недоступен"}


def cancel_parent(owner: str, parent: int) -> None:
    for record in list_agents(owner, parent):
        if record["status"] == "running":
            cancel(owner, parent, record["id"])


def is_active(owner: str, parent: int) -> bool:
    return any(record["status"] == "running" for record in list_agents(owner, parent))


async def shutdown() -> None:
    active = list(_active.values())
    for _, cancel_event in active:
        cancel_event.set()
    tasks = {task for task, _ in active if not task.done()}
    if not tasks:
        return
    _, pending = await asyncio.wait(tasks, timeout=5)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)

def guard_chat_change(conn, chat_id: int) -> None:
    from fastapi import HTTPException

    if not _active:
        return
    rows = conn.execute(
        "SELECT t.id FROM tasks t JOIN chats c ON c.id=t.chat_id WHERE c.id=? OR c.parent_chat_id=?",
        (chat_id, chat_id),
    )
    if any((entry := _active.get(row[0])) and not entry[0].done() for row in rows):
        raise HTTPException(409, "Сначала остановите фоновых агентов")
