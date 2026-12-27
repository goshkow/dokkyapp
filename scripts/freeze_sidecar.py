"""Build the frozen Python sidecar and copy shared application resources."""
from __future__ import annotations

import shutil
import ssl
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "src-tauri" / "Cargo.toml"


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def backend(stage: Path) -> Path:
    run(sys.executable, "scripts/fetch_agent_desktop.py")
    # Some Python distributions load a separate distrust list relative to ssl.py
    # on every SSLContext construction, even when httpx supplies certifi's roots.
    distrust = Path(ssl.__file__).with_name("codex-rejected-cas.pem")
    ssl_data = ["--add-data", f"{distrust}:."] if distrust.is_file() else []
    run(sys.executable, "-m", "PyInstaller", "--onedir", "--contents-directory", ".",
        "--workpath", stage / "work", "--distpath", stage / "dist", "--specpath", stage,
        "--name", "dokky-backend", "--paths", ROOT / "backend", "--console",
        "--exclude-module", "PySide6", "--exclude-module", "pytest",
        "--exclude-module", "numpy", "--exclude-module", "tkinter",
        "--collect-submodules", "koddi", "--collect-all", "pi_heif",
        "--collect-data", "certifi", *ssl_data, "--collect-submodules", "uvicorn",
        *(["--collect-all", "secretstorage", "--collect-all", "jeepney"] if sys.platform == "linux" else []),
        "--collect-all", "playwright", "backend/koddi/desktop/sidecar.py")
    app = stage / "dist" / "dokky-backend"
    for folder in ("prompts", "locales", "koddi/computer_use/native", "koddi/codeintel/native",
                   "koddi/licenses", "koddi/desktop/web-next", "koddi/storage/migrations"):
        src = ROOT / "backend" / folder if folder.startswith("koddi/") else ROOT / folder
        shutil.copytree(src, app / folder, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
    return app
