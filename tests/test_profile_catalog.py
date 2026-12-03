"""Official machine geometry, inheritance and offline frozen discovery."""
import json
import math
from pathlib import Path

import pytest

from backend.slicer import profile_manager
from backend.slicer.profile_manager import OrcaProfileManager


SOURCE = Path(__file__).resolve().parents[1] / ".vendor" / "OrcaSlicer" / "resources" / "profiles"


def write_profile(root, brand, name, **fields):
    path = root / brand / "machine" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"type": "machine", "name": name, **fields}), encoding="utf-8")
    return path


@pytest.mark.parametrize("brand,name,geometry", [
    ("Prusa", "Prusa MK3S 0.4 nozzle", (250.0, 210.0, 210.0)),
    ("Creality", "Creality Ender-3 V2 0.4 nozzle", (220.0, 220.0, 250.0)),
])
def test_actual_source_machine_dimensions(brand, name, geometry):
    manager = OrcaProfileManager(str(SOURCE))
    profile = next(p for p in manager.get_printers_for_brand(brand) if p["name"] == name)
    assert tuple(profile[key] for key in ("bed_x", "bed_y", "bed_z")) == geometry
    assert profile["nozzle_diameter"] == 0.4
    assert Path(profile["file_path"]).is_relative_to(SOURCE)


def test_actual_source_inherited_nozzle_variant_uses_parent_geometry():
    manager = OrcaProfileManager(str(SOURCE))
    profile = next(p for p in manager.get_printers_for_brand("Prusa") if p["name"] == "Prusa CORE One 0.6 nozzle")
    assert (profile["bed_x"], profile["bed_y"], profile["bed_z"]) == (250.0, 220.0, 270.0)
    assert profile["nozzle_diameter"] == 0.6
    assert profile["default_filament"] == "Prusament PLA @CORE One 0.6"


def test_base_profiles_unknown_brands_and_duplicate_entries_are_not_offered(tmp_path):
    write_profile(tmp_path, "Test", "abstract", instantiation="false", setting_id="base",
                  printable_area=["-100x-80", "120x100"], printable_height="230", nozzle_diameter=["0.4"])
    child = write_profile(tmp_path, "Test", "actual", inherits="abstract", instantiation="true", nozzle_diameter=["0.6"])
    duplicate = child.parent / "duplicate.json"
    duplicate.write_bytes(child.read_bytes())
    manager = OrcaProfileManager(str(tmp_path))
    profiles = manager.get_printers_for_brand("Test")
    assert len(profiles) == 1
    assert profiles[0]["name"] == "actual"
    assert profiles[0]["id"] != "base"
    assert (profiles[0]["bed_x"], profiles[0]["bed_y"]) == (220.0, 180.0)
    assert profiles[0]["nozzle_diameter"] == 0.6
    assert manager.get_printers_for_brand("Invented Manufacturer") == []
    assert manager.get_printers_for_brand("../Test") == []


def test_invalid_or_missing_inheritance_never_fabricates_a_machine(tmp_path):
    write_profile(tmp_path, "Test", "cycle_a", inherits="cycle_b", instantiation="true")
    write_profile(tmp_path, "Test", "cycle_b", inherits="cycle_a", instantiation="false")
    write_profile(tmp_path, "Test", "missing", inherits="does_not_exist", instantiation="true")
    write_profile(tmp_path, "Test", "nonfinite", instantiation="true", printable_area=["0x0", "nanx220"],
                  printable_height="200", nozzle_diameter=["0.4"])
    assert OrcaProfileManager(str(tmp_path)).get_printers_for_brand("Test") == []


@pytest.mark.parametrize("relative", [".vendor/OrcaSlicer/resources/profiles", "orca_runtime/resources/profiles"])
def test_frozen_bundle_raw_catalogue_precedes_installed_orca(tmp_path, monkeypatch, relative):
    root = tmp_path / relative
    write_profile(root, "OfflineBrand", "Offline Printer", instantiation="true", printable_area=["0x0", "200x200"],
                  printable_height="250", nozzle_diameter=["0.4"])
    monkeypatch.setattr(profile_manager.sys, "frozen", True, raising=False)
    monkeypatch.setattr(profile_manager.sys, "_MEIPASS", str(tmp_path), raising=False)
    manager = OrcaProfileManager()
    assert Path(manager.profiles_root) == root
    assert manager.get_supported_brands() == ["OfflineBrand"]
    assert manager.get_printers_for_brand("OfflineBrand")[0]["name"] == "Offline Printer"


