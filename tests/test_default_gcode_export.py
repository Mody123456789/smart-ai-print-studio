"""Ordinary UI downloads request metadata while raw source stays available."""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.api import server


FIXTURE = Path(__file__).parent / "fixtures" / "bambu_cube.gcode"


def program(content):
    return [line for line in content.splitlines() if line.strip() and not line.lstrip().startswith(b";")]


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "UPLOAD_DIR", str(tmp_path))
    for action in ("connect", "start_print", "send_command"):
        monkeypatch.setattr(server.comm, action, lambda *a, **k: pytest.fail("Export touched a printer"))
    (tmp_path / "ordinary.gcode").write_bytes(FIXTURE.read_bytes())
    with TestClient(server.app) as client:
        yield client, tmp_path


def test_ordinary_viewer_export_keeps_normal_filename_and_exact_printer_program(api):
    client, directory = api
    original = (directory / "ordinary.gcode").read_bytes()
    preflight = client.get("/api/files/export-info/ordinary.gcode?format=portable")
    assert preflight.status_code == 200, preflight.text
    info = preflight.json()
    assert info["success"] and info["filename"] == "ordinary.gcode"
    assert info["format"] == "portable" and info["printer_commands_preserved"]
    assert any("OrcaSlicer feature colors" in warning for warning in info["warnings"])
    exported = client.get("/api/files/download/ordinary.gcode?format=portable")
    assert exported.status_code == 200
    assert "ordinary.gcode" in exported.headers["content-disposition"]
    assert "OrcaSlicer feature colors" in exported.headers["x-smartprint-compatibility-warnings"]
    assert program(exported.content) == program(original)
    assert b"; bed_shape = 0x0,220x0,220x220,0x220" in exported.content
    assert b";TYPE:External perimeter" in exported.content
    assert client.get("/api/files/download/ordinary.gcode?format=native").content == original
    assert client.get("/api/files/download/ordinary.gcode").content == original
    assert (directory / "ordinary.gcode").read_bytes() == original


def test_unsupported_metadata_does_not_silently_download_the_wrong_representation(api):
    client, directory = api
    minimal = b"M83\nG1 X1 E1\n"
    (directory / "minimal.gcode").write_bytes(minimal)
    for route in ("/api/files/export-info/minimal.gcode?format=portable", "/api/files/download/minimal.gcode?format=portable"):
        response = client.get(route)
        assert response.status_code == 400
        assert "content-disposition" not in response.headers
        assert response.json()["detail"]
    assert client.get("/api/files/download/minimal.gcode?format=native").content == minimal


def test_ordinary_export_does_not_convert_non_gcode_archives(api):
    client, directory = api
    source = b"PK\x03\x04original project archive bytes"
    (directory / "project.3mf").write_bytes(source)
    assert client.get("/api/files/download/project.3mf").content == source
    assert client.get("/api/files/download/project.3mf?format=portable").status_code == 400
