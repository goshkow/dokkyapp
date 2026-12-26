"""Exercise the actual WKWebView or WebView2 without requiring a debugging socket."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from smoke_package import free_port, isolated_env


def check(exe: Path):
    with tempfile.TemporaryDirectory(prefix="dokky-probe-", ignore_cleanup_errors=True) as tmp:
        root = Path(tmp).resolve()
        port = free_port()
        env = isolated_env(root, "profile", port, free_port())
        env.update(DOKKY_PYTHON=sys.executable, DOKKY_TAURI_PROBE="1")
        proc = subprocess.run([exe, "--prefer-software"], cwd=exe.parent, env=env, timeout=70)
        proc.check_returncode()
        mac = sys.platform == "darwin"
        for role in ("main", "popup"):
            result = json.loads((root / "profile" / f"probe-{role}.json").read_bytes())
            assert result == {
                "api": True, "ready": True, "restored": True, "secretVisible": False, "platform": "mac" if mac else "win",
                "controls": 0 if mac or role == "popup" else 3,
                "frame": "macos-native" if mac else "windows-caption-glyph",
            }, (role, result)
        assert not (root / "profile/render-starting").exists()
        print("OK", os.name, "main, popup, bridge, API, simulated page recovery, shutdown")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
