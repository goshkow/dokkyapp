import os
import re
import subprocess
import sys
from pathlib import Path

from fastapi import HTTPException


# открываются сразу: такой файл показывает программа системы, сам он ничего не запускает
DOCUMENTS = {
    ".txt", ".md", ".csv", ".tsv", ".pdf", ".rtf", ".doc", ".docx", ".odt", ".xls", ".xlsx", ".ods", ".ppt", ".pptx", ".odp",
    ".json", ".log", ".yaml", ".yml", ".toml", ".xml", ".css", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp", ".svg",
    ".mp4", ".mov", ".webm", ".mkv", ".mp3", ".wav", ".m4a", ".ogg", ".zip", ".html", ".htm",
}


def resolve_target(root: Path | None, path: str) -> Path:
    """Путь из ответа агента: относительный - внутри проекта, полный или от «~» - где угодно на этом компьютере."""
    if not isinstance(path, str) or not path or len(path) > 4096 or "\0" in path:
        raise HTTPException(422, "Нужен путь к файлу или папке")
    # сетевой путь отправил бы пароль Windows чужому серверу ещё при проверке, что файл есть
    if path.startswith(("\\\\", "//", "\\/", "/\\")):
        raise HTTPException(422, "Сетевые пути из ответа не открываются")
    drive = sys.platform == "win32" and re.match(r"^[A-Za-z]:[\\/]", path)
    # двоеточие - поток NTFS или схема адреса
    if ":" in (path[2:] if drive else path) and (sys.platform == "win32" or re.match(r"^[A-Za-z][A-Za-z0-9+.-]+:", path)):
        raise HTTPException(422, "Нужен путь к файлу или папке")
    absolute = bool(drive) or path.startswith(("/", "~/", "~\\"))
    if not absolute and root is None:
        raise HTTPException(404, "Откройте проект или укажите полный путь")
    try:
        if absolute:
            target = Path(path).expanduser().resolve(strict=True)
        else:
            base = root.resolve(strict=True)
            target = (base / path).resolve(strict=True)
            if not target.is_relative_to(base):
                raise HTTPException(404, "Объект не найден в проекте")
        if target.is_file() or target.is_dir():
            if str(target).startswith("\\\\"):
                raise HTTPException(422, "Сетевые пути из ответа не открываются")
            return target
    except (OSError, RuntimeError, ValueError):
        pass
    raise HTTPException(404, "Файл или папка не найдены")


def runs_code(target: Path) -> bool:
    """Всё, что не документ и не обычная папка: программы, скрипты, ярлыки и неизвестные типы."""
    if target.is_dir():
        return target.suffix.lower() == ".app"
    if sys.platform == "linux" and os.access(target, os.X_OK):
        return True
    return target.suffix.lower() not in DOCUMENTS


def _short_folder(folder: Path) -> str:
    """Папка для показа человеку: домашняя сокращается до «~»."""
    try:
        return str(Path("~") / folder.relative_to(Path.home())) if folder != Path.home() else "~"
    except (ValueError, RuntimeError):
        return str(folder)


def open_target(root: Path | None, path: str, action: str, confirmed: bool = False) -> dict:
    target = resolve_target(root, path)
    name = str(target)
    if action not in ("open", "choose", "reveal"):
        raise HTTPException(422, "Неизвестное действие")
    program = runs_code(target)
    if action == "open" and program and not confirmed:
        # текст ссылки мог быть любым, поэтому в вопросе настоящий путь
        return {"ok": False, "confirm": f"Будет открыто: {name}", "name": target.name, "folder": _short_folder(target.parent)}
    try:
        if sys.platform == "darwin":
            if action == "choose":
                script = ('on run argv\nset chosen to choose application\n'
                          'tell application "Finder" to open (POSIX file (item 1 of argv) as alias) using chosen\nend run')
                subprocess.Popen(["/usr/bin/osascript", "-e", script, name])
            elif action == "reveal":
                subprocess.Popen(["/usr/bin/open", "-R", name])
            elif target.is_dir() and not program:
                subprocess.Popen(["/usr/bin/open", "-a", "Finder", name])
            else:
                subprocess.Popen(["/usr/bin/open", name])
        elif sys.platform == "win32":
            windows = Path(os.environ["SystemRoot"])
            if action == "choose":
                subprocess.Popen([str(windows / "System32/rundll32.exe"), "shell32.dll,OpenAs_RunDLL", name])
            elif action == "reveal":
                # explorer сам разбирает строку: путь с пробелами нужен в кавычках сразу после запятой
                subprocess.Popen(f'"{windows / "explorer.exe"}" /select,"{name}"')
            else:
                os.startfile(name, cwd=str(target.parent))
        elif sys.platform == "linux":
            from koddi import linux_desktop

            if action == "choose":
                try:
                    linux_desktop.choose_application(target)
                except OSError as exc:
                    raise HTTPException(409, "Не удалось открыть выбор программы. Проверьте xdg-desktop-portal") from exc
            else:
                if action == "reveal":
                    try:
                        linux_desktop.reveal(target)
                        return {"ok": True}
                    except OSError:
                        # Лёгкие файловые менеджеры могут не предоставлять FileManager1.
                        name = str(target.parent)
                subprocess.Popen(["/usr/bin/xdg-open", name], stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            raise HTTPException(409, "Открытие недоступно в этой системе")
    except OSError as exc:
        raise HTTPException(409, "Не удалось открыть объект") from exc
    return {"ok": True}
