"""Одноразовые ссылки на окна и снимки. Координаты в тысячных долях кадра."""

from __future__ import annotations

import re
import secrets
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path

COMMANDS = ("native-open", "native-windows", "native-view", "native-click", "native-fill")
_lock = threading.Lock()
Scope = tuple[str, int, int]
_epoch = object()


@dataclass(frozen=True)
class Window:
    scope: Scope
    app: str
    window: str
    pid: int
    expires: float
    digest: str = ""

    @property
    def key(self) -> tuple[Scope, str, str, int]:
        return self.scope, self.app, self.window, self.pid


_windows: dict[str, Window] = {}
_allowed: set[tuple[Scope, str, str, int]] = set()


def clear() -> None:
    global _epoch
    with _lock:
        _epoch = object()
        _windows.clear()
        _allowed.clear()


def close(scope: Scope) -> None:
    with _lock:
        for ref in [ref for ref, item in _windows.items() if item.scope == scope]:
            del _windows[ref]
        _allowed.difference_update([key for key in _allowed if key[0] == scope])


def _target_locked(scope: Scope, args: dict) -> Window | None:
    if not isinstance(args.get("window_id"), str):
        return None
    item = _windows.get(args["window_id"])
    if (not item or item.scope != scope or item.app != args.get("app") or item.expires <= time.monotonic()
            or (args["command"] != "native-view" and not item.digest)):
        return None
    return item


def permission(scope: Scope, args: dict) -> bool | None:
    """Устаревшая ссылка не даёт повода просить новое разрешение."""
    with _lock:
        item = _target_locked(scope, args)
        return item.key in _allowed if item else None


def _issue_locked(window: Window) -> str:
    while len(_windows) >= 320:
        _windows.pop(next(iter(_windows)))
    key = secrets.token_hex(12)
    _windows[key] = window
    return key


def validate(args: dict) -> None:
    command = args["command"]
    fields = {"command"}
    if command == "native-open":
        from koddi.computer_use import service

        app = args.get("app")
        if (sys.platform != "darwin" or not isinstance(app, str) or len(app) > 160
                or not re.fullmatch(r"[a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)+", app)
                or service.sensitive_app(app) or service.runs_commands(app)
                or service.sensitive_app(app.split(".")[-1]) or service.runs_commands(app.split(".")[-1])):
            raise ValueError("Для фонового открытия на Mac нужен идентификатор разрешённого приложения")
        fields.add("app")
    elif command != "native-windows":
        fields.update({"app", "window_id"})
        if not isinstance(args.get("app"), str) or not re.fullmatch(r"[^\x00-\x1f]{1,160}", args["app"]):
            raise ValueError("Укажите приложение из native-windows")
        if not isinstance(args.get("window_id"), str) or not re.fullmatch("[a-f0-9]{24}", args["window_id"]):
            raise ValueError("Нужен идентификатор окна или кадра")
    if command in {"native-click", "native-fill"}:
        fields.update({"x", "y"})
        if any(type(args.get(k)) is not int or not 0 <= args[k] < 1000 for k in ("x", "y")):
            raise ValueError("Координаты от 0 до 999")
    if command == "native-fill":
        fields.add("text")
        if not isinstance(args.get("text"), str) or not re.fullmatch(r"[^\x00-\x1f]{1,120}", args["text"]):
            raise ValueError("Одна строка до 120 символов")
    if set(args) != fields:
        raise ValueError("Проверьте параметры действия с окном")


def execute(session, chat: int, args: dict, *, approved: bool) -> dict:
    from koddi.computer_use import service

    scope = (session.owner, chat, session.turn_id)
    command = args["command"]
    epoch = _epoch

    def call(argv: list, timeout: int = 12) -> dict:
        session._check()
        result = service.run_process(argv, stdin=args.get("text"), owner=session.owner,
                                     cancel_event=session.cancel_event, native=True, timeout=timeout)
        session._check()
        if not result["ok"]:
            raise ValueError(result.get("error") or "Окно недоступно")
        return result

    if command in {"native-open", "native-windows"}:
        if command == "native-open" and not approved:
            raise ValueError("Нужно разрешение на запуск приложения")
        available: list[Window] = []
        argv = [command, args["app"]] if command == "native-open" else [command]
        items = call(argv)["windows"]
        for item in items[:80]:
            app = item["app"]
            bundle = item.get("bundle")
            if command == "native-open" and bundle != args["app"]:
                continue
            if not app or any(service.sensitive_app(name) or service.runs_commands(name) for name in (app, bundle)):
                continue
            window = Window(scope, app, str(item["window"]), int(item["pid"]), time.monotonic() + 300)
            available.append(window)
        with _lock:
            if epoch is not _epoch:
                raise ValueError("Разрешение отозвано")
            if command == "native-windows":
                present = {item.key for item in available}
                _allowed.difference_update([key for key in _allowed if key[0] == scope and key not in present])
                for ref in [ref for ref, item in _windows.items() if item.scope == scope and item.key not in present]:
                    del _windows[ref]
            elif len(items) == len(available) == 1:
                # запуск относится только к единственному окну запущенного процесса
                _allowed.add(available[0].key)
            listed = [{"app": item.app, "window_id": _issue_locked(item)} for item in available]
        return {"ok": True, "command": command, "windows": listed}
    with _lock:
        target = _target_locked(scope, args)
        if target is None:
            raise ValueError("Окно или кадр устарели. Начните с native-windows")
        if command == "native-view" and approved:
            _allowed.add(target.key)
        if target.key not in _allowed:
            raise ValueError("Нет разрешения на управление этим окном")
        if command != "native-view":
            del _windows[args["window_id"]]
    argv = [command, target.window, str(target.pid), target.app]
    if command == "native-view":
        with tempfile.TemporaryDirectory(prefix="dokky-window-") as directory:
            path = Path(directory) / "window.png"
            # на Mac запрос кадра сразу после клика иногда зависает в ScreenCaptureKit.
            # повторяем только чтение в пределах того же лимита, пока разрешение действительно
            deadline = time.monotonic() + 12
            try:
                result = call([*argv, str(path)], timeout=4 if sys.platform == "darwin" else 12)
            except service.ComputerUseTimeout:
                remaining = min(8, int(deadline - time.monotonic()))
                if sys.platform != "darwin" or remaining < 1 or epoch is not _epoch or not permission(scope, args):
                    raise
                path = Path(directory) / "retry.png"
                result = call([*argv, str(path)], timeout=remaining)
            if not re.fullmatch("[a-f0-9]{64}", result["digest"]):
                raise ValueError("Не удалось проверить снимок")
            frame = Window(scope, target.app, target.window, target.pid, time.monotonic() + 120, result["digest"])
            data = session._attach_screenshot(service.Invocation(command, [], None, 12, path), {}, chat)
            session._check()
            with _lock:
                if epoch is not _epoch or target.key not in _allowed:
                    raise ValueError("Разрешение отозвано")
                # даже при одинаковых пикселях для действия годится только последний кадр окна
                for ref in [ref for ref, item in _windows.items() if item.digest and item.key == target.key]:
                    del _windows[ref]
                data.update(window_id=_issue_locked(frame), app=target.app, vision_transport="requested")
            return {"ok": True, "command": command, "data": data}
    feedback = call([*argv, target.digest, str(args["x"]), str(args["y"])])
    return {"ok": True, "command": command, "cursor": feedback.get("cursor"), "verify": "Get a new native-view to verify the result."}
