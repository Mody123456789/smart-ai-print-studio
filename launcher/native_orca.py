"""Launch upstream Orca with an isolated profile and the local device UI.

The source integration uses SMARTPRINT_DEVICE_URL to add a native Device tab.
The bundled upstream executable can also open projects without that patch.
"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import threading
from urllib.parse import urlparse

_lock = threading.Lock()
_process: subprocess.Popen | None = None


def device_url(server_url: str) -> str:
    parsed = urlparse(server_url)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("SmartPrint native integration requires a local HTTP server")
    return server_url.rstrip("/") + "/?mode=device"


def launch_native(server_url: str, model_path: str | None = None) -> dict:
    from backend.slicer.orca_cli import locate_orca

    exe = os.environ.get("SMARTPRINT_ORCA_EXE") or locate_orca()
    if not exe or not Path(exe).is_file():
        raise FileNotFoundError("OrcaSlicer executable is missing")
    url = device_url(server_url)
    profile_root = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "SmartPrintAI" / "OrcaSlicer"
    profile_root.mkdir(parents=True, exist_ok=True)
    from backend.config.app_settings import get_settings
    from launcher.orca_profile import bootstrap_native_profile
    from launcher.orca_plugin import install_device_page
    command = [str(Path(exe).resolve()), "--datadir", str(profile_root)]
    if model_path:
        model = Path(model_path).resolve(strict=True)
        if model.suffix.lower() not in (".stl", ".obj", ".3mf", ".gcode"):
            raise ValueError("Unsupported native project format")
        command.append(str(model))
    env = os.environ.copy()
    env["SMARTPRINT_DEVICE_URL"] = url
    global _process
    with _lock:
        # Never kill other slicer instances or take ownership of their projects.
        if _process is not None and _process.poll() is None and not model_path:
            return {"success": True, "pid": _process.pid, "already_running": True,
                    "device_url": url}
        bootstrap_native_profile(profile_root, get_settings().get("printer", {}))
        install_device_page(profile_root, url)
        env["SMARTPRINT_DEVICE_PLUGIN"] = "1"
        log = (profile_root / 'smartprint-native.log').open('a',encoding='utf-8')
        try:
            _process = subprocess.Popen(command, cwd=str(Path(exe).parent), env=env, stdout=log, stderr=log,
                                    creationflags=0x08000000 if sys.platform == "win32" else 0)
        finally:
            log.close()
        return {"success": True, "pid": _process.pid, "device_url": url}
