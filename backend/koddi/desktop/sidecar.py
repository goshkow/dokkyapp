"""Локальный API для окна Tauri. Канал управления живёт столько же, сколько родитель."""

from __future__ import annotations

import json
import os
import socket
import sys
import threading
from pathlib import Path
from typing import BinaryIO


def import_preferences(profile: Path) -> None:
    """Seed a new WebView2 store with Chromium's localStorage once.

    Never open Qt's database for writing, merge databases or copy cookies,
    authentication state, service workers, extension data or HTTP caches.
    """
    import re
    import shutil
    import tempfile

    source = profile / "webengine/storage/Local Storage/leveldb"
    target = profile / "WebView2"
    if target.exists() or not (source / "CURRENT").is_file():
        return
    try:
        with tempfile.TemporaryDirectory(dir=profile) as tmp:
            stage = Path(tmp) / "WebView2"
            db = stage / "EBWebView/Default/Local Storage/leveldb"
            db.mkdir(parents=True)
            for entry in source.iterdir():
                if (re.fullmatch(r"CURRENT|MANIFEST-\d+|\d+\.(?:log|ldb|sst)", entry.name)
                        and not entry.is_symlink() and entry.is_file()):
                    shutil.copyfile(entry, db / entry.name)
            if (db / "CURRENT").is_file() and not target.exists():
                stage.rename(target)
    except OSError:
        # A browser cache issue must never block access to the user's database.
        pass


def webkit_store_id(profile: Path) -> list[int]:
    import uuid

    # Same WKWebsiteDataStore as native_web.py. Isolate portable and test profiles.
    store = uuid.UUID("00af8f7c-d34d-5ebd-9f04-abb876686fee")
    if os.getenv("KODDI_DATA_DIR") or os.getenv("KODDI_PORTABLE") == "1":
        store = uuid.uuid5(store, str(profile.resolve()))
    return list(store.bytes)


