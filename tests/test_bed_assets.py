"""Real Orca plate selection and branding must not invent a printer match."""
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from backend.slicer.bed_assets import resolve_bed_assets, rebranded_bed_texture
from backend.slicer.profile_manager import OrcaProfileManager


ROOT = Path(__file__).resolve().parents[1] / ".vendor" / "OrcaSlicer" / "resources" / "profiles"


@pytest.fixture(scope="module")
def manager():
    return OrcaProfileManager(str(ROOT))


def test_exact_official_profile_uses_its_declared_plate(manager):
    asset = resolve_bed_assets(manager, "Prusa", "Prusa CORE One L 0.4 nozzle", 300, 300)
    assert asset["available"] is True
    assert asset["model_url"].endswith("/Prusa/coreonel_bed.stl")
    assert asset["original_texture_url"].endswith("/Prusa/coreonel.svg")
    assert asset["bed_size"] == [300, 300]
    assert asset["model_offset_z"] == pytest.approx(-0.45)
    assert asset["model_offset_xy"] == [150, 150]


@pytest.mark.parametrize("brand,printer", [(None, None), ("Custom", "SmartPrint Marlin"),
                                         ("Prusa", "Prusa unknown XL custom")])
def test_unknown_or_custom_machine_has_no_arbitrary_prusa_asset(manager, brand, printer):
    asset = resolve_bed_assets(manager, brand, printer, 250, 210)
    assert asset["source"] == "custom"
    assert asset["available"] is False
    assert asset["model_url"] is None
    assert asset["texture_url"] is None
    assert asset["bed_size"] == [250, 210]


def test_changed_build_area_uses_custom_plate_instead_of_stretching_asset(manager):
    asset = resolve_bed_assets(manager, "Prusa", "Prusa MK3S 0.4 nozzle", 220, 220)
    assert asset["available"] is False
    assert asset["model_url"] is None
    assert asset["bed_size"] == [220, 220]
    assert "footprint" in asset["reason"].lower()


def test_other_vendor_selection_follows_exact_model_not_brand_heuristic(manager):
    asset = resolve_bed_assets(manager, "Creality", "Creality Ender-3 V2 0.4 nozzle", 220, 220)
    assert asset["model_url"].endswith("/Creality/creality_ender3v2_buildplate_model.stl")
    assert asset["texture_url"].startswith("/api/slicer/bed_texture?")


def test_rebranding_preserves_svg_size_and_border_without_mutating_original(manager):
    path = ROOT / "Prusa" / "mini.svg"
    original = path.read_bytes()
    svg = rebranded_bed_texture(manager, "Prusa", "Prusa MINI 0.4 nozzle", 180, 180)
    result = ET.fromstring(svg)
    source = ET.fromstring(original)
    ns = {"s": "http://www.w3.org/2000/svg"}
    assert result.attrib["viewBox"] == source.attrib["viewBox"]
    assert source.find("s:rect", ns).attrib in [node.attrib for node in result.findall("s:rect", ns)]
    assert result.find("s:g[@id='smartprint-brand']", ns) is not None
    assert "SmartPrint" in "".join(result.itertext())
    # The original paths are manufacturer lettering; retain the actual border.
    assert result.findall("s:path", ns) == []
    assert sha256(path.read_bytes()).hexdigest() == sha256(original).hexdigest()


def test_custom_profile_has_no_branded_official_texture(manager):
    with pytest.raises(FileNotFoundError):
        rebranded_bed_texture(manager, "Custom", "My Printer", 190, 190)


def test_nozzle_variants_share_only_their_declared_machine_model(manager):
    small = resolve_bed_assets(manager, "Prusa", "Prusa MK3S 0.25 nozzle", 250, 210)
    large = resolve_bed_assets(manager, "Prusa", "Prusa MK3S 0.6 nozzle", 250, 210)
    assert small["available"] and large["available"]
    assert small["model_url"] == large["model_url"] == "/orca-profiles/Prusa/mk3_bed.stl"


def test_bambu_corner_origin_follows_orca_bbl_filename_exception(manager):
    asset = resolve_bed_assets(manager, "Bambu Lab", "Bambu Lab X1 Carbon 0.4 nozzle", 256, 256)
    assert asset["available"] is True
    assert asset["model_url"] == "/orca-profiles/BBL/bbl-3dp-X1.stl"
    assert asset["model_offset_xy"] == [0, 0]
