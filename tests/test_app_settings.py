"""
Tests for persistent app_settings, real-data-only defaults, serial port discovery,
connection reconfiguration, camera/AI settings persistence, and no-camera status frames.
"""
import importlib
import json
import os
import sys
import time
from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.config.app_settings import DEFAULT_SETTINGS, get_settings, update_settings
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
from backend.ai.supervisor import AISupervisor
from backend.api import server


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path, monkeypatch):
    settings_file = tmp_path / "settings.json"
    monkeypatch.setenv("SMARTPRINT_SETTINGS_PATH", str(settings_file))
    server.comm.disconnect()
    server.comm.configure(port=None, baudrate=115200, mock_mode=False)
    server.ai_supervisor.enabled = True
    server.ai_supervisor.switch_camera(0)
    yield settings_file
    server.comm.disconnect()
    server.comm.configure(port=None, baudrate=115200, mock_mode=False)


def test_app_settings_defaults(isolated_settings):
    client = TestClient(server.app)
    res = client.get("/api/app/settings")
    assert res.status_code == 200
    data = res.json()
    assert data == DEFAULT_SETTINGS
    assert data["setup_completed"] is False
    assert data["tutorial_completed"] is False
    assert data["printer"]["connection"] == "serial"
    assert data["printer"]["port"] is None
    assert data["printer"]["baudrate"] == 115200
    assert data["printer"]["auto_connect"] is True
    assert data["printer"]["bed_x"] == 250
    assert data["printer"]["bed_y"] == 210
    assert data["printer"]["bed_z"] == 210
    assert data["printer"]["nozzle_diameter"] == 0.4
    assert data["camera"] == {"id": 0}
    assert data["ai"] == {"enabled": True}


def test_app_settings_put_deep_merge_and_persistence(isolated_settings):
    client = TestClient(server.app)

    patch = {
        "setup_completed": True,
        "printer": {
            "brand": "Creality",
            "model": "Ender-3 V2",
            "bed_x": 220,
            "bed_y": 220,
            "bed_z": 250,
            "baudrate": 250000,
        },
    }
    res = client.put("/api/app/settings", json=patch)
    assert res.status_code == 200
    updated = res.json()

    # Merged fields updated
    assert updated["setup_completed"] is True
    assert updated["printer"]["brand"] == "Creality"
    assert updated["printer"]["model"] == "Ender-3 V2"
    assert updated["printer"]["bed_x"] == 220
    assert updated["printer"]["baudrate"] == 250000
    # Unspecified nested fields preserved
    assert updated["tutorial_completed"] is False
    assert updated["printer"]["connection"] == "serial"
    assert updated["printer"]["auto_connect"] is True
    assert updated["printer"]["nozzle_diameter"] == 0.4
    assert updated["camera"] == {"id": 0}
    assert updated["ai"] == {"enabled": True}

    # Persisted on disk at SMARTPRINT_SETTINGS_PATH
    assert isolated_settings.exists()
    disk_data = json.loads(isolated_settings.read_text(encoding="utf-8"))
    assert disk_data == updated
    assert get_settings() == updated

    # Validation rejects invalid baudrate / connection
    bad_baud = client.put("/api/app/settings", json={"printer": {"baudrate": 12345}})
    assert bad_baud.status_code == 400
    bad_conn = client.put("/api/app/settings", json={"printer": {"connection": "bluetooth"}})
    assert bad_conn.status_code == 400


def test_serial_ports_shape_and_fallback(monkeypatch):
    client = TestClient(server.app)

    fake_ports = [
        SimpleNamespace(device="COM3", description="USB-SERIAL CH340", hwid="USB VID:PID=1A86:7523"),
    ]
    monkeypatch.setattr("serial.tools.list_ports.comports", lambda: fake_ports)
    res = client.get("/api/serial/ports")
    assert res.status_code == 200
    assert res.json() == {
        "ports": [
            {
                "device": "COM3",
                "description": "USB-SERIAL CH340",
                "hwid": "USB VID:PID=1A86:7523",
            }
        ]
    }

    # If pyserial enumeration fails, returns empty list and never 500
    def _boom():
        raise RuntimeError("pyserial failure")

    monkeypatch.setattr("serial.tools.list_ports.comports", _boom)
    res2 = client.get("/api/serial/ports")
    assert res2.status_code == 200
    assert res2.json() == {"ports": []}


def test_default_comm_is_not_mock_and_has_no_fabricated_data():
    fresh_comm = MarlinCommunicator()
    assert fresh_comm.mock_mode is False
    assert fresh_comm.bed_mesh == []
    assert fresh_comm.temperatures == {
        "tool0": {"actual": 0.0, "target": 0.0},
        "bed": {"actual": 0.0, "target": 0.0},
    }
    assert fresh_comm.position == {"x": 0.0, "y": 0.0, "z": 0.0, "e": 0.0}

    # Verify server module initializes comm with mock_mode=False before any connect
    reloaded = importlib.reload(server)
    try:
        assert reloaded.comm.mock_mode is False
        assert reloaded.comm.state == PrinterState.CLOSED
        assert reloaded.comm.bed_mesh == []
    finally:
        reloaded.comm.disconnect()
        reloaded.comm.configure(port=None, baudrate=115200, mock_mode=False)


