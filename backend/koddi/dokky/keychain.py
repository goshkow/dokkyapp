"""AES-GCM для сессии. Ключ в Secret Service на Linux или в файле 0600 на macOS."""

from __future__ import annotations

import hashlib
import os
import secrets
import threading
from contextlib import closing
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEY_FILE = "dokky-session.key"
MAGIC = b"DKY1"
_AAD = b"dokky-session"
_lock = threading.Lock()
_cached: bytes | None = None
_linux_cached: tuple[Path, bytes] | None = None


class KeychainError(RuntimeError):
    pass


class KeychainUnavailable(KeychainError):
    pass


def _key_path() -> Path:
    from koddi.config import data_dir

    return data_dir() / KEY_FILE


def _read_key(path: Path) -> bytes | None:
    try:
        key = path.read_bytes()
    except FileNotFoundError:
        return None
    return key if len(key) == 32 else None


def _key(create: bool) -> bytes:
    # без Связки ключей: у неподписанной сборки macOS спрашивает пароль при каждом запуске
    global _cached
    with _lock:
        if _cached is not None:
            return _cached
        try:
            path = _key_path()
            key = _read_key(path)
            if key is None:
                if not create:
                    raise KeychainError("Ключ сессии не найден")
                path.parent.mkdir(parents=True, exist_ok=True)
                os.chmod(path.parent, 0o700)
                key = secrets.token_bytes(32)
                # запись через временный файл: оборванный запуск не оставит битый ключ
                tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "wb") as handle:
                    handle.write(key)
                os.replace(tmp, path)
        except KeychainError:
            raise
        except OSError as exc:
            raise KeychainUnavailable("Не удалось открыть ключ сессии") from exc
        _cached = key
        return key


def linux_key(profile: Path, *, create: bool) -> bytes:
    """Обращаемся к хранилищу один раз на профиль, без диалогов при фоновом чтении."""
    global _linux_cached
    profile = profile.resolve()
    with _lock:
        if _linux_cached is not None and _linux_cached[0] == profile:
            return _linux_cached[1]
        attributes = {
            "application": "com.goshkow.dokky",
            "profile": hashlib.sha256(os.fsencode(profile)).hexdigest(),
        }
        try:
            import secretstorage

            with closing(secretstorage.dbus_init()) as connection:
                collection = (
                    secretstorage.get_default_collection(connection)
                    if create else secretstorage.get_collection_by_alias(connection, "default")
                )
                collection.ensure_not_locked()
                item = next(collection.search_items(attributes), None)
                if item is None:
                    if not create:
                        raise KeychainUnavailable("Ключ сессии недоступен")
                    item = collection.create_item(
                        "Dokky", attributes, secrets.token_bytes(32), content_type="application/octet-stream"
                    )
                key = item.get_secret()
                if len(key) != 32:
                    raise KeychainUnavailable("Некорректный ключ сессии")
        except KeychainError:
            raise
        except Exception as exc:
            # Временно закрытое хранилище или недоступный D-Bus не должны стереть сессию.
            raise KeychainUnavailable("Secret Service недоступен") from exc
        _linux_cached = (profile, key)
        return key


def seal(value: bytes, *, key: bytes | None = None) -> bytes:
    nonce = os.urandom(12)
    return MAGIC + nonce + AESGCM(key if key is not None else _key(True)).encrypt(nonce, value, _AAD)


def unseal(blob: bytes, *, key: bytes | None = None) -> bytes:
    if not blob.startswith(MAGIC) or len(blob) < len(MAGIC) + 12 + 16:
        raise KeychainError("Неизвестный формат сессии")
    nonce = blob[len(MAGIC):len(MAGIC) + 12]
    try:
        return AESGCM(key if key is not None else _key(False)).decrypt(nonce, blob[len(MAGIC) + 12:], _AAD)
    except InvalidTag as exc:
        raise KeychainError("Сессия повреждена") from exc


def forget_cached_key() -> None:
    """Для тестов: следующий вызов снова прочитает ключ из хранилища."""
    global _cached, _linux_cached
    with _lock:
        _cached = None
        _linux_cached = None
