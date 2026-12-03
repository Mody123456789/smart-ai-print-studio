"""HTTP contract for genuine plate assets and non-destructive logo replacement."""
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from fastapi.testclient import TestClient

from backend.api import server
from backend.slicer.profile_manager import OrcaProfileManager


PROFILES = Path(__file__).resolve().parents[1] / ".vendor" / "OrcaSlicer" / "resources" / "profiles"


@pytest.fixture
def client(monkeypatch):
    # These are asset-only requests. Any accidental physical transport use fails.
    def deny_serial(**_kwargs):
        raise AssertionError("Bed asset requests must not open a printer")
    monkeypatch.setattr("serial.Serial", deny_serial)
    monkeypatch.setattr(server, "orca_profiles", OrcaProfileManager(str(PROFILES)))
    return TestClient(server.app)


def test_exact_profile_asset_url_serves_the_original_native_geometry(client):
    response = client.get("/api/slicer/bed_assets", params={
        "brand": "Prusa", "printer": "Prusa CORE One L 0.4 nozzle", "bed_x": 300, "bed_y": 300,
    })
    assert response.status_code == 200
    assets = response.json()
    assert assets["available"] is True
    assert assets["source"] == "orca"
    assert assets["bed_size"] == [300, 300]
    assert assets["model_url"] == "/orca-profiles/Prusa/coreonel_bed.stl"
    native = client.get(assets["model_url"])
    assert native.status_code == 200
    assert native.content == (PROFILES / "Prusa" / "coreonel_bed.stl").read_bytes()


@pytest.mark.parametrize("params", [
    {},
    {"brand": "Custom", "printer": "SmartPrint Marlin", "bed_x": 250, "bed_y": 210},
    {"brand": "Prusa", "printer": "Prusa unknown XL custom", "bed_x": 250, "bed_y": 210},
])
def test_custom_or_unknown_profile_has_no_guessed_official_asset(client, params):
    response = client.get("/api/slicer/bed_assets", params=params)
    assert response.status_code == 200
    assets = response.json()
    assert assets["available"] is False
    assert assets["source"] == "custom"
    assert assets["model_url"] is None
    assert assets["texture_url"] is None
    if params:
        assert assets["bed_size"] == [250, 210]


def test_active_footprint_is_not_discarded_at_the_api_boundary(client):
    response = client.get("/api/slicer/bed_assets", params={
        "brand": "Prusa", "printer": "Prusa MK3S 0.4 nozzle", "bed_x": 220, "bed_y": 220,
    })
    assert response.status_code == 200
    assets = response.json()
    assert assets["available"] is False
    assert assets["model_url"] is None
    assert assets["bed_size"] == [220, 220]


def test_returned_texture_url_is_fetchable_rebranded_and_preserves_original_svg(client):
    source_path = PROFILES / "Prusa" / "mini.svg"
    original = source_path.read_bytes()
    original_digest = sha256(original).hexdigest()
    response = client.get("/api/slicer/bed_assets", params={
        "brand": "Prusa", "printer": "Prusa MINI 0.4 nozzle", "bed_x": 180, "bed_y": 180,
    })
    assert response.status_code == 200
    assets = response.json()
    assert assets["texture_url"].startswith("/api/slicer/bed_texture?")
    assert assets["original_texture_url"] == "/orca-profiles/Prusa/mini.svg"
    branded = client.get(assets["texture_url"])
    assert branded.status_code == 200
    assert branded.headers["content-type"].startswith("image/svg+xml")
    svg = ET.fromstring(branded.content)
    source_svg = ET.fromstring(original)
    ns = {"s": "http://www.w3.org/2000/svg"}
    assert svg.attrib["viewBox"] == source_svg.attrib["viewBox"]
    assert svg.find("s:g[@id='smartprint-brand']", ns) is not None
    assert "SmartPrint" in "".join(svg.itertext())
    assert source_svg.find("s:rect", ns).attrib in [node.attrib for node in svg.findall("s:rect", ns)]
    original_response = client.get(assets["original_texture_url"])
    assert original_response.status_code == 200
    assert original_response.content == original
    assert sha256(source_path.read_bytes()).hexdigest() == original_digest


def test_custom_profile_branded_texture_is_not_fabricated(client):
    response = client.get("/api/slicer/bed_texture", params={
        "brand": "Custom", "printer": "SmartPrint Marlin", "bed_x": 250, "bed_y": 210,
    })
    assert response.status_code == 404


def test_native_bambu_corner_origin_survives_route_serialization(client):
    response = client.get("/api/slicer/bed_assets", params={
        "brand": "Bambu Lab", "printer": "Bambu Lab X1 Carbon 0.4 nozzle", "bed_x": 256, "bed_y": 256,
    })
    assert response.status_code == 200
    assets = response.json()
    assert assets["available"] is True
    assert assets["model_offset_xy"] == [0, 0]
    native = client.get(assets["model_url"])
    assert native.status_code == 200
    assert native.content == (PROFILES / "BBL" / "bbl-3dp-X1.stl").read_bytes()