def listen(profile: Path) -> socket.socket:
    """Сохраняем origin для IndexedDB. Порт резервируем до инициализации базы."""
    path = profile / "ui-port"
    configured = os.environ.get("KODDI_PORT")
    if configured:
        port = int(configured)
    else:
        try:
            port = int(path.read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            port = 0
        if not 1024 <= port <= 65535:
            port = 0

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name == "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            # A recently closed HTTP connection may still be in TIME_WAIT.
            # Reuse the origin on POSIX without sharing a live listener.
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError:
            if configured or not port:
                raise
            listener.bind(("127.0.0.1", 0))
        if os.name != "nt":
            # Reserve the address before handing it to uvicorn. On some POSIX
            # systems two SO_REUSEADDR sockets can bind until one starts listening.
            listener.listen(socket.SOMAXCONN)
        if not configured:
            path.write_text(str(listener.getsockname()[1]), encoding="utf-8")
        return listener
    except BaseException:
        listener.close()
        raise


def serve(control: BinaryIO, events: BinaryIO) -> None:
    from koddi import __version__
    from koddi.config import data_dir, is_packaged_build, launcher_path, migrate_legacy_data
    from koddi.desktop import (
        _launch_mode, clear_render_mark, renderer_failed, saved_render_mode,
    )
    from koddi.desktop.session import claim_profile
    from koddi.desktop.transport import desktop_access

    profile = data_dir()
    if is_packaged_build():
        try:
            seen = (profile / "newest-version").read_text(encoding="ascii").strip()
        except (OSError, UnicodeError):
            seen = ""
        if seen and seen != __version__:
            from koddi.updates.service import newer_version_seen

            if newer_version_seen():
                events.write(b'{"error":"newer"}\n')
                events.flush()
                return
    activated = threading.Event()
    broker = claim_profile(activated.set)
    if broker is None:
        events.write(b'{"action":"activated"}\n')
        events.flush()
        return
    with broker, listen(profile) as listener:
        port = listener.getsockname()[1]
        desktop_access.origin = f"http://127.0.0.1:{port}"
        key = desktop_access.enable()
        write_lock = threading.Lock()

        def send(**message):
            with write_lock:
                events.write(json.dumps(message).encode("ascii") + b"\n")
                events.flush()

        # Окно загружается одновременно с API. Навигация откроется только после startup.
        if os.name == "nt":
            import_preferences(profile)
        mode = _launch_mode(saved_render_mode()) if os.name == "nt" else "gpu"
        if sys.platform == "linux" and "--prefer-software" in sys.argv:
            mode = "software"
        send(port=port, key=key, profile=str(profile.resolve()), renderer=mode,
             store=webkit_store_id(profile))
        import uvicorn

        from koddi.desktop.api_server import DesktopApiServer

        migrate_legacy_data()
        if launcher_path() and not os.getenv("KODDI_INTERNAL_TEST"):
            from koddi.desktop.session import register_protocol
            try:
                register_protocol()
            except OSError:
                pass
        from koddi.desktop import server as desktop
        from koddi.agents.runs import agent_runs
        from koddi.storage.db import get_setting
        from koddi.updates import updater

        desktop.configure_logging()
        # create_app() has already migrated the database on import.
        desktop.app.state.wait_for_window = True
        interactive = threading.Event()

        login = profile / "dokky-login.signal"
        quit_marker = profile / "dokky-quit.signal"
        quit_marker.unlink(missing_ok=True)

        def login_time():
            try:
                return login.stat().st_mtime_ns
            except OSError:
                return 0

        class ChildServer(DesktopApiServer):
            last_login = login_time()

            async def startup(self, sockets=None):
                await super().startup(sockets)
                if self.started:
                    send(action="ready")

            async def on_tick(self, counter):
                if desktop.app.state.wait_for_window and interactive.is_set() and not self.stop_requested.is_set():
                    desktop.app.state.wait_for_window = False
                    await updater.start(check_updates=os.getenv("KODDI_INTERNAL_TEST") != "1")
                if (counter % 10 == 0 or activated.is_set()) and not self.stop_requested.is_set():
                    if quit_marker.exists():
                        quit_marker.unlink(missing_ok=True)
                        send(action="quit")
                    current = login_time()
                    if current != self.last_login or activated.is_set():
                        activated.clear()
                        self.last_login = current
                        send(action="activate")
                return await super().on_tick(counter)

        server = ChildServer(uvicorn.Config(
            desktop.app, host="127.0.0.1", port=port, access_log=False,
            log_level="warning", use_colors=False, lifespan="on", timeout_graceful_shutdown=5,
        ))

        clean_exit = threading.Event()

        def read_commands():
            try:
                while True:
                    line = control.readline(64)
                    if line == b"stop\n":
                        clean_exit.set()
                        return
                    if not line:
                        return
                    if line == b"interactive\n":
                        interactive.set()
                    if line == b"renderer-failed\n":
                        renderer_failed()
                    if line in (b"close\n", b"quit\n"):
                        try:
                            tray = line == b"close\n" and get_setting("close_to_tray", True) is not False
                            send(action="hide" if tray else "confirm" if agent_runs.active_ids() else "quit")
                        except Exception:
                            send(action="confirm")
            finally:
                # В том числе при аварийном завершении окна. lifespan завершает очередь и рабочие задачи.
                server.request_shutdown()

        threading.Thread(target=read_commands, name="dokky-parent", daemon=True).start()
        server.run(sockets=[listener])
        if clean_exit.is_set() or not server.started:
            clear_render_mark()
        if not server.started:
            raise RuntimeError("Не удалось запустить локальный API")


def main():
    if sys.platform == "linux" and getattr(sys, "frozen", False):
        # PyInstaller подменяет поиск библиотек. Для дочерних программ нужен системный путь.
        original = os.environ.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is None:
            os.environ.pop("LD_LIBRARY_PATH", None)
        else:
            os.environ["LD_LIBRARY_PATH"] = original

    import koddi.documents.pdf_entry  # noqa: F401 - worker exits before importing the API

    # Логи библиотек не должны попадать в управляющий протокол. Секрет не пишется
    # в аргументы, профиль или URL и не выводится при ручном запуске из терминала.
    if sys.stdout is None or sys.stdin is None or sys.stdout.isatty() or os.environ.pop("DOKKY_SIDECAR", "") != "1":
        raise SystemExit("Запустите Докки через приложение")
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as channel:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        serve(os.fdopen(os.dup(sys.stdin.fileno()), "rb", buffering=0), channel)


if __name__ == "__main__":
    import multiprocessing

    multiprocessing.freeze_support()
    main()
