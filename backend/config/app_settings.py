"""
Thread-safe persistent application settings for SmartPrint AI Controller.
Stored as JSON at SMARTPRINT_SETTINGS_PATH, %APPDATA%\\SmartPrintAI\\settings.json,
or ~/.smartprint_ai/settings.json.
"""
import copy
import json
import logging
import math
import os
import tempfile
import threading
from typing import Any, Dict

logger = logging.getLogger("app_settings")

VALID_CONNECTIONS = ("serial", "simulator")
VALID_BAUDRATES = (9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 1000000)

DEFAULT_SETTINGS: Dict[str, Any] = {
    "setup_completed": False,
    "tutorial_completed": False,
    "printer": {
        "connection": "serial",
        "port": None,
        "baudrate": 115200,
        "auto_connect": True,
        "brand": None,
        "model": None,
        "bed_x": 250,
        "bed_y": 210,
        "bed_z": 210,
        "nozzle_diameter": 0.4,
    },
    "camera": {"id": 0},
    "ai": {"enabled": True},
}

_SETTINGS_LOCK = threading.RLock()


def get_settings_path() -> str:
    """Resolve the active settings JSON file path."""
    override = os.environ.get("SMARTPRINT_SETTINGS_PATH")
    if override and override.strip():
        return os.path.abspath(os.path.expanduser(override.strip()))

    appdata = os.environ.get("APPDATA")
    if appdata and appdata.strip():
        return os.path.join(appdata, "SmartPrintAI", "settings.json")

    return os.path.expanduser(os.path.join("~", ".smartprint_ai", "settings.json"))


def _deep_merge(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """Recursively merge patch dictionary into a copy of base."""
    merged = copy.deepcopy(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_settings(data: Dict[str, Any]) -> Dict[str, Any]:
    """Validate types and constraints for a full settings dictionary."""
    if not isinstance(data, dict):
        raise ValueError("Settings payload must be a JSON object")

    if not isinstance(data.get("setup_completed"), bool):
        raise ValueError("setup_completed must be a boolean")
    if not isinstance(data.get("tutorial_completed"), bool):
        raise ValueError("tutorial_completed must be a boolean")

    printer = data.get("printer")
    if not isinstance(printer, dict):
        raise ValueError("printer must be an object")

    conn = printer.get("connection")
    if conn not in VALID_CONNECTIONS:
        raise ValueError(f"printer.connection must be one of {VALID_CONNECTIONS}")

    port = printer.get("port")
    if port is not None and not isinstance(port, str):
        raise ValueError("printer.port must be a string or null")

    baudrate = printer.get("baudrate")
    if not _is_int(baudrate) or baudrate not in VALID_BAUDRATES:
        raise ValueError(f"printer.baudrate must be one of {list(VALID_BAUDRATES)}")

    if not isinstance(printer.get("auto_connect"), bool):
        raise ValueError("printer.auto_connect must be a boolean")

    for opt_str in ("brand", "model"):
        val = printer.get(opt_str)
        if val is not None and not isinstance(val, str):
            raise ValueError(f"printer.{opt_str} must be a string or null")

    for dim in ("bed_x", "bed_y", "bed_z", "nozzle_diameter"):
        val = printer.get(dim)
        if not _is_number(val) or val <= 0:
            raise ValueError(f"printer.{dim} must be a finite positive number")

    camera = data.get("camera")
    if not isinstance(camera, dict):
        raise ValueError("camera must be an object")
    cam_id = camera.get("id")
    if not _is_int(cam_id) or cam_id < 0:
        raise ValueError("camera.id must be a non-negative integer")

    ai = data.get("ai")
    if not isinstance(ai, dict):
        raise ValueError("ai must be an object")
    if not isinstance(ai.get("enabled"), bool):
        raise ValueError("ai.enabled must be a boolean")

    return data


def _read_from_disk(path: str) -> Dict[str, Any]:
    if not os.path.exists(path):
        return copy.deepcopy(DEFAULT_SETTINGS)

    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            logger.warning("Settings file root is not an object; using defaults.")
            return copy.deepcopy(DEFAULT_SETTINGS)
        merged = _deep_merge(DEFAULT_SETTINGS, raw)
        return validate_settings(merged)
    except Exception as e:
        logger.warning(f"Failed to load settings from {path} ({e}); falling back to defaults.")
        return copy.deepcopy(DEFAULT_SETTINGS)


def _write_to_disk(path: str, settings: Dict[str, Any]) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".settings_", suffix=".tmp", dir=parent or ".")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
            f.write("\n")
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def get_settings() -> Dict[str, Any]:
    """Load and return the current validated settings dictionary."""
    with _SETTINGS_LOCK:
        path = get_settings_path()
        return _read_from_disk(path)


def save_settings(settings: Dict[str, Any]) -> Dict[str, Any]:
    """Validate and persist a full settings dictionary."""
    with _SETTINGS_LOCK:
        merged = _deep_merge(DEFAULT_SETTINGS, settings)
        validated = validate_settings(merged)
        path = get_settings_path()
        _write_to_disk(path, validated)
        return copy.deepcopy(validated)


def update_settings(patch: Dict[str, Any]) -> Dict[str, Any]:
    """Deep-merge a partial update into persisted settings and return the full result."""
    if not isinstance(patch, dict):
        raise ValueError("Settings patch must be a JSON object")
    with _SETTINGS_LOCK:
        path = get_settings_path()
        current = _read_from_disk(path)
        for section in ("printer", "camera", "ai"):
            if section in patch and not isinstance(patch[section], dict):
                raise ValueError(f"{section} must be an object")
        updated = _deep_merge(current, patch)
        validated = validate_settings(updated)
        _write_to_disk(path, validated)
        return copy.deepcopy(validated)
