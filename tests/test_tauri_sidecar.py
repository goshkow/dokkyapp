from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import tomllib
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from koddi.desktop.sidecar import import_preferences, listen, serve, webkit_store_id

ROOT = Path(__file__).resolve().parents[1]


def test_shell_and_backend_share_profile_version():
    from koddi import __version__

    manifest = tomllib.loads((ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8"))
    package = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert __version__ == manifest["package"]["version"] == package["project"]["version"]


def test_newer_profile_is_untouched(tmp_path, monkeypatch):
    from io import BytesIO

    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    newest = tmp_path / "newest-version"
    newest.write_text("999.0.0")
    response = BytesIO()
    serve(BytesIO(), response)
    assert json.loads(response.getvalue()) == {"error": "newer"}
    assert list(tmp_path.iterdir()) == [newest]
    assert newest.read_text() == "999.0.0"


def test_store_migration_is_one_time_and_keeps_source(tmp_path, monkeypatch):
    source = tmp_path / "webengine/storage/Local Storage/leveldb"
    source.mkdir(parents=True)
    target = tmp_path / "WebView2/EBWebView/Default/Local Storage/leveldb"
    for name in ("CURRENT", "MANIFEST-000007", "000006.ldb", "000003.log", "LOCK", "Cookies"):
        (source / name).write_bytes(b"old")
    import_preferences(tmp_path)
    assert sorted(p.name for p in target.iterdir()) == ["000003.log", "000006.ldb", "CURRENT", "MANIFEST-000007"]
    (target / "000003.log").write_bytes(b"new")
    import_preferences(tmp_path)
    assert (source / "000003.log").read_bytes() == b"old"
    assert (target / "000003.log").read_bytes() == b"new"
    monkeypatch.delenv("KODDI_DATA_DIR", raising=False)
    monkeypatch.delenv("KODDI_PORTABLE", raising=False)
    previous_id = bytes(webkit_store_id(tmp_path)).hex()
    assert previous_id == "00af8f7cd34d5ebd9f04abb876686fee"
    monkeypatch.setenv("KODDI_DATA_DIR", str(tmp_path))
    assert bytes(webkit_store_id(tmp_path)).hex() != previous_id
    assert webkit_store_id(tmp_path) != webkit_store_id(tmp_path / "other")


@pytest.mark.skipif(os.name == "nt", reason="Unix activation endpoint")
def test_stale_activation_socket():
    import socket
    import tempfile

    from koddi.desktop.session import _activate_or_clean_socket

    # macOS limits the socket path to 103 bytes. pytest's tmp_path can be longer.
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / "test"
        path.write_text("untouched")
        assert not _activate_or_clean_socket(path)
        assert path.read_text() == "untouched"
        path.unlink()
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(path))
            server.listen(1)
            assert _activate_or_clean_socket(path)
            assert path.exists()
        assert not _activate_or_clean_socket(path)
        assert not path.exists()


def test_profile_keeps_origin_and_handles_busy_port(tmp_path, monkeypatch):
    monkeypatch.delenv("KODDI_PORT", raising=False)
    (tmp_path / "ui-port").write_text("bad", encoding="utf-8")
    with listen(tmp_path) as first:
        address = first.getsockname()
        assert address[0] == "127.0.0.1"
        with listen(tmp_path) as other:
            replacement = other.getsockname()
            assert replacement != address
        with listen(tmp_path) as again:
            assert again.getsockname() == replacement
        monkeypatch.setenv("KODDI_PORT", str(address[1]))
        with pytest.raises(OSError):
            listen(tmp_path)


@pytest.mark.skipif(os.name == "nt", reason="POSIX TCP restart semantics")
def test_origin_survives_server_closing_an_active_connection(tmp_path, monkeypatch):
    monkeypatch.delenv("KODDI_PORT", raising=False)
    with listen(tmp_path) as first:
        address = first.getsockname()
        with socket.create_connection(address, timeout=3) as client:
            stream, _ = first.accept()
            with stream:
                stream.sendall(b"x")
            assert client.recv(1) == b"x"
            assert client.recv(1) == b""
    with listen(tmp_path) as restarted:
        assert restarted.getsockname() == address


def test_tauri_activates_existing_qt_profile(tmp_path):
    pytest.importorskip("PySide6.QtNetwork")
    env = dict(os.environ, KODDI_DATA_DIR=str(tmp_path), PYTHONPATH=str(ROOT / "backend"))
    subprocess.run([sys.executable, "-c", """
import sys, time
from concurrent.futures import ThreadPoolExecutor
from PySide6.QtCore import QCoreApplication
from PySide6.QtNetwork import QLocalServer
from koddi.desktop.session import activation_name, claim_profile

app = QCoreApplication([])
old = QLocalServer()
assert old.listen(activation_name()), old.errorString()
try:
    with ThreadPoolExecutor(max_workers=1) as pool:
        client = pool.submit(claim_profile, lambda: None)
        deadline = time.monotonic() + 3
        while not old.hasPendingConnections() and time.monotonic() < deadline:
            app.processEvents()
            time.sleep(.005)
        peer = old.nextPendingConnection()
        assert peer
        if not peer.bytesAvailable():
            peer.waitForReadyRead(1000)
        assert bytes(peer.readAll()) == b'activate'
        assert client.result(timeout=2) is None
        peer.close()
        if sys.platform == 'win32':
            # Stop pumping Qt events. A full pipe must not hang the next start.
            assert pool.submit(claim_profile, lambda: None).result(timeout=2) is None
finally:
    old.close()
"""], env=env, timeout=12, check=True)


def test_sidecar_session_and_parent_disconnect(tmp_path):
    env = dict(os.environ, KODDI_DATA_DIR=str(tmp_path), KODDI_INTERNAL_TEST="1",
               DOKKY_SIDECAR="1", PYTHONPATH=str(ROOT / "backend"))
    env.pop("KODDI_PORT", None)
    with subprocess.Popen(
        [sys.executable, "-m", "koddi.desktop.sidecar", "--prefer-software"], env=env,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    ) as child:
        timer = threading.Timer(45, child.kill)
        timer.start()
        try:
            msg = json.loads(child.stdout.readline())
            assert msg["renderer"] == ("software" if sys.platform in {"win32", "linux"} else "gpu")
            assert json.loads(child.stdout.readline()) == {"action": "ready"}
            marker = tmp_path / "render-starting"
            previous = marker.read_bytes() if marker.exists() else None
            again = subprocess.run(
                [sys.executable, "-m", "koddi.desktop.sidecar", "--prefer-software"], env=env,
                input=b"", capture_output=True, timeout=12, check=True,
            )
            assert json.loads(again.stdout) == {"action": "activated"}
            assert json.loads(child.stdout.readline()) == {"action": "activate"}
            assert (marker.read_bytes() if marker.exists() else None) == previous
            origin = f"http://127.0.0.1:{msg['port']}"
            assert Path(msg["profile"]) == tmp_path.resolve()
            cookie = {"Cookie": "koddi_desktop_session=" + msg["key"]}
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            def status(path, headers):
                req = urllib.request.Request(origin + path, headers=headers)
                try:
                    with opener.open(req, timeout=5) as response:
                        return response.status
                except urllib.error.HTTPError as error:
                    error.close()
                    return error.code

            assert status("/ui/", {}) == 404
            assert status("/api/health", cookie) == 200
            assert status("/ui/", cookie) == 200
            assert status("/api/health", dict(cookie, Origin="https://dokky.dev")) == 404
            assert status("/api/health", {**cookie, "Sec-Fetch-Site": "same-site"}) == 404
            child.stdin.write(b"close\nquit\n")
            child.stdin.flush()
            assert json.loads(child.stdout.readline()) == {"action": "hide"}
            assert json.loads(child.stdout.readline()) == {"action": "quit"}
        finally:
            child.stdin.close()
            try:
                assert child.wait(timeout=15) == 0
            finally:
                timer.cancel()
                if child.poll() is None:
                    child.kill()
    if os.name == "nt":
        assert (tmp_path / "render-starting").read_text().split()[0] == "software"
        # A dropped parent pipe above simulated a shell crash. The next launch
        # must take exactly one fallback step and clean its marker on stop.
        restarted = subprocess.run(
            [sys.executable, "-m", "koddi.desktop.sidecar", "--prefer-software"], env=env,
            input=b"stop\n", capture_output=True, timeout=40, check=True,
        )
        assert json.loads(restarted.stdout.splitlines()[0])["renderer"] == "safe"
        assert (tmp_path / "render-auto").read_text().split()[0] == "safe"
        assert not (tmp_path / "render-starting").exists()
