"""Настольная оболочка Докки на Python."""

from __future__ import annotations

import os
import sys
from pathlib import Path

_SOFTWARE = {"0", "false", "no", "off", "software"}
RENDER_MODES = frozenset({"gpu", "software", "safe"})


def webengine_cache_path(storage: Path, version: str) -> Path:
    """У каждой версии свой HTTP-кэш; хранилище пользователя остаётся общим."""
    if not version or any(char not in "0123456789.-abcdefghijklmnopqrstuvwxyz" for char in version):
        raise ValueError("Некорректная версия приложения")
    return storage / "cache-versions" / version


def prune_webengine_caches(storage: Path, keep: Path) -> None:
    """Кэши прежних версий только занимают место: после обновления их уже никто не читает."""
    import shutil

    targets = [storage / "cache"]
    versions = storage / "cache-versions"
    if versions.is_dir():
        targets += [item for item in versions.iterdir() if item != keep]
    for item in targets:
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item, ignore_errors=True)


def render_mode_file() -> Path:
    from koddi.config import data_dir

    return data_dir() / "render-mode"


def saved_render_mode() -> str:
    """Выбор пользователя из настроек. У отдельного ярлыка может быть свой начальный режим.

    Хранится в отдельном файле: окно читает его до запуска WebEngine, когда база настроек ещё не открыта.
    """
    try:
        value = render_mode_file().read_text(encoding="utf-8").strip().lower()
    except (OSError, UnicodeError):
        value = ""
    if value in RENDER_MODES:
        return value
    return "software" if os.name == "nt" and "--prefer-software" in sys.argv else "gpu"


def save_render_mode(mode: str) -> None:
    if mode not in RENDER_MODES:
        raise ValueError("Недопустимый режим отрисовки")
    render_mode_file().write_text(mode, encoding="utf-8")
    # явный выбор пользователя сильнее автоматического отката после падения
    _forget(auto_mode_file())


# порядок отката: видеокарта, программный Direct3D (WARP), всё на процессоре без Direct3D
_FALLBACK = {"gpu": "software", "software": "safe"}


def auto_mode_file() -> Path:
    from koddi.config import data_dir

    return data_dir() / "render-auto"


def startup_mark_file() -> Path:
    from koddi.config import data_dir

    return data_dir() / "render-starting"


def _forget(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


def auto_render_mode() -> str:
    """Режим, на который Докки откатилась сама: ``software`` или ``safe``, пусто - отката не было.

    Откат помнится только для своей версии: после обновления (часто с новым Qt) видеокарту пробуем снова.
    """
    from koddi import __version__

    try:
        value, _, version = auto_mode_file().read_text(encoding="utf-8").strip().lower().partition(" ")
    except (OSError, UnicodeError):
        return ""
    return value if value in {"software", "safe"} and version == __version__ else ""


def _remember_auto(mode: str) -> None:
    from koddi import __version__

    try:
        auto_mode_file().write_text(f"{mode} {__version__}", encoding="utf-8")
    except OSError:
        # Даже если запомнить режим нельзя, применяем его в этом запуске.
        pass


def _process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name != "nt":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except OSError:
            return True
        return True
    import ctypes

    # os.kill на Windows завершает процесс, поэтому только спрашиваем код выхода
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        code = ctypes.c_ulong(0)
        return bool(kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))) and code.value == 259
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def _read_mark() -> tuple[str, int]:
    try:
        mode, _, pid = startup_mark_file().read_text(encoding="utf-8").strip().lower().partition(" ")
    except (OSError, UnicodeError):
        return "", 0
    if not pid.isascii() or not pid.isdecimal() or len(pid) > 10:
        return "", 0
    return mode, int(pid)


def d3d11_hardware_ok() -> bool:
    """Видеокарта умеет Direct3D 11 (уровень 11_0). Иначе Qt падает в qFatal ещё до первого кадра.

    На ноутбуках с Intel HD 3000 и подобными (уровень 10_1) создание устройства даёт DXGI_ERROR_UNSUPPORTED,
    а перехватить это внутри процесса нельзя: Qt закрывает программу сам. Если проверку сделать не удалось,
    считаем, что всё в порядке, и полагаемся на откат после падения.
    """
    if os.name != "nt":
        return True
    try:
        import ctypes

        d3d11 = ctypes.WinDLL("d3d11")
        levels = (ctypes.c_uint * 1)(0xB000)  # D3D_FEATURE_LEVEL_11_0
        got = ctypes.c_uint(0)
        # без ppDevice функция только проверяет, создастся ли устройство
        result = d3d11.D3D11CreateDevice(None, 1, None, 0, levels, 1, 7, None, ctypes.byref(got), None)
        return ctypes.c_long(result).value >= 0
    except Exception:
        return True


