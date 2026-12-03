"""Bootstrap only an empty SmartPrint Orca data directory.

The directory layout, required preset version, and per-machine selections follow
Orca's PresetCollection/PresetBundle and AppConfig implementations. Existing
printer profiles and configured printer selections are left entirely alone.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
from typing import Any


def _read_config(path: Path) -> dict[str, Any]:
    # Windows Orca appends an MD5 comment after its JSON object. Its own reader
    # accepts a user edit without that optional checksum and recreates it on save.
    text = path.read_text(encoding="utf-8-sig").lstrip()
    config, _ = json.JSONDecoder().raw_decode(text)
    if not isinstance(config, dict):
        raise ValueError(f"Orca configuration must be a JSON object: {path}")
    return config


def bootstrap_native_profile(profile_root: Path, printer: dict[str, Any] | None = None) -> bool:
    """Install standalone Marlin presets on first launch; return whether seeded.

    Also completes a previous empty/default-only first launch. It never replaces
    an existing preset or modifies a data directory with a configured printer.
    """
    from backend.slicer.orca_cli import OrcaCliSlicer

    config_path = profile_root / "OrcaSlicer.conf"
    config = _read_config(config_path) if config_path.exists() else {}
    selected = config.get("presets", {}).get("machine", "")
    if selected not in ("", "Default Printer") or config.get("models"):
        return False
    if any((profile_root / "user").glob("**/machine/*.json")):
        return False
    # Do not redirect a non-default logged-in profile folder to the local one.
    if config.get("app", {}).get("preset_folder") not in (None, "", "default"):
        return False

    slicer = OrcaCliSlicer()
    if not slicer.available:
        raise FileNotFoundError("Orca printer profile templates are missing")

    cfg = dict(printer or {})
    with tempfile.TemporaryDirectory(prefix="smartprint_native_presets_") as work:
        machine_path, machine_name = slicer._write_machine(work, cfg)
        paths = {
            "machine": machine_path,
            "process": slicer._write_process(work, cfg, machine_name),
            "filament": slicer._write_filament(work, cfg),
        }
        presets = {kind: json.loads(Path(path).read_text(encoding="utf-8"))
                   for kind, path in paths.items()}

    for kind, preset in presets.items():
        # CLI accepts absent metadata; native user-preset loading requires a
        # semantic version and uses the filename stem as the preset name.
        preset["version"] = "0.1.0"  # Version of these generated SmartPrint presets.
        preset["instantiation"] = "true"
        preset["from"] = "user"
        preset.pop("setting_id", None)
        preset.pop("renamed_from", None)
        if kind == "filament":
            preset["compatible_printers"] = [machine_name]
            preset["compatible_printers_condition"] = ""

    names = {kind: preset["name"] for kind, preset in presets.items()}
    machine = presets["machine"]
    machine["default_print_profile"] = names["process"]
    machine["default_filament_profile"] = [names["filament"]]

    # Generate everything before writing so profile resolution failures cannot
    # leave a configuration pointing to missing presets.
    user_root = profile_root / "user" / "default"
    destinations = {kind: user_root / kind / f"{preset['name']}.json"
                    for kind, preset in presets.items()}
    if any(path.exists() for path in destinations.values()):
        return False
    for kind, preset in presets.items():
        destination = destinations[kind]
        destination.parent.mkdir(parents=True, exist_ok=True)
        with destination.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(preset, stream, ensure_ascii=False, indent=2)
            stream.write("\n")

    app = config.setdefault("app", {})
    app.setdefault("preset_folder", "")
    # SmartPrint owns this isolated profile. Leave OS file associations alone.
    for extension in ("stl", "3mf", "step", "drc"):
        app.setdefault(f"associate_{extension}", False)
    config.setdefault("firstguide", {})["finish"] = True
    config.setdefault("presets", {}).update(
        machine=names["machine"], process=names["process"], filaments=[names["filament"]])
    selections = config.setdefault("orca_presets", [])
    selections.append({"machine": names["machine"], "process": names["process"],
                       "filament": names["filament"]})
    body = json.dumps(config, ensure_ascii=False, indent=2)
    checksum = hashlib.md5(body.encode("utf-8")).hexdigest().upper()
    config_path.write_text(f"{body}\n# MD5 checksum {checksum}\n", encoding="utf-8", newline="\n")
    return True
