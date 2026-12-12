"""Форк чата разработки: новый чат с той же перепиской до выбранного ответа, исходный чат не меняется.

Копируются сообщения, ходы с их журналом, планы, вложения и история модели. Записи изменений файлов остаются
у исходного чата: папка проекта у обоих чатов общая, и откатывать одну правку из двух мест нельзя.
"""

from __future__ import annotations

import json

from fastapi import HTTPException

from koddi.policy.account import local_owner, require_chat
from koddi.storage.db import db

PREFIX = "Форк: "
TITLE_LIMIT = 72


def fork_title(title: str) -> str:
    return (PREFIX + title.removeprefix(PREFIX))[:TITLE_LIMIT].rstrip()


def _turn_of(metadata_json: str | None) -> int | None:
    value = json.loads(metadata_json or "{}").get("turn_id")
    return value if isinstance(value, int) else None


def _history_end(conn, chat_id: int, following) -> int | None:
    """Последняя запись истории модели, которая попадает в форк. None - история нужна вся."""
    if following is None:
        return None
    if following["history_from"] is not None:
        return int(following["history_from"])
    # ходы до 0.2.1 не помнят границу журнала
    first = conn.execute(
        "SELECT MIN(id) FROM agent_history WHERE chat_id=? AND created_at>=?", (chat_id, following["created_at"])
    ).fetchone()[0]
    return int(first) - 1 if first is not None else None


def forked_attachment(chat_id: int, attachment_id: int) -> int:
    """Номер вложения в этом чате: в истории форка модель видит номера исходного чата."""
    with db() as conn:
        for row in conn.execute("SELECT id,metadata_json FROM attachments WHERE chat_id=? AND status<>'deleted'", (chat_id,)):
            if row["id"] == attachment_id:
                return attachment_id
            if attachment_id in ((json.loads(row["metadata_json"] or "{}") or {}).get("forked_ids") or []):
                return int(row["id"])
    return attachment_id


