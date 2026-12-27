"""Build an amd64 Debian package with the same sidecar and browser as Windows."""
from __future__ import annotations

import hashlib
import json
import platform
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

from freeze_sidecar import MANIFEST, ROOT, backend, run

DESKTOP_ID = "com.goshkow.dokky"


def install_files(root: Path, binary: Path, server: Path) -> None:
    app = root / "opt/dokky"
    app.parent.mkdir(parents=True)
    server.rename(app)
    shutil.copy2(binary, app / "DokkyApp")
    run(sys.executable, "scripts/bundle_browser.py", app)
    run(sys.executable, "scripts/build_license_catalog.py", "--output", app / "koddi/licenses")
    for name in ("DokkyApp", "dokky-backend", "playwright/driver/node",
                 "koddi/computer_use/native/agent-desktop/agent-desktop",
                 "koddi/computer_use/native/agent-desktop/agent-desktop-linux-clipboard-owner"):
        (app / name).chmod(0o755)
    launcher = root / "usr/bin/dokky"
    launcher.parent.mkdir(parents=True)
    launcher.symlink_to("/opt/dokky/DokkyApp")
    share = root / "usr/share"
    desktop = share / "applications" / f"{DESKTOP_ID}.desktop"
    icon = share / "icons/hicolor/512x512/apps" / f"{DESKTOP_ID}.png"
    docs = share / "doc/dokky"
    for directory in (desktop.parent, icon.parent, docs):
        directory.mkdir(parents=True)
    shutil.copyfile(ROOT / "installer/linux" / desktop.name, desktop)
    shutil.copyfile(ROOT / "assets/dokkyapp-512.png", icon)
    shutil.copyfile(ROOT / "LICENSE", docs / "copyright")
    shutil.copyfile(ROOT / "THIRD_PARTY.md", docs / "THIRD_PARTY.md")
    run("desktop-file-validate", desktop)


def package(root: Path, output: Path, version: str) -> Path:
    installed = int(subprocess.check_output(["du", "-sk", root]).split()[0])
    meta = root / "DEBIAN"
    meta.mkdir(mode=0o755)
    (meta / "control").write_text(f"""Package: dokky
Version: {version}
Section: devel
Priority: optional
Architecture: amd64
Maintainer: Dokky <goshkow@users.noreply.github.com>
Installed-Size: {installed}
Homepage: https://dokky.dev
Depends: libc6 (>= 2.39), libstdc++6, libgcc-s1, libwebkit2gtk-4.1-0, libgtk-3-0t64, librsvg2-2,
 libayatana-appindicator3-1, libxdo3, libssl3t64, xdg-utils, ca-certificates, dbus-user-session,
 gnome-keyring | org.freedesktop.secrets, libglib2.0-bin, at-spi2-core, libnss3, libnspr4,
 libasound2t64, libgbm1, libxkbcommon0, libxcomposite1, libxdamage1, libxfixes3, libxrandr2,
 libdrm2, libcups2t64, libxtst6, libx11-6, libxcb1, libxext6, libdbus-1-3, libatk-bridge2.0-0t64
Recommends: fonts-liberation, xdg-desktop-portal, wl-clipboard
Description: Dokky desktop chat and development environment
 Includes the Tauri desktop application, local API and agent browser.
""", encoding="utf-8")
    result = output / f"Dokky-{version}-Linux-amd64.deb"
    run("dpkg-deb", "--root-owner-group", "-Zxz", "-z3", "--build", root, result)
    with result.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    (output / "SHA256SUMS-linux.txt").write_text(f"{digest}  {result.name}\n", encoding="ascii")
    return result


def main() -> None:
    if sys.platform != "linux" or platform.machine() != "x86_64":
        raise SystemExit("Для сборки требуется Linux x86_64")
    version = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
    if version != tomllib.loads(MANIFEST.read_text())["package"]["version"]:
        raise SystemExit("Версии Dokky в Python и Rust не совпадают")
    output = ROOT / "dist_linux"
    output.mkdir(exist_ok=True)
    run("cargo", "build", "--release", "--features", "custom-protocol", "--locked", "--manifest-path", MANIFEST)
    meta = subprocess.check_output(["cargo", "metadata", "--format-version", "1", "--no-deps",
                                    "--manifest-path", MANIFEST], cwd=ROOT)
    binary = Path(json.loads(meta)["target_directory"]) / "release/dokky"
    with tempfile.TemporaryDirectory(dir=output, prefix="stage-") as directory:
        stage = Path(directory)
        root = stage / "package"
        install_files(root, binary, backend(stage))
        print(package(root, output, version))


if __name__ == "__main__":
    main()
