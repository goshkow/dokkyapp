"""Exercise the native WebView without requiring a debugging socket."""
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
        platform, frame = {
            "darwin": ("mac", "macos-native"),
            "linux": ("linux", "linux-native"),
            "win32": ("win", "windows-caption-glyph"),
        }[sys.platform]
        roles = ("main",) if platform == "linux" else ("main", "popup")
        for role in roles:
            result = json.loads((root / "profile" / f"probe-{role}.json").read_bytes())
            if sys.platform == "darwin" and role == "main":
                assert result.pop("visibility") == "visible", result
                layout = result.pop("layout", None)
                if layout is not None:
                    assert layout["voiceReady"] and layout["socket"], layout
                    assert layout["glass"] and layout["live"], layout
                    assert layout["gap"] >= 8 and layout["scrollGap"] > layout["gap"], layout
                    assert layout["controls"] == ["pill", "product", "mode"], layout
                    assert layout["fade"] == "none", layout
            assert result == {
                "api": True, "ready": True, "restored": True, "secretVisible": False, "platform": platform,
                "controls": 3 if platform == "win" and role == "main" else 0,
                "frame": frame,
            }, (role, result)
        if sys.platform == "darwin":
            metrics = json.loads((root / "profile/probe-frame.json").read_bytes())
            print("macOS", metrics)
            assert metrics["left"] >= 12 and abs(metrics["center"] - 26) <= 3, metrics
        assert not (root / "profile/render-starting").exists()
        print("OK", os.name, *roles, "bridge, API, simulated page recovery, shutdown")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
