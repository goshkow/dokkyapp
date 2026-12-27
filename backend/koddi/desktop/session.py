from __future__ import annotations

import hashlib
import os
import stat
import sys
import threading
import time
from contextlib import suppress
from pathlib import Path

from koddi.config import data_dir, is_packaged_build, launcher_path


def activation_name():
    profile = str(data_dir().resolve())
    if sys.platform != "linux":
        return "koddi-" + hashlib.sha256(profile.lower().encode()).hexdigest()[:24]

    # У Linux регистр в пути важен. Один приватный сокет на профиль.
    name = "dokky-" + hashlib.sha256(os.fsencode(profile)).hexdigest()[:24]
    runtime = Path(os.getenv("XDG_RUNTIME_DIR", ""))
    if runtime.is_absolute() and len(os.fsencode(runtime / name)) < 108 and _private_dir(runtime):
        return str(runtime / name)
    runtime = Path("/tmp") / f"dokky-{os.getuid()}"
    runtime.mkdir(mode=0o700, exist_ok=True)
    if not _private_dir(runtime):
        raise PermissionError("Не удалось открыть личную папку для сокета Докки")
    return str(runtime / name)


def _private_dir(path: Path) -> bool:
    try:
        info = path.lstat()
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077


def _activate_or_clean_socket(path: Path) -> bool:
    """Activate a live server. Unlink only this user's abandoned socket."""
    import socket

    try:
        before = path.lstat()
        if not stat.S_ISSOCK(before.st_mode) or before.st_uid != os.getuid():
            return False
        with socket.socket(socket.AF_UNIX) as probe:
            probe.settimeout(0.5)
            try:
                probe.connect(str(path))
                # Qt waits for readyRead. Tauri may already have accepted
                # and closed the socket by the time we send the wake-up.
                with suppress(OSError):
                    probe.sendall(b"activate")
                return True
            except ConnectionRefusedError:
                if os.path.samestat(before, path.lstat()):
                    path.unlink()
    except OSError:
        pass
    return False


def _activate_pipe(address: str) -> None:
    """Write Qt's wake-up without blocking on an unresponsive window."""
    import _winapi as win

    pipe = win.CreateFile(address, win.GENERIC_READ | win.GENERIC_WRITE, 0,
                          win.NULL, win.OPEN_EXISTING, win.FILE_FLAG_OVERLAPPED, win.NULL)
    try:
        # Tauri activates on connect and can close its end before the write.
        with suppress(OSError):
            operation, status = win.WriteFile(pipe, b"activate", overlapped=True)
            if status == win.ERROR_IO_PENDING and win.WaitForSingleObject(operation.event, 500) == win.WAIT_TIMEOUT:
                operation.cancel()
            operation.GetOverlappedResult(True)
    finally:
        win.CloseHandle(pipe)


def claim_profile(activate):
    """Reserve the same OS endpoint as QLocalServer during migration.

    Return None if a running Qt or Tauri window was activated. Connecting
    requests activation, never deserialize any data from this endpoint.
    """
    import tempfile
    from multiprocessing.connection import Listener

    name = activation_name()
    address = rf"\\.\pipe\{name}" if os.name == "nt" else str(Path(tempfile.gettempdir()) / name)
    if os.name != "nt" and _activate_or_clean_socket(Path(address)):
        return None
    try:
        broker = Listener(address, family="AF_PIPE" if os.name == "nt" else "AF_UNIX")
    except OSError:
        # A concurrent start may have reserved the endpoint between the
        # probe and bind. Don't proceed to browser or database initialization.
        if os.name == "nt":
            # QLocalServer uses a byte pipe, multiprocessing uses messages.
            _activate_pipe(address)
            return None
        if _activate_or_clean_socket(Path(address)):
            return None
        raise

    def accept():
        while True:
            try:
                with broker.accept():
                    activate()
            except (OSError, EOFError):
                return

    threading.Thread(target=accept, name="dokky-activation", daemon=True).start()
    return broker


def activation_server():
    from PySide6.QtNetwork import QLocalServer, QLocalSocket

    name = activation_name()
    if "--after-elevation" in sys.argv:
        # перезапуск от администратора: прежняя копия ещё закрывается, ждём, пока она отпустит канал
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            waiting = QLocalSocket()
            waiting.connectToServer(name)
            if not waiting.waitForConnected(300):
                break
            waiting.disconnectFromServer()
            time.sleep(0.4)
    probe = QLocalSocket()
    probe.connectToServer(name)
    if probe.waitForConnected(500):
        probe.write(b"activate")
        probe.waitForBytesWritten(500)
        probe.disconnectFromServer()
        return None
    QLocalServer.removeServer(name)
    server = QLocalServer()
    if not server.listen(name):
        raise RuntimeError("Не удалось открыть канал активации Докки")
    return server


def register_protocol():
    if os.name != "nt" or not is_packaged_build():
        return
    import winreg

    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\koddi") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "URL:Dokky")
        winreg.SetValueEx(key, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKey(
        winreg.HKEY_CURRENT_USER, r"Software\Classes\koddi\shell\open\command"
    ) as key:
        target = launcher_path() or Path(sys.executable)
        if target.name.lower() == "dokky-backend.exe":
            target = target.with_name("DokkyApp.exe")
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, f'"{target}" "%1"')
