"""Verify the update handshake in an isolated packaged application."""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import httpx

from koddi import __version__


def wait_ready(profile: Path, pid: int, timeout: int = 12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            ready = json.loads((profile / "updates/ready.json").read_bytes())
            version = (profile / "newest-version").read_text(encoding="ascii")
            if ready["pid"] == pid and ready["version"] == version == __version__:
                return
        except (FileNotFoundError, PermissionError):
            pass
        time.sleep(.1)
    raise AssertionError(f"Window {pid} did not confirm startup")


class LoginEndpoint(BaseHTTPRequestHandler):
    """Local offline fixture. No forwarding, no account, no external traffic."""

    def do_CONNECT(self):
        if self.path == "dokky.dev:443":
            self.server.login_requested.set()
        self.send_error(503)

    def log_message(self, *args):
        pass


def check_pending(worker: Path, out: Path, env: dict[str, str]):
    # Reach the real packaged SSLContext creation path, including the default
    # certificate bundle. A missing runtime file used to fail before CONNECT.
    with HTTPServer(("127.0.0.1", 0), LoginEndpoint) as endpoint:
        endpoint.login_requested = threading.Event()
        proxy = f"http://127.0.0.1:{endpoint.server_port}"
        env = dict(env, HTTPS_PROXY=proxy, https_proxy=proxy, NO_PROXY="", no_proxy="")
        thread = threading.Thread(target=endpoint.serve_forever, daemon=True)
        thread.start()
        try:
            _check_pending(worker, out, env, endpoint.login_requested)
        finally:
            endpoint.shutdown()
            thread.join()


def _check_pending(worker: Path, out: Path, env: dict[str, str], login_requested: threading.Event):
    profile = out / "pending"
    with subprocess.Popen(
        [worker], env=dict(env, KODDI_DATA_DIR=str(profile), DOKKY_SIDECAR="1"),
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as proc:
        timeout = threading.Timer(45, proc.kill)
        timeout.start()
        try:
            session = json.loads(proc.stdout.readline())
            assert json.loads(proc.stdout.readline()) == {"action": "ready"}
            assert not (profile / "updates/ready.json").exists()
            assert not (profile / "newest-version").exists()
            with httpx.Client(base_url=f"http://127.0.0.1:{session['port']}", trust_env=False,
                              cookies={"koddi_desktop_session": session["key"]}) as app:
                response = app.post("/api/dokky/auth/start")
                assert login_requested.is_set(), f"Packaged HTTPS initialization failed ({response.status_code})"
                assert response.status_code == 503
                assert response.json()["detail"]["code"] == "upstream_unavailable"
                assert app.get("/api/dokky/auth/status").json()["status"] == "error"
                assert app.post("/api/dokky/auth/cancel").is_success
            print("Packaged login reached local HTTPS fixture, handled outage OK", flush=True)
            proc.stdin.write(b"interactive\n")
            proc.stdin.flush()
            wait_ready(profile, os.getpid())
            proc.stdin.write(b"stop\n")
            proc.stdin.flush()
            assert proc.wait(timeout=15) == 0
        finally:
            timeout.cancel()
            if proc.poll() is None:
                proc.kill()
    print("API pending until first window, update handshake OK", flush=True)