def _launch_mode(chosen: str) -> str:
    """Отметка живёт до штатного выхода, включая работу в трее и долгие сеансы."""
    mode = auto_render_mode() or chosen
    crashed, pid = _read_mark()
    # отметка живого процесса - не падение: это первый экземпляр ещё грузится, а мы второй запуск
    if pid and pid != os.getpid() and _process_alive(pid):
        return mode
    # Прошлый процесс завершился аварийно. Смену режима в настройках уважаем.
    if crashed == mode and mode in _FALLBACK:
        mode = _FALLBACK[mode]
        _remember_auto(mode)
    elif mode == "gpu" and not d3d11_hardware_ok():
        mode = "software"
        _remember_auto(mode)
    try:
        startup_mark_file().write_text(f"{mode} {os.getpid()}", encoding="utf-8")
    except OSError:
        pass
    return mode


def clear_render_mark() -> None:
    """Штатный выход. Второй экземпляр не должен стереть отметку работающего окна."""
    _mode, pid = _read_mark()
    if pid == os.getpid():
        _forget(startup_mark_file())


def renderer_failed() -> None:
    """Процесс страницы может упасть отдельно от окна. Запоминаем один шаг для перезапуска."""
    mode, pid = _read_mark()
    if pid != os.getpid() or mode not in _FALLBACK or mode != selected_render_mode():
        return
    _remember_auto(_FALLBACK[mode])


def selected_render_mode() -> str:
    return (auto_render_mode() if os.name == "nt" else "") or saved_render_mode()


def current_render_mode() -> str:
    """Диагностические переменные имеют приоритет над сохранённым режимом."""
    renderer = os.getenv("KODDI_RENDERER", "").strip().lower()
    if renderer == "safe":
        return "safe"
    forced = os.getenv("KODDI_WEBENGINE_GPU", "").strip().lower()
    if forced:
        return "software" if forced in _SOFTWARE else "gpu"
    if renderer in {"opengl", "d3d11"}:
        return "gpu"
    return selected_render_mode()


def _add_flags(*wanted: str) -> None:
    flags = os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "").split()
    for flag in wanted:
        if flag not in flags:
            flags.append(flag)
    os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = " ".join(flags)


def _has_user_renderer_flags() -> bool:
    flags = os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "").split()
    return any(flag.partition("=")[0] in {"--use-angle", "--use-gl", "--disable-gpu"} for flag in flags)


def configure_webengine_rendering(mode: str = "") -> None:
    """На Windows Qt и Chromium обмениваются текстурами Direct3D 11 без перехода через WGL.

    При отключённом ускорении оба используют программный Direct3D (WARP).
    Режим safe обходится без Direct3D. Для диагностики остаётся KODDI_RENDERER=opengl.
    """
    renderer = os.getenv("KODDI_RENDERER", "").strip().lower()
    mode = mode or current_render_mode()
    if mode == "safe" or (os.name != "nt" and mode == "software"):
        os.environ.setdefault("QT_QUICK_BACKEND", "software")
        _add_flags("--disable-gpu", "--disable-gpu-compositing", "--disable-features=Vulkan")
        return
    if os.name != "nt":
        return
    if mode == "software":
        os.environ.setdefault("QSG_RHI_BACKEND", "d3d11")
        os.environ.setdefault("QSG_RHI_PREFER_SOFTWARE_RENDERER", "1")
        angle = ("--use-angle=d3d11-warp",)
    elif renderer == "opengl":
        os.environ.setdefault("QSG_RHI_BACKEND", "opengl")
        angle = ("--use-gl=angle", "--use-angle=gl")
    else:
        os.environ.setdefault("QSG_RHI_BACKEND", "d3d11")
        angle = ("--use-angle=d3d11",)
    if not _has_user_renderer_flags():
        # Chromium сам исключает проблемные сочетания видеокарт и драйверов
        _add_flags(*angle)



_RENDER_KEYS = ("QTWEBENGINE_CHROMIUM_FLAGS", "QSG_RHI_BACKEND", "QSG_RHI_PREFER_SOFTWARE_RENDERER", "QT_QUICK_BACKEND")
# окружение до наших правок: откат при запуске окна настраивает режим заново поверх него
_ENV_BEFORE = {key: os.environ.get(key) for key in _RENDER_KEYS}


def prepare_window_rendering() -> str:
    """Только для процесса окна, до QApplication: проверка Direct3D 11 и откат после падения прошлого запуска.

    Ручная диагностика (``KODDI_RENDERER``, ``KODDI_WEBENGINE_GPU``) обходит откат.
    """
    if os.name != "nt" or os.getenv("KODDI_RENDERER") or os.getenv("KODDI_WEBENGINE_GPU"):
        return ""
    try:
        mode = _launch_mode(saved_render_mode())
    except OSError:
        return ""
    for key, value in _ENV_BEFORE.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
    configure_webengine_rendering(mode)
    return mode


configure_webengine_rendering()
