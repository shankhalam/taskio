#!/usr/bin/env python3
"""Build a Debian package from the electron-builder unpacked Linux app.

electron-builder normally calls fpm for .deb output. Some minimal Linux
environments (including sandboxed desktops) lack libcrypt.so.1, which the
bundled fpm Ruby runtime needs. This script assembles the same package layout
with only Python's standard library, so a .deb can still be produced.

Usage:
    npm run pack:linux      # creates release/linux-unpacked
    npm run dist:deb        # creates release/Taskio-<version>-amd64.deb
"""

from __future__ import annotations

import hashlib
import json
import lzma
import os
import shutil
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
UNPACKED = RELEASE / "linux-unpacked"
PACKAGE = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
VERSION = PACKAGE["version"]
PRODUCT = PACKAGE.get("productName", "Taskio")
APP_DIR = f"/opt/{PRODUCT}"
ARCH = "amd64"
OUTPUT = RELEASE / f"{PRODUCT}-{VERSION}-{ARCH}.deb"
MAINTAINER = "Shan Khalam <noreply@taskio.local>"


def run_checks() -> None:
    if not UNPACKED.is_dir():
        raise SystemExit("release/linux-unpacked is missing. Run `npm run pack` first.")
    executable = UNPACKED / PACKAGE.get("name", "taskio").lower()
    if not executable.is_file():
        raise SystemExit(f"Packaged executable not found: {executable}")


def copy_app(stage: Path) -> None:
    destination = stage / APP_DIR.lstrip("/")
    shutil.copytree(UNPACKED, destination, symlinks=True)


def write_text(path: Path, text: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)


def write_package_files(stage: Path) -> None:
    write_text(
        stage / "usr/share/applications/taskio.desktop",
        f"""[Desktop Entry]
Name={PRODUCT}
Comment=Private, offline-first productivity suite
Exec={APP_DIR}/taskio %U
Terminal=false
Type=Application
Icon=taskio
Categories=Office;Utility;Finance;Security;
StartupWMClass={PRODUCT}
""",
    )
    icon = ROOT / "build" / "icon.png"
    icon_target = stage / "usr/share/icons/hicolor/512x512/apps/taskio.png"
    icon_target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(icon, icon_target)

    link = stage / "usr/bin/taskio"
    link.parent.mkdir(parents=True, exist_ok=True)
    if link.exists() or link.is_symlink():
        link.unlink()
    os.symlink(f"{APP_DIR}/taskio", link)


def write_maintainer_scripts(control: Path) -> None:
    write_text(
        control / "postinst",
        """#!/bin/bash
set -e
if [ -x /opt/Taskio/chrome-sandbox ]; then
  chmod 4755 /opt/Taskio/chrome-sandbox || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
exit 0
""",
        0o755,
    )
    write_text(
        control / "postrm",
        """#!/bin/bash
set -e
rm -f /usr/bin/taskio
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
exit 0
""",
        0o755,
    )


def installed_size_kb(stage: Path) -> int:
    total = 0
    for path in stage.rglob("*"):
        if path.is_file() and not path.is_symlink():
            total += path.stat().st_size
    return max(1, (total + 1023) // 1024)


def write_control(control: Path, stage: Path) -> None:
    write_text(
        control / "control",
        f"""Package: taskio
Version: {VERSION}
Section: utils
Priority: optional
Architecture: {ARCH}
Maintainer: {MAINTAINER}
Installed-Size: {installed_size_kb(stage)}
Depends: libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0
Recommends: libappindicator3-1
Description: Private, offline-first productivity suite
 Taskio combines action tracking, expenses, passwords, tasks, kanban,
 notes, bookmarks, calendar, secure files and printable office templates
 in one local-first application. All data stays on the device.
""",
    )


def write_md5sums(control: Path, stage: Path) -> None:
    lines = []
    for path in sorted(stage.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        digest = hashlib.md5(path.read_bytes()).hexdigest()
        lines.append(f"{digest}  {path.relative_to(stage).as_posix()}")
    write_text(control / "md5sums", "\n".join(lines) + "\n")


def tar_xz(source: Path, output: Path) -> None:
    def normalize(info: tarfile.TarInfo) -> tarfile.TarInfo:
        info.uid = 0
        info.gid = 0
        info.uname = "root"
        info.gname = "root"
        info.mtime = 0
        return info

    # Real .deb files use GNU tar format. Python's default PAX format writes
    # extended headers for long paths, which stricter installers reject with
    # "corrupted filesystem tarfile in package archive".
    with tarfile.open(output, "w:xz", preset=6, format=tarfile.GNU_FORMAT) as archive:
        archive.add(source, arcname=".", recursive=False, filter=normalize)
        for entry in sorted(source.rglob("*")):
            archive.add(entry, arcname=f"./{entry.relative_to(source).as_posix()}", recursive=False, filter=normalize)


def assert_gnu_tar(label: str, path: Path) -> None:
    """Fail fast if the archive contains PAX headers, which dpkg rejects."""
    with lzma.open(path, "rb") as stream:
        while True:
            block = stream.read(512)
            if len(block) < 512 or block == b"\x00" * 512:
                break
            typeflag = block[156:157]
            if typeflag in (b"x", b"g"):
                raise SystemExit(
                    f"{label} archive contains PAX headers; dpkg requires GNU tar format."
                )
            size_field = block[124:136].split(b"\x00")[0].strip()
            size = int(size_field, 8) if size_field else 0
            stream.seek(size + (512 - size % 512) % 512, 1)


def write_ar(output: Path, members: list[tuple[str, bytes]]) -> None:
    """Write a System V ar archive (the outer .deb container)."""
    with output.open("wb") as handle:
        handle.write(b"!<arch>\n")
        for name, data in members:
            header = (
                f"{name + '/':<16}"
                f"{int(time.time()):<12}"
                f"{0:<6}"
                f"{0:<6}"
                f"{0o100644:<8o}"
                f"{len(data):<10}"
                "`\n"
            ).encode("ascii")
            handle.write(header)
            handle.write(data)
            if len(data) % 2:
                handle.write(b"\n")


def build() -> None:
    run_checks()
    RELEASE.mkdir(exist_ok=True)
    # Keep the ~280 MB staging tree next to the output. Some systems mount a
    # small tmpfs at /tmp, which is not large enough for the unpacked app.
    with tempfile.TemporaryDirectory(prefix="taskio-deb-", dir=RELEASE) as temp:
        work = Path(temp)
        data_root = work / "data"
        control_root = work / "control"
        data_root.mkdir()
        control_root.mkdir()

        copy_app(data_root)
        write_package_files(data_root)
        write_control(control_root, data_root)
        write_maintainer_scripts(control_root)
        write_md5sums(control_root, data_root)

        control_tar = work / "control.tar.xz"
        data_tar = work / "data.tar.xz"
        tar_xz(control_root, control_tar)
        tar_xz(data_root, data_tar)
        assert_gnu_tar("control", control_tar)
        assert_gnu_tar("data", data_tar)

        write_ar(
            OUTPUT,
            [
                ("debian-binary", b"2.0\n"),
                ("control.tar.xz", control_tar.read_bytes()),
                ("data.tar.xz", data_tar.read_bytes()),
            ],
        )

    OUTPUT.chmod(0o644)
    print(f"Built {OUTPUT} ({OUTPUT.stat().st_size / 1024 / 1024:.1f} MiB)")


if __name__ == "__main__":
    build()
