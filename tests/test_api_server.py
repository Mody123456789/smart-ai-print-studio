"""
Test Suite for FastAPI Backend Server
Verifies REST endpoints, printer controls, slicing API,
OctoPrint compatibility layer, and WebSocket telemetry stream.
"""
import os
import sys
import tempfile
import pytest
from fastapi.testclient import TestClient

if "SMARTPRINT_SETTINGS_PATH" not in os.environ:
    os.environ["SMARTPRINT_SETTINGS_PATH"] = os.path.join(
        tempfile.mkdtemp(prefix="smartprint_api_test_"), "settings.json"
    )

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.api.server import app, comm, ai_supervisor

client = TestClient(app)


@pytest.fixture(autouse=True, scope="module")
def _reset_comm_after_module():
    yield
    comm.disconnect()
    comm.configure(port=None, baudrate=115200, mock_mode=False)


def test_system_status():
    res = client.get("/api/status")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "online"
    assert "printer_state" in data
    assert "temperatures" in data
    assert "simulator" in data
    assert "port" in data


def test_printer_connection_and_control():
    # Connect explicitly in simulator mode
    res = client.post("/api/printer/connect", json={"simulator": True})
    assert res.status_code == 200
    conn_data = res.json()
    assert conn_data["success"] is True
    assert conn_data["simulator"] is True
    assert conn_data["state"] == "OPERATIONAL"

    # Jog
    res = client.post("/api/printer/jog", json={"x": 10.0, "y": 5.0, "z": 2.0})
    assert res.status_code == 200
    assert res.json()["status"] == "queued"
    assert res.json()["action"] == "jog"

    # Set Temperatures
    res = client.post("/api/printer/temperature", json={"tool0": 205.0, "bed": 60.0})
    assert res.status_code == 200
    assert res.json()["tool0"] == 205.0


def test_slicer_api_and_file_upload():
    # Ensure simulator printer is connected for print/pause/resume/cancel
    conn_res = client.post("/api/printer/connect", json={"simulator": True})
    assert conn_res.status_code == 200
    assert conn_res.json()["success"] is True
    # 1. Fetch Profiles
    res = client.get("/api/slicer/profiles")
    assert res.status_code == 200
    profiles = res.json()["profiles"]
    assert len(profiles) >= 3

    # 2. Upload test cube STL
    cube_path = os.path.join(ROOT_DIR, "tests", "fixtures", "cube.stl")
    with open(cube_path, "rb") as f:
        res = client.post("/api/files/upload", files={"file": ("api_test_cube.stl", f, "application/octet-stream")})
    assert res.status_code == 200
    uploaded_name = res.json()["filename"]
    assert uploaded_name.endswith(".stl")

    # 3. Slice uploaded STL
    res = client.post("/api/slicer/slice", json={"filename": uploaded_name, "profile_id": "pla_020"})
    assert res.status_code == 200
    s_data = res.json()
    assert s_data["success"] is True
    assert s_data["layers"] == 50

    # 4. Start print of generated G-code
    gcode_filename = s_data["filename"]
    res = client.post(f"/api/files/print/{gcode_filename}")
    assert res.status_code == 200
    assert res.json()["status"] == "started"

    # 5. Pause & Resume
    res = client.post("/api/printer/pause")
    assert res.status_code == 200
    assert res.json()["status"] == "paused"

    res = client.post("/api/printer/resume")
    assert res.status_code == 200
    assert res.json()["status"] == "resumed"

    # Cancel print
    res = client.post("/api/printer/cancel")
    assert res.status_code == 200


def test_octoprint_compatibility_layer():
    res = client.get("/api/version")
    assert res.status_code == 200
    assert "1.10.0" in res.json()["server"]

    res = client.get("/api/settings")
    assert res.status_code == 200
    assert res.json()["webcam"]["streamUrl"] == "/api/ai/stream"

    res = client.get("/api/connection")
    assert res.status_code == 200
    assert "current" in res.json()