def test_complete_official_catalogue_resolves_every_instantiable_machine():
    manager = OrcaProfileManager(str(SOURCE))
    expected = {}
    for path in SOURCE.glob("*/machine/**/*.json"):
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if data.get("type") == "machine" and str(data.get("instantiation")).lower() == "true":
            expected.setdefault(path.relative_to(SOURCE).parts[0], set()).add(data["name"])
    assert len(expected) > 20
    actual_count = 0
    for brand, names in expected.items():
        profiles = manager.get_printers_for_brand(brand)
        assert {profile["name"] for profile in profiles} == names, brand
        assert len(profiles) == len(names), brand
        assert len({profile["id"] for profile in profiles}) == len(names), brand
        for profile in profiles:
            assert all(math.isfinite(profile[key]) and profile[key] > 0 for key in
                       ("bed_x", "bed_y", "bed_z", "nozzle_diameter")), profile["name"]
            own = json.loads(Path(profile["file_path"]).read_text(encoding="utf-8-sig"))
            assert own["name"] == profile["name"]
            assert str(own["instantiation"]).lower() == "true"
        actual_count += len(profiles)
    assert actual_count == sum(map(len, expected.values()))


def test_generic_filaments_are_real_instantiable_system_presets_with_actual_values():
    manager = OrcaProfileManager(str(SOURCE))
    profiles = manager.get_filaments()
    expected = []
    for path in (SOURCE / "OrcaFilamentLibrary" / "filament").glob("Generic* @System.json"):
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if data.get("type") == "filament" and str(data.get("instantiation")).lower() == "true":
            expected.append(data["name"])
    assert {profile["name"] for profile in profiles} == set(expected)
    assert len(profiles) == len(expected)
    assert len({profile["id"] for profile in profiles}) == len(expected)
    pla = next(profile for profile in profiles if profile["name"] == "Generic PLA @System")
    assert (pla["nozzle_temp"], pla["nozzle_temp_initial"], pla["bed_temp"], pla["bed_temp_initial"]) == (220, 220, 55, 55)
    assert pla["density"] == 1.24
    assert pla["flow_ratio"] == 0.98
    assert pla["fan_min"] == 100
    for profile in profiles:
        own = json.loads(Path(profile["file_path"]).read_text(encoding="utf-8-sig"))
        assert profile["name"] == own["name"]
        assert profile["id"] == own["setting_id"]
        assert all(math.isfinite(profile[key]) for key in
                   ("nozzle_temp", "nozzle_temp_initial", "bed_temp", "bed_temp_initial", "density", "flow_ratio", "fan_min", "fan_max"))
    assert not any(profile["name"] in ("eSUN PLA+", "Polymaker PolyTerra PLA", "Overture PETG") for profile in profiles)


def test_processes_are_the_actual_custom_marlin_family_with_resolved_parameters():
    manager = OrcaProfileManager(str(SOURCE))
    profiles = manager.get_process_presets()
    paths = list((SOURCE / "Custom" / "process").glob("* @MyMarlin.json"))
    assert {profile["name"] for profile in profiles} == {json.loads(path.read_text())["name"] for path in paths}
    assert len({profile["id"] for profile in profiles}) == len(paths)
    standard = next(profile for profile in profiles if profile["name"] == "0.20mm Standard @MyMarlin")
    assert standard["layer_height"] == 0.2
    assert standard["initial_layer"] == 0.2
    assert standard["speed_outer"] == 60
    assert standard["speed_inner"] == 80
    assert standard["infill_speed"] == 80
    for profile in profiles:
        own = json.loads(Path(profile["file_path"]).read_text(encoding="utf-8-sig"))
        assert profile["id"] == own["setting_id"]
        assert own["instantiation"] == "true"
        assert all(math.isfinite(profile[key]) and profile[key] > 0 for key in
                   ("layer_height", "initial_layer", "speed_outer", "speed_inner", "infill_speed"))


def test_absent_catalogue_never_fabricates_filament_or_process_presets(tmp_path):
    manager = OrcaProfileManager(str(tmp_path))
    assert manager.get_supported_brands() == []
    assert manager.get_printers_for_brand("Prusa") == []
    assert manager.get_filaments() == []
    assert manager.get_process_presets() == []


def test_asset_only_runtime_is_not_mistaken_for_a_source_catalogue(tmp_path):
    assets = tmp_path / "Prusa"
    assets.mkdir()
    (assets / "mk3_bed.stl").write_text("solid bed\nendsolid\n")
    (tmp_path / "Prusa.json.cache").write_bytes(b"binary-cache")
    assert not OrcaProfileManager._has_machine_sources(str(tmp_path))


def test_declared_parent_name_can_differ_from_the_upstream_filename(tmp_path):
    write_profile(tmp_path, "Test", "different_file_stem", instantiation="false", printable_area=["0x0", "210x190"],
                  printable_height="220", nozzle_diameter=["0.4"])
    parent = tmp_path / "Test" / "machine" / "different_file_stem.json"
    data = json.loads(parent.read_text())
    data["name"] = "declared_parent_name"
    parent.write_text(json.dumps(data))
    write_profile(tmp_path, "Test", "child", inherits="declared_parent_name", instantiation="true")
    profile = OrcaProfileManager(str(tmp_path)).get_printers_for_brand("Test")[0]
    assert (profile["bed_x"], profile["bed_y"], profile["bed_z"]) == (210, 190, 220)
