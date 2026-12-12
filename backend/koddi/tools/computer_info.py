"""Сведения о компьютере для модели: система, железо, экраны, место на диске.

Без имени компьютера, пользователя, серийных номеров и адресов: ответ уходит на сервер вместе с историей.
"""

import json
import os
import platform
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

GIB = 1024**3

# один запуск PowerShell на всё: сам он стартует дольше, чем отвечает
_WINDOWS = (
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$o=Get-CimInstance Win32_OperatingSystem;"
    "$c=Get-CimInstance Win32_ComputerSystem;$p=@(Get-CimInstance Win32_Processor)[0];"
    "$g=@(Get-CimInstance Win32_VideoController|ForEach-Object{@{name=$_.Name;width=$_.CurrentHorizontalResolution;height=$_.CurrentVerticalResolution}});"
    "@{os=$o.Caption;build=$o.BuildNumber;vendor=$c.Manufacturer;model=$c.Model;memory=$c.TotalPhysicalMemory;cpu=$p.Name;cores=$p.NumberOfCores;gpus=$g}|ConvertTo-Json -Depth 4"
)


def _run(args: list[str], timeout: float) -> str:
    return subprocess.run(
        args, capture_output=True, timeout=timeout, check=True, stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ).stdout.decode("utf-8", errors="replace").strip()


def _mac() -> dict:
    result = {"os": "macOS", "version": platform.mac_ver()[0]}
    memory, cpu, cores = _run(
        ["/usr/sbin/sysctl", "-n", "hw.memsize", "machdep.cpu.brand_string", "hw.physicalcpu"], 3).splitlines()
    result.update(cpu=cpu, physical_cores=int(cores), memory_gb=round(int(memory) / GIB, 1))
    try:
        data = json.loads(_run(["/usr/sbin/system_profiler", "-json", "-detailLevel", "mini", "SPHardwareDataType", "SPDisplaysDataType"], 10))
    except (OSError, ValueError, subprocess.SubprocessError):
        return result
    for item in data.get("SPHardwareDataType", [])[:1]:
        result["model"] = item.get("machine_name")
    cards = data.get("SPDisplaysDataType", [])
    result["gpu"] = [
        " ".join(filter(None, (card.get("sppci_model"), f"({card['sppci_cores']} ядер)" if card.get("sppci_cores") else ""))) for card in cards]
    result["displays"] = [
        str(screen.get("_spdisplays_resolution") or screen.get("spdisplays_resolution") or screen.get("_spdisplays_pixels"))
        for card in cards for screen in card.get("spdisplays_ndrvs", [])]
    return result


def _windows() -> dict:
    result = {"os": "Windows", "version": platform.version(), "cpu": platform.processor()}
    shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    try:
        data = json.loads(_run([str(shell), "-NoProfile", "-NonInteractive", "-Command", _WINDOWS], 15))
    except (OSError, ValueError, subprocess.SubprocessError):
        return result
    gpus = data.get("gpus") or []
    gpus = gpus if isinstance(gpus, list) else [gpus]
    return {
        **result, "os": data.get("os") or "Windows", "cpu": (data.get("cpu") or result["cpu"]).strip(), "physical_cores": data.get("cores"),
        "memory_gb": round(int(data.get("memory") or 0) / GIB, 1) or None,
        "model": " ".join(filter(None, (data.get("vendor"), data.get("model")))),
        "gpu": [item["name"] for item in gpus if item.get("name")],
        "displays": [f"{item['width']} x {item['height']}" for item in gpus if item.get("width")],
    }


def _other() -> dict:
    return {"os": platform.system(), "version": platform.release(), "cpu": platform.processor() or platform.machine(),
            "memory_gb": round(os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") / GIB, 1)}


@lru_cache(maxsize=1)
def _hardware() -> dict:
    """Железо за время работы программы не меняется: второй вопрос отвечается сразу."""
    system = platform.system()
    try:
        return {"Darwin": _mac, "Windows": _windows}.get(system, _other)()
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"os": system, "version": platform.mac_ver()[0] or platform.version(), "cpu": platform.processor() or platform.machine()}


def _fixed_disks(kernel) -> list[dict]:
    mask = kernel.GetLogicalDrives()
    disks = []
    for index in range(26):
        if not mask & (1 << index):
            continue
        drive = chr(ord("A") + index) + ":"
        root = drive + "\\"
        if kernel.GetDriveTypeW(root) != 3:  # DRIVE_FIXED
            continue
        try:
            usage = shutil.disk_usage(root)
        except OSError:
            continue
        disks.append({"drive": drive, "total_gb": round(usage.total / GIB), "free_gb": round(usage.free / GIB)})
    return disks


def computer_info() -> dict:
    result = {"ok": True, **_hardware(), "architecture": platform.machine(), "logical_cpus": os.cpu_count()}
    if os.name == "nt":
        import ctypes

        # свободное место меняется между вопросами, поэтому не кэшируем его вместе с железом
        result["disks"] = _fixed_disks(ctypes.windll.kernel32)
    try:
        disk = shutil.disk_usage(Path.home())
        result.update(disk_total_gb=round(disk.total / GIB), disk_free_gb=round(disk.free / GIB))
    except OSError:
        pass
    return {key: value for key, value in result.items() if value not in (None, "", [])}