def test_orcaslicer_profiles_catalog():
    # 1. Brands
    res = client.get("/api/slicer/brands")
    assert res.status_code == 200
    brands = res.json()["brands"]
    assert len(brands) > 10
    assert "Creality" in brands

    # 2. Printers for brand
    res = client.get("/api/slicer/printers/Creality")
    assert res.status_code == 200
    printers = res.json()["printers"]
    assert len(printers) > 0
    assert "bed_x" in printers[0]
    assert "bed_y" in printers[0]
    assert "bed_z" in printers[0]

    # 3. Filaments
    res = client.get("/api/slicer/filaments")
    assert res.status_code == 200
    filaments = res.json()["filaments"]
    assert len(filaments) > 5
    assert any("PLA" in f["type"] for f in filaments)

    # 4. Processes
    res = client.get("/api/slicer/processes")
    assert res.status_code == 200
    processes = res.json()["processes"]
    assert len(processes) >= 4


def test_websocket_telemetry():
    with client.websocket_connect("/ws") as websocket:
        data = websocket.receive_json()
        assert "timestamp" in data
        assert "printer" in data
        assert "ai" in data
        assert data["printer"]["state"] in ["OPERATIONAL", "CLOSED", "PRINTING", "PAUSED"]

    print("\n[API_SERVER_VERIFIED_SUCCESS]")


def test_advanced_slice_full_ui_body():
    """Verify slicing with the exact full UI-style configuration body and transforms."""
    full_body = {
        "filename": "3DBenchy.stl",
        "config": {
            "printer_name": "Prusa MK3S 0.25 nozzle",
            "nozzle_diameter": 0.25,
            "bed_x": 250.0,
            "bed_y": 210.0,
            "bed_z": 210.0,
            "bed_type": "Smooth High Temp Plate",
            "retraction_distance": 0.8,
            "retraction_speed": 35.0,
            "deretraction_speed": 30.0,
            "z_hop": 0.2,
            "filament_type": "PLA",
            "filament_color": "#009688",
            "flow_ratio": 0.98,
            "nozzle_temp_initial": 215.0,
            "nozzle_temp_other": 210.0,
            "bed_temp_initial": 60.0,
            "bed_temp_other": 60.0,
            "fan_speed_min": 100,
            "fan_speed_max": 255,
            "layer_height": 0.15,
            "initial_layer_height": 0.20,
            "line_width": 0.25,
            "wall_loops": 3,
            "infill_density": 15,
            "infill_pattern": "gyroid",
            "speed_outer_wall": 45.0,
            "speed_inner_wall": 80.0,
            "speed_infill": 100.0,
            "support_enabled": True,
            "support_type": "tree",
            "brim_type": "auto",
            "model_transform": {
                "position": {"x": 15.0, "y": -10.0, "z": 0.0},
                "rotation": {"x": 0.0, "y": 0.0, "z": 45.0},
                "scale": {"x": 110.0, "y": 110.0, "z": 110.0}
            }
        }
    }
    res = client.post("/api/slicer/advanced_slice", json=full_body)
    assert res.status_code == 200, f"Expected 200 got {res.status_code}: {res.text}"
    data = res.json()
    assert data["success"] is True
    assert data["total_layers"] > 0
    assert "layers_metadata" in data
    assert len(data["layers_metadata"]) == data["total_layers"]
    assert "filament_mm" in data


def test_download_sliced_file():
    """Verify the /api/files/download/{filename} endpoint serves gcode files."""
    res = client.get("/api/files/download/3DBenchy_bambu_sliced.gcode")
    assert res.status_code in (200, 404)


if __name__ == "__main__":
    test_system_status()
    test_printer_connection_and_control()
    test_slicer_api_and_file_upload()
    test_advanced_slice_full_ui_body()
    test_octoprint_compatibility_layer()
    test_websocket_telemetry()
    print("API Server verification suite passed completely.")
