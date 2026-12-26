from __future__ import annotations

import json
import asyncio
import sqlite3
import time
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Iterator

from koddi.config import data_dir


DB_PATH = data_dir() / "koddi.sqlite3"
MIGRATIONS_DIR = Path(__file__).with_name("migrations")


# на Windows при тяжёлой работе с диском (антивирус, массовое удаление) запись
# в WAL может ждать дольше стандартных 5 секунд, и задача падала с database is locked
BUSY_TIMEOUT_SECONDS = 30
# столько ждём между повторами записи, если и этого не хватило: работа агента важнее пары минут
LOCKED_PAUSES = (1, 3, 10)


def connect(timeout: float | None = None) -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=BUSY_TIMEOUT_SECONDS if timeout is None else timeout)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def db(timeout: float | None = None) -> Iterator[sqlite3.Connection]:
    conn = connect() if timeout is None else connect(timeout)
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def is_locked(exc: BaseException) -> bool:
    """База занята другим процессом или диском: сбой временный, запись можно повторить целиком."""
    return isinstance(exc, sqlite3.OperationalError) and ("locked" in str(exc) or "busy" in str(exc))


def retry_locked(function, *args, **kwargs):
    """Запись, без которой работа не продолжится. Незакрытая транзакция при ошибке отменена, поэтому повтор безопасен."""
    for pause in LOCKED_PAUSES:
        try:
            return function(*args, **kwargs)
        except sqlite3.OperationalError as exc:
            if not is_locked(exc):
                raise
        time.sleep(pause)
    return function(*args, **kwargs)


def init_db() -> None:
    data_dir().mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
              version TEXT PRIMARY KEY,
              applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        applied = {row["version"] for row in conn.execute("SELECT version FROM schema_migrations")}
        for migration in sorted(MIGRATIONS_DIR.glob("*.sql")):
            if migration.name in applied:
                continue
            try:
                script=migration.read_text(encoding='utf-8')
                if migration.name=='0001_initial.sql':
                    # исторический PRAGMA выполняется выше, до атомарной миграции
                    script=script.removeprefix('PRAGMA journal_mode=WAL;')
                conn.executescript('BEGIN IMMEDIATE;\n'+script)
                conn.execute("INSERT INTO schema_migrations(version) VALUES (?)", (migration.name,))
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
        defaults = {
            "theme": "dark",
            "locale": "ru",
            "permission_profile": "ask",
            "selected_model": "",
            "context_budget": "medium",
            "left_panel_collapsed": False,
            "right_panel_collapsed": False,
        }
        for key, value in defaults.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings(key, value_json) VALUES (?, ?)",
                (key, json.dumps(value, ensure_ascii=False)),
            )
        conn.execute(
            "INSERT OR IGNORE INTO settings(key, value_json) VALUES ('defaults_version', '1')"
        )


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


_settings_reader: ContextVar[sqlite3.Connection | None] = ContextVar("settings_reader", default=None)


@contextmanager
def settings_snapshot() -> Iterator[None]:
    """Keep synchronous preference and grant lookups on one request-local snapshot."""
    with db() as conn:
        conn.execute("BEGIN")
        token = _settings_reader.set(conn)
        try:
            yield
        finally:
            _settings_reader.reset(token)


def settings_reader():
    active = _settings_reader.get()
    return nullcontext(active) if active is not None else db()


def get_setting(key: str, default: Any = None) -> Any:
    with settings_reader() as conn:
        row = conn.execute("SELECT value_json FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(row["value_json"]) if row else default


def set_setting(key: str, value: Any) -> None:
    with db() as conn:
        conn.execute(
            """
            INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=CURRENT_TIMESTAMP
            """,
            (key, json.dumps(value, ensure_ascii=False)),
        )


def runtime_path(*parts: str) -> Path:
    path = data_dir().joinpath(*parts)
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


async def durable_write(function, *args, **kwargs):
    """Короткая запись завершается до отмены, чтобы не оставлять поздних изменений журнала."""
    pending = asyncio.create_task(asyncio.to_thread(retry_locked, function, *args, **kwargs))
    try:
        return await asyncio.shield(pending)
    except asyncio.CancelledError:
        await pending
        raise