def test_connect_without_port_returns_error_json():
    client = TestClient(server.app)

    # Empty body uses saved settings (default serial + port=None)
    res = client.post("/api/printer/connect")
    assert res.status_code == 400
    data = res.json()
    assert data["success"] is False
    assert data["error"] == "No serial port selected"
    assert data["simulator"] is False

    # Non-existent serial port returns real error from serial exception
    res_bad = client.post(
        "/api/printer/connect",
        json={"port": "NONEXISTENT_SMARTPRINT_COM999", "baudrate": 115200, "simulator": False},
    )
    assert res_bad.status_code == 503
    bad_data = res_bad.json()
    assert bad_data["success"] is False
    assert bad_data["simulator"] is False
    assert isinstance(bad_data["error"], str) and len(bad_data["error"]) > 0


def test_connect_simulator_and_status_payloads():
    client = TestClient(server.app)

    # Before connect: status and printer report simulator=False, port=None, bed_mesh=[]
    pre_status = client.get("/api/status").json()
    assert pre_status["simulator"] is False
    assert pre_status["port"] is None
    assert pre_status["bed_mesh"] == []

    # Connect in simulator mode
    res = client.post("/api/printer/connect", json={"simulator": True})
    assert res.status_code == 200
    conn = res.json()
    assert conn["success"] is True
    assert conn["simulator"] is True
    assert conn["state"] == "OPERATIONAL"
    assert conn["error"] is None

    # Persisted connection mode as simulator
    assert get_settings()["printer"]["connection"] == "simulator"

    # /api/status has simulator & port
    status_data = client.get("/api/status").json()
    assert "simulator" in status_data
    assert status_data["simulator"] is True
    assert "port" in status_data
    assert len(status_data["bed_mesh"]) == 5

    # /api/printer has simulator & port
    printer_data = client.get("/api/printer").json()
    assert printer_data["simulator"] is True
    assert "port" in printer_data

    # /ws printer payload has simulator & port
    with client.websocket_connect("/ws") as ws:
        ws_msg = ws.receive_json()
        assert ws_msg["printer"]["simulator"] is True
        assert "port" in ws_msg["printer"]

    # Reconnect with empty body now honors saved simulator setting
    client.post("/api/printer/disconnect")
    reconn = client.post("/api/printer/connect").json()
    assert reconn["success"] is True
    assert reconn["simulator"] is True


@pytest.mark.parametrize("dimension", ["bed_x", "bed_y", "bed_z", "nozzle_diameter"])
@pytest.mark.parametrize("invalid", [float("nan"), float("inf"), float("-inf")])
def test_invalid_nonfinite_printer_geometry_is_not_persisted(dimension, invalid, isolated_settings):
    client = TestClient(server.app)
    original = get_settings()
    response = client.put("/api/app/settings", content=json.dumps({"printer": {dimension: invalid}}),
                          headers={"Content-Type": "application/json"})
    assert response.status_code == 400
    assert "finite positive" in response.json()["detail"]
    assert get_settings() == original


def test_camera_and_ai_toggle_persist_and_octoprint_stream_url():
    client = TestClient(server.app)

    res_cam = client.post("/api/ai/camera/switch?camera_id=2")
    assert res_cam.status_code == 200
    assert res_cam.json()["active_camera"] == 2
    assert get_settings()["camera"]["id"] == 2

    res_ai = client.post("/api/ai/toggle?enabled=false")
    assert res_ai.status_code == 200
    assert res_ai.json()["enabled"] is False
    assert get_settings()["ai"]["enabled"] is False

    octo = client.get("/api/settings").json()
    assert octo["webcam"]["streamUrl"] == "/api/ai/stream"


def test_supervisor_no_camera_reports_zero_risk_and_status_frame(monkeypatch):
    sup = AISupervisor(camera_source=7)
    monkeypatch.setattr(sup, "_open_capture", lambda: None)
    sup.stream_clients_count = 1
    sup.raw_risk = 0.9
    sup.smoothed_risk = 0.8
    sup.current_detections = [{"label": "spaghetti", "confidence": 0.9, "box": [0, 0, 10, 10]}]

    sup.start()
    try:
        seq, jpeg = sup.wait_for_new_frame(-1, timeout=2.0)
        assert seq > 0
        assert jpeg is not None and len(jpeg) > 500
        assert sup.raw_risk == 0.0
        assert sup.smoothed_risk == 0.0
        assert sup.current_detections == []
    finally:
        sup.stop()
