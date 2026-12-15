from __future__ import annotations

import asyncio
import json
import uuid

from fastapi import HTTPException

from koddi.policy.account import local_owner, require_chat
from koddi.storage.db import db


class RequestQueue:
    def __init__(self):
        self.corrections: dict[int, dict[str, int]] = {}
        self.launch = None
        self.active = lambda _chat: False
        self.last_status = lambda _chat: "completed"
        self.workers: dict[int, asyncio.Task] = {}
        # чаты, где пользователь сам прервал задачу ради запроса из очереди: остановка не ставит очередь на паузу
        self.interrupted: set[int] = set()
        # доступ с телефона: запрос с него не должен молча лежать в остановленной очереди
        self.listeners: list = []

    def _changed(self) -> None:
        for listener in self.listeners:
            listener()

    def snapshot(self, chat_id: int) -> dict:
        require_chat(chat_id)
        with db() as conn:
            state = conn.execute("SELECT paused FROM queue_state WHERE chat_id=?", (chat_id,)).fetchone()
            rows = conn.execute(
                "SELECT * FROM queued_requests WHERE chat_id=? AND owner_id=? AND status IN ('queued','running','failed') ORDER BY sequence LIMIT 100",
                (chat_id, local_owner()),
            ).fetchall()
            payloads = [json.loads(row["payload_json"]) for row in rows]
            files = {row["id"]: dict(row) for row in conn.execute(
                "SELECT id,original_name,media_type FROM attachments WHERE chat_id=? AND owner_id=?", (chat_id, local_owner())
            )} if any(payload.get("attachment_ids") for payload in payloads) else {}
        return {"paused": bool(state and state[0]), "items": [
            {"id": row["id"], "version": row["version"], "status": row["status"], "created_at": row["created_at"],
             # окно возвращает запрос из очереди в поле целиком, вместе с вложениями
             "attachments": [files[item] for item in payload.get("attachment_ids") or [] if item in files],
             **{field: payload.get(field) for field in ("content", "attachment_ids", "skill_ids", "mode")}}
            for row, payload in zip(rows, payloads, strict=True)
        ]}

    def add(self, chat_id: int, payload: dict, key: str, *, immediate: bool = False) -> dict:
        chat = require_chat(chat_id)
        try:
            uuid.UUID(key)
        except (ValueError, TypeError, AttributeError) as exc:
            raise HTTPException(422, "Нужен UUID запроса") from exc
        encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            old = conn.execute("SELECT * FROM queued_requests WHERE id=?", (key,)).fetchone()
            if old:
                if old["owner_id"] != local_owner() or old["chat_id"] != chat_id or old["payload_json"] != encoded:
                    raise HTTPException(409, "Ключ уже использован для другого запроса")
            else:
                count = conn.execute("SELECT count(*) FROM queued_requests WHERE chat_id=? AND status='queued'", (chat_id,)).fetchone()[0]
                if count >= 100:
                    raise HTTPException(409, "В очереди уже 100 запросов")
                conn.execute(
                    "INSERT INTO queued_requests(id,owner_id,chat_id,project_id,payload_json) VALUES (?,?,?,?,?)",
                    (key, local_owner(), chat_id, chat["project_id"], encoded),
                )
                conn.execute("INSERT OR IGNORE INTO queue_state(chat_id) VALUES (?)", (chat_id,))
                if immediate:
                    self._move_first(conn, chat_id, key)
                    conn.execute("UPDATE queue_state SET paused=0 WHERE chat_id=?", (chat_id,))
                    version = conn.execute("SELECT version FROM queued_requests WHERE id=?", (key,)).fetchone()[0]
        # повтор после обрыва не должен снова запускать остановленную очередь
        if immediate and not old:
            self._interrupt(chat_id, key, version)
        self.wake(chat_id)
        return self.snapshot(chat_id)

    def edit(self, chat_id: int, key: str, version: int, content: str | None) -> dict:
        require_chat(chat_id)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM queued_requests WHERE id=? AND chat_id=? AND owner_id=?", (key, chat_id, local_owner())).fetchone()
            if not row:
                raise HTTPException(404, "Запрос не найден")
            if row["status"] not in {"queued", "failed"} or row["version"] != version:
                raise HTTPException(409, "Запрос изменился или уже выполняется")
            if content is None:
                conn.execute("UPDATE queued_requests SET status='cancelled',version=version+1 WHERE id=?", (key,))
            else:
                if row["status"] != "queued":
                    raise HTTPException(409, "Неопределённый результат нельзя повторить без новой задачи")
                if not content.strip() or len(content) > 200000:
                    raise HTTPException(422, "Недопустимый текст")
                payload = json.loads(row["payload_json"])
                payload["content"] = content
                conn.execute("UPDATE queued_requests SET payload_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?", (json.dumps(payload, ensure_ascii=False, sort_keys=True), key))
        if content is None:
            self._changed()
        return self.snapshot(chat_id)

    def promote(self, chat_id: int, key: str, version: int) -> dict:
        """Запрос встаёт первым. Идущий ход прочитает его как уточнение, а без хода он запускается следующим."""
        require_chat(chat_id)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM queued_requests WHERE id=? AND chat_id=? AND owner_id=?", (key, chat_id, local_owner())).fetchone()
            if not row:
                raise HTTPException(404, "Запрос не найден")
            if row["status"] != "queued" or row["version"] != version:
                raise HTTPException(409, "Запрос изменился или уже выполняется")
            self._move_first(conn, chat_id, key)
            version_now = conn.execute("SELECT version FROM queued_requests WHERE id=?", (key,)).fetchone()[0]
        self._interrupt(chat_id, key, version_now)
        return self.snapshot(chat_id)

    @staticmethod
    def _move_first(conn, chat_id: int, key: str) -> None:
        first = conn.execute(
            "SELECT MIN(sequence) FROM queued_requests WHERE chat_id=? AND owner_id=? AND status='queued'", (chat_id, local_owner())
        ).fetchone()[0]
        if first is not None:
            conn.execute(
                "UPDATE queued_requests SET sequence=?,version=version+1 WHERE id=? AND sequence<>?",
                (first - 1, key, first),
            )

    def _interrupt(self, chat_id: int, key: str, version_now: int) -> None:
        if self.active(chat_id):
            self.corrections.setdefault(chat_id, {})[key] = version_now
        self.interrupted.add(chat_id)

    def waiting_corrections(self, chat_id: int, mode: str) -> list[dict]:
        """Уточнения, которые агент может прочитать посреди хода. Навыки, «/команды» и другой режим ждут своего хода:
        им нужна полная подготовка запроса."""
        pending = self.corrections.get(chat_id)
        if not pending:
            return []
        chat = require_chat(chat_id)
        result = []
        with db() as conn:
            if conn.execute("SELECT 1 FROM queue_state WHERE chat_id=? AND paused=1", (chat_id,)).fetchone():
                return []
            for key, version in pending.items():
                row = conn.execute(
                    "SELECT * FROM queued_requests WHERE id=? AND chat_id=? AND owner_id=? AND version=? AND status='queued'",
                    (key, chat_id, local_owner(), version),
                ).fetchone()
                if not row or row["project_id"] != chat["project_id"]:
                    continue
                payload = json.loads(row["payload_json"])
                # запрос с телефона телефон ведёт по его собственному ходу
                if (payload.get("skill_ids") or payload.get("remote_command") or payload.get("mode") != mode
                        or payload["content"].lstrip().startswith("/")):
                    continue
                result.append({"key": key, "version": version, "content": payload["content"],
                               "attachment_ids": payload.get("attachment_ids") or []})
        return result

    def take_correction(self, chat_id: int, turn_id: int, item: dict, content: str | list) -> dict | None:
        """Забирает уточнение в идущий ход. None - пока агент готовил вложения, запрос изменили или убрали."""
        message = {"role": "user", "content": content}
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            taken = conn.execute(
                "UPDATE queued_requests SET status='completed',version=version+1,updated_at=CURRENT_TIMESTAMP "
                "WHERE id=? AND chat_id=? AND owner_id=? AND version=? AND status='queued'",
                (item["key"], chat_id, local_owner(), item["version"]),
            ).rowcount
            if taken:
                conn.execute("INSERT INTO messages(chat_id,role,content,metadata_json) VALUES (?,'user',?,?)",
                             (chat_id, item["content"],
                              json.dumps({"turn_id": turn_id, "attachment_ids": item["attachment_ids"]})))
                conn.execute("INSERT INTO agent_history(chat_id,payload_json) VALUES (?,?)",
                             (chat_id, json.dumps(message, ensure_ascii=False)))
        pending = self.corrections.get(chat_id, {})
        pending.pop(item["key"], None)
        if not pending:
            self.corrections.pop(chat_id, None)
            self.interrupted.discard(chat_id)
        if not taken:
            return None
        self._changed()
        return message

    def pause(self, chat_id: int) -> None:
        with db() as conn:
            conn.execute("INSERT INTO queue_state(chat_id,paused) VALUES (?,1) ON CONFLICT(chat_id) DO UPDATE SET paused=1", (chat_id,))
        self._changed()

    def resume(self, chat_id: int) -> dict:
        require_chat(chat_id)
        with db() as conn:
            conn.execute("UPDATE queue_state SET paused=0 WHERE chat_id=?", (chat_id,))
        self.wake(chat_id)
        return self.snapshot(chat_id)

    def recover(self) -> None:
        with db() as conn:
            conn.execute("UPDATE queue_state SET paused=1")
            conn.execute("UPDATE queued_requests SET status='failed',error='Приложение было закрыто; результат нужно проверить' WHERE status='running'")

    def wake(self, chat_id: int) -> None:
        if self.launch is None or (chat_id in self.workers and not self.workers[chat_id].done()):
            return
        task = asyncio.create_task(self.drain(chat_id), name=f"dokky-queue-{chat_id}")
        self.workers[chat_id] = task
        task.add_done_callback(lambda done: self.workers.pop(chat_id, None) if self.workers.get(chat_id) is done else None)

    async def drain(self, chat_id: int) -> None:
        claimed = None
        try:
            owner = local_owner()
            waiting = self.active(chat_id)
            while True:
                if local_owner() != owner or self.snapshot(chat_id)["paused"]:
                    return
                if self.active(chat_id):
                    await asyncio.sleep(0.2)
                    continue
                if waiting and self.last_status(chat_id) != "completed" and chat_id not in self.interrupted:
                    self.pause(chat_id)
                    return
                with db() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    row = conn.execute("SELECT * FROM queued_requests WHERE chat_id=? AND owner_id=? AND status='queued' ORDER BY sequence LIMIT 1", (chat_id, owner)).fetchone()
                    if not row:
                        return
                    chat = require_chat(chat_id)
                    if chat["project_id"] != row["project_id"]:
                        conn.execute("UPDATE queue_state SET paused=1 WHERE chat_id=?", (chat_id,))
                        return
                    conn.execute("UPDATE queued_requests SET status='running',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'", (row["id"],))
                    claimed = row['id']
                self.corrections.pop(chat_id, None)
                self.interrupted.discard(chat_id)
                status = await self.launch(chat_id, json.loads(row["payload_json"]), row["id"])
                # остановленный человеком запрос - не сбой: он уже в чате, в очереди ему делать нечего
                ended = status if status in {"completed", "cancelled"} else "failed"
                with db() as conn:
                    conn.execute("UPDATE queued_requests SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (ended, row["id"]))
                if status != "completed":
                    self.pause(chat_id)
                    return
                waiting = False
                claimed = None
        except asyncio.CancelledError:
            if claimed:
                with db() as conn:
                    conn.execute("UPDATE queued_requests SET status='failed',error='Выполнение прервано; проверьте результат' WHERE id=? AND status='running'",(claimed,))
            raise
        except Exception:
            # ошибка очереди не должна запускать следующий платный запрос
            with db() as conn:
                if claimed:
                    conn.execute("UPDATE queued_requests SET status='failed',error='Не удалось подтвердить результат' WHERE id=? AND status='running'",(claimed,))
                conn.execute('UPDATE queue_state SET paused=1 WHERE chat_id=?',(chat_id,))
            self._changed()

    async def shutdown(self) -> None:
        tasks = list(self.workers.values())
        with db() as conn:
            conn.execute("UPDATE queue_state SET paused=1")
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.workers.clear()


request_queue = RequestQueue()
