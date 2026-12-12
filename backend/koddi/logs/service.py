from __future__ import annotations

import json
import os
import logging
import re
import sqlite3
from typing import Any

from koddi.storage.db import db, get_setting, is_locked


LOGGER = logging.getLogger("koddi")
SECRET_PATTERN = re.compile(r"(?i)(api[_-]?key|token|password|secret)\s*[:=]\s*([^\s,;]+)")
# остальное скрываем только в журнале: агенту адрес базы или ключ из .env проекта нужен для работы
# строка .env или окружения: SECRET_KEY=..., AWS_SECRET_ACCESS_KEY=..., export DB_PASSWORD=...
ENV_SECRET = re.compile(
    r"(?m)^([ \t]{0,32}(?:export[ \t]{1,8})?[A-Z0-9_]{0,64}?(?:SECRET(?:_KEY)?|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)"
    r"(?:_[A-Z0-9_]{1,32})?)[ \t]*=[ \t]*(?!\d+(?:\s|$))(?:\"[^\"\n]+\"|'[^'\n]+'|[^\s#]+)")
# пароль в адресе: postgres://user:pass@host
URL_PASSWORD = re.compile(r"(?i)(\b[a-z][a-z0-9+.-]{0,31}://[^\s:/@\"']{0,256}:)[^\s/@\"']{1,512}(?=@)")
RAW_SECRETS = (
    # любой приватный ключ, включая PGP; оборванный блок прячется до конца текста
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\Z)"),
    re.compile(r"\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b"),
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9_.~+/-]+=*"),
)
LOG_TOKENS = re.compile(r"\b(?:github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}"
                        r"|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35})\b")


def redact(value: Any, *, log: bool = False) -> Any:
    if isinstance(value, dict):
        return {
            key: "[redacted]"
            if re.search(r"(?i)(token|secret|password|api[_-]?key)", str(key))
            else redact(item, log=log)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact(item, log=log) for item in value]
    if isinstance(value, str):
        if log:
            value = URL_PASSWORD.sub(r"\1[redacted]", ENV_SECRET.sub(r"\1=[redacted]", value))
            value = LOG_TOKENS.sub("[redacted]", value)
        value = SECRET_PATTERN.sub(r"\1=[redacted]", value)
        for pattern in RAW_SECRETS:
            value = pattern.sub('[redacted]', value)
        return value
    return value


def configure_logging() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )


def log_owner() -> str:
    user = get_setting("dokky_user", {})
    user = user if isinstance(user, dict) else {}
    value = user.get("id") or user.get("user_id")
    if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value):
        return str(value)
    return "__test__" if os.getenv("KODDI_INTERNAL_TEST") == "1" else ""


def log_scope() -> tuple[str, str]:
    owner = log_owner()
    return owner, "" if os.getenv("KODDI_INTERNAL_TEST") == "1" else owner


def log_event(level: str, event: str, message: str, data: dict[str, Any] | None = None) -> None:
    data = redact(data or {}, log=True)
    message = str(redact(message, log=True))
    getattr(LOGGER, level.lower(), LOGGER.info)("%s: %s %s", event, message, data)
    try:
        # журнал не ждёт занятую базу и не роняет работу, которую описывает: строка уже есть в файле лога
        with db(timeout=2) as conn:
            conn.execute(
                "INSERT INTO logs(level, event, message, data_json, owner_id) VALUES (?, ?, ?, ?, ?)",
                (level.upper(), event, message, json.dumps(data, ensure_ascii=False, default=str), log_owner()),
            )
    except sqlite3.OperationalError as exc:
        if not is_locked(exc):
            raise
        LOGGER.warning("logs: база занята, запись только в файле")


def list_logs(limit: int = 200) -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM logs WHERE owner_id IN (?,?) ORDER BY id DESC LIMIT ?", (*log_scope(), min(max(limit, 1), 1000))
        ).fetchall()
    items: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item.pop("owner_id", None)
        item["data"] = json.loads(item.pop("data_json") or "{}")
        items.append(item)
    return items


def search_logs(query: str, limit: int = 200) -> list[dict[str, Any]]:
    needle = f"%{query.strip()}%"
    if not query.strip():
        return list_logs(limit)
    with db() as conn:
        rows = conn.execute(
            """SELECT * FROM logs WHERE (event LIKE ? OR message LIKE ? OR data_json LIKE ?) AND owner_id IN (?,?)
               ORDER BY id DESC LIMIT ?""",
            (needle, needle, needle, *log_scope(), min(max(limit, 1), 1000)),
        ).fetchall()
    items: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item.pop("owner_id", None)
        item["data"] = redact(json.loads(item.pop("data_json") or "{}"), log=True)
        items.append(item)
    return items
