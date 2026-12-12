"""Системные разрешения macOS для управления приложениями: Докки проверяет и запрашивает их сама.

agent-desktop запускается из процесса Докки, поэтому macOS спрашивает разрешение у Докки, и проверка
в этом процессе показывает то же, что увидит agent-desktop. Системный запрос macOS - на языке системы,
в отличие от английской подсказки agent-desktop (`permissions --guide`), поэтому она не используется.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys
import threading
import time
from typing import Callable

from koddi import __version__
from koddi.config import is_packaged_build
from koddi.storage.db import get_setting, set_setting

ACCESSIBILITY = "accessibility"
SCREEN_RECORDING = "screen_recording"
BUNDLE_ID = "com.goshkow.dokky"
SETTINGS_LINKS = {
    ACCESSIBILITY: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    SCREEN_RECORDING: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
}
TCC_SERVICES = {ACCESSIBILITY: "Accessibility", SCREEN_RECORDING: "ScreenCapture"}
WAIT_SECONDS = 75.0
POLL_SECONDS = 1.0

_lock = threading.Lock()


def _frameworks():
    ax = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
    cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    ax.AXIsProcessTrusted.restype = ctypes.c_bool
    ax.AXIsProcessTrustedWithOptions.restype = ctypes.c_bool
    ax.AXIsProcessTrustedWithOptions.argtypes = [ctypes.c_void_p]
    cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
    cg.CGRequestScreenCaptureAccess.restype = ctypes.c_bool
    return ax, cg


def granted(kind: str) -> bool:
    if sys.platform != "darwin":
        return True
    try:
        ax, cg = _frameworks()
        return bool(ax.AXIsProcessTrusted() if kind == ACCESSIBILITY else cg.CGPreflightScreenCaptureAccess())
    except (OSError, AttributeError):
        return False


def _prompt(kind: str) -> None:
    """Системный запрос: добавляет Докки в список Настроек и показывает окно macOS, если его ещё не было."""
    ax, cg = _frameworks()
    if kind == SCREEN_RECORDING:
        cg.CGRequestScreenCaptureAccess()
        return
    import objc
    from Foundation import NSDictionary

    options = NSDictionary.dictionaryWithObject_forKey_(True, "AXTrustedCheckOptionPrompt")
    ax.AXIsProcessTrustedWithOptions(objc.pyobjc_id(options))


def _reset(kind: str) -> None:
    """Запись от прошлой версии с другой подписью macOS не применяет, даже когда переключатель включён.
    Сброс только своей записи, раз на версию и только когда доступа и так нет."""
    if not is_packaged_build():
        return
    subprocess.run(
        ["/usr/bin/tccutil", "reset", TCC_SERVICES[kind], BUNDLE_ID],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=False,
    )


def _open_settings(kind: str) -> None:
    subprocess.run(["/usr/bin/open", SETTINGS_LINKS[kind]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=False)


def ensure(kind: str, cancel_event: threading.Event, *, wait: float = WAIT_SECONDS,
           clock: Callable[[], float] = time.monotonic) -> bool:
    """Нет разрешения - спрашивает пользователя так, как принято в macOS, и ждёт, пока его включат.
    True - разрешение есть и команду можно повторить."""
    if sys.platform != "darwin" or granted(kind):
        return True
    with _lock:
        key = f"macos_permission_asked_{kind}"
        asked = get_setting(key) == __version__
        try:
            if not asked:
                _reset(kind)
                set_setting(key, __version__)
            _prompt(kind)
            # окно macOS показывается один раз; дальше сразу открываем нужный раздел Настроек
            if asked:
                _open_settings(kind)
        except (OSError, AttributeError, ImportError, subprocess.SubprocessError):
            _open_settings(kind)
    deadline = clock() + wait
    while clock() < deadline:
        if cancel_event.wait(POLL_SECONDS):
            return False
        if granted(kind):
            return True
    return False