def fork(chat_id: int, message_id: int | None = None) -> dict:
    """Создаёт чат-копию; без message_id копируется вся переписка."""
    require_chat(chat_id)
    from koddi.agents.recovery import running_here

    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        chat = conn.execute("SELECT * FROM chats WHERE id=?", (chat_id,)).fetchone()
        if chat is None or chat["parent_chat_id"]:
            raise HTTPException(404, "Чат не найден")
        rows = conn.execute("SELECT * FROM messages WHERE chat_id=? ORDER BY id", (chat_id,)).fetchall()
        last_turn = None
        if message_id is not None:
            target = next((row for row in rows if row["id"] == message_id), None)
            if target is None:
                raise HTTPException(404, "Сообщение не найдено")
            last_turn = _turn_of(target["metadata_json"])
            # ход копируется целиком: половина действий без ответа модели только запутает
            rows = [
                row for row in rows
                if row["id"] <= message_id or (last_turn is not None and _turn_of(row["metadata_json"]) == last_turn)
            ]
        if not rows:
            raise HTTPException(409, "В чате пока нет сообщений")
        used = {turn for row in rows if (turn := _turn_of(row["metadata_json"])) is not None}
        turns = [row for row in conn.execute("SELECT * FROM turns WHERE chat_id=? ORDER BY id", (chat_id,)) if row["id"] in used]
        if any(row["status"] == "running" for row in turns) and running_here(conn, chat_id):
            raise HTTPException(409, "Дождитесь конца ответа или сделайте форк от прошлого сообщения")
        following = conn.execute(
            "SELECT history_from,created_at FROM turns WHERE chat_id=? AND id>? ORDER BY id LIMIT 1",
            (chat_id, max(used, default=0)),
        ).fetchone() if message_id is not None else None

        fresh = int(conn.execute(
            "INSERT INTO chats(project_id,title,mode,model,owner_id) VALUES (?,?,?,?,?)",
            (chat["project_id"], fork_title(chat["title"]), chat["mode"], chat["model"], local_owner()),
        ).lastrowid)

        history = {0: 0}
        end = _history_end(conn, chat_id, following)
        for row in conn.execute(
            "SELECT id,payload_json,created_at FROM agent_history WHERE chat_id=? AND (? IS NULL OR id<=?) ORDER BY id",
            (chat_id, end, end),
        ).fetchall():
            history[row["id"]] = int(conn.execute(
                "INSERT INTO agent_history(chat_id,payload_json,created_at) VALUES (?,?,?)",
                (fresh, row["payload_json"], row["created_at"]),
            ).lastrowid)

        new_turns: dict[int, int] = {}
        for row in turns:
            boundary = row["history_from"]
            if boundary is not None:
                boundary = history[max(key for key in history if key <= boundary)]
            new_turns[row["id"]] = turn = int(conn.execute(
                "INSERT INTO turns(chat_id,status,summary,created_at,completed_at,history_from,error_json) VALUES (?,?,?,?,?,?,?)",
                (fresh, "cancelled" if row["status"] == "running" else row["status"], row["summary"], row["created_at"],
                 row["completed_at"], boundary, row["error_json"]),
            ).lastrowid)
            conn.execute(
                "INSERT INTO turn_events(turn_id,sequence,kind,payload_json,created_at) "
                "SELECT ?,sequence,kind,payload_json,created_at FROM turn_events WHERE turn_id=? ORDER BY sequence",
                (turn, row["id"]),
            )
            conn.execute(
                "INSERT INTO agent_plans(turn_id,steps_json,document_markdown,execution_started_at) "
                "SELECT ?,steps_json,document_markdown,execution_started_at FROM agent_plans WHERE turn_id=?",
                (turn, row["id"]),
            )

        # файлы вложений хранятся по содержимому, копируются только записи
        files: dict[int, int] = {}
        for row in conn.execute(
            "SELECT * FROM attachments WHERE chat_id=? AND status<>'deleted' ORDER BY id", (chat_id,)
        ).fetchall():
            details = json.loads(row["metadata_json"] or "{}") or {}
            details["forked_ids"] = [*(details.get("forked_ids") or []), row["id"]]
            values = {key: row[key] for key in row.keys() if key not in {"id", "message_id"}}
            values |= {"chat_id": fresh, "metadata_json": json.dumps(details, ensure_ascii=False)}
            files[row["id"]] = int(conn.execute(
                f"INSERT INTO attachments({','.join(values)}) VALUES ({','.join('?' for _ in values)})", tuple(values.values())
            ).lastrowid)

        for row in rows:
            metadata = json.loads(row["metadata_json"] or "{}")
            if (turn := metadata.get("turn_id")) in new_turns:
                metadata["turn_id"] = new_turns[turn]
            if metadata.get("status") == "running":
                metadata["status"] = "cancelled"
            if metadata.get("attachment_ids"):
                metadata["attachment_ids"] = [files[item] for item in metadata["attachment_ids"] if item in files]
            conn.execute(
                "INSERT INTO messages(chat_id,role,content,metadata_json,created_at) VALUES (?,?,?,?,?)",
                (fresh, row["role"], row["content"], json.dumps(metadata, ensure_ascii=False), row["created_at"]),
            )
        return dict(conn.execute("SELECT * FROM chats WHERE id=?", (fresh,)).fetchone())


def discard(chat_id: int) -> None:
    """Убрать форк, для которого не открылась сессия Докки. Файлы вложений остаются у исходного чата."""
    with db() as conn:
        conn.execute("DELETE FROM attachments WHERE chat_id=?", (chat_id,))
        conn.execute("DELETE FROM messages WHERE chat_id=?", (chat_id,))
        conn.execute("DELETE FROM turns WHERE chat_id=?", (chat_id,))
        conn.execute("DELETE FROM chats WHERE id=?", (chat_id,))
