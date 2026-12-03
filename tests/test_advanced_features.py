"""
Test Suite for Advanced Slicer, Design Failure Analyzer & Expanded Marlin Controls
Verifies:
1. Design failure geometry analysis (overhangs, footprint, tipping risk).
2. Advanced Bambu/Orca parameter slicing (gyroid, walls, cooling, layer metadata).
3. Live machine controls: Speed (M220), Flow (M221), Babystepping (M290), Fans (M106), Bed Mesh (G29).
4. REST API endpoints for all advanced functions.
"""
import os
import sys
import tempfile
import pytest
from fastapi.testclient import TestClient

if "SMARTPRINT_SETTINGS_PATH" not in os.environ:
    os.environ["SMARTPRINT_SETTINGS_PATH"] = os.path.join(
        tempfile.mkdtemp(prefix="smartprint_adv_test_"), "settings.json"
    )

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
from backend.slicer.advanced_slicer import AdvancedSlicer, FullSlicerConfig, DesignFailureAnalyzer
from backend.api.server import app, comm

client = TestClient(app)


@pytest.fixture(autouse=True, scope="module")
def _reset_comm_after_module():
    yield
    comm.disconnect()
    comm.configure(port=None, baudrate=115200, mock_mode=False)


def test_design_failure_analyzer():
    cube_path = os.path.join(ROOT_DIR, "tests", "fixtures", "cube.stl")
    assert os.path.exists(cube_path)

    analysis = DesignFailureAnalyzer.analyze_stl(cube_path)
    print(f"\nDesign Analysis: {analysis}")
    assert analysis["dimensions"]["width"] == 10.0
    assert analysis["dimensions"]["height"] == 10.0
    assert analysis["printability_score"] >= 70
    assert "detected_risks" in analysis
    assert "bed_contact_area_mm2" in analysis


def test_advanced_slicer_with_full_bambu_config():
    cube_path = os.path.join(ROOT_DIR, "tests", "fixtures", "cube.stl")
    output_gcode = os.path.join(ROOT_DIR, "tests", "fixtures", "bambu_cube.gcode")

    cfg = FullSlicerConfig(
        layer_height=0.16,
        infill_pattern="gyroid",
        infill_density=25,
        wall_loops=4,
        speed_outer_wall=40.0,
        speed_infill=90.0,
        brim_type="outer_only",
        brim_width=4.0,
        fan_speed_max=255,
    )

    slicer = AdvancedSlicer(config=cfg)
    res = slicer.generate_gcode(cube_path, output_gcode, config=cfg)
    
    print(f"\nAdvanced Slicing Result: {res['filename']} ({res['total_layers']} layers)")
    assert res["success"] is True
    assert os.path.exists(output_gcode)
    assert res["total_layers"] > 0
    assert len(res["layers_metadata"]) == res["total_layers"]

    with open(output_gcode, "r", encoding="utf-8") as f:
        content = f.read()

    assert "OrcaSlicer" in content
    assert ";TYPE:Outer wall" in content
    assert ";TYPE:Inner wall" in content
    assert ";TYPE:Brim" in content
    assert "M140 S" in content
    assert "M104 S" in content
    assert "M84" in content


def test_marlin_advanced_controls():
    comm = MarlinCommunicator(mock_mode=True)
    assert comm.connect() is True

    # 1. Speed factor (M220)
    assert comm.set_speed_factor(125) == 125
    assert comm.speed_factor == 125

    # 2. Flow factor (M221)
    assert comm.set_flow_factor(105) == 105
    assert comm.flow_factor == 105

    # 3. Babystepping Z (M290)
    assert comm.set_babystep_z(0.02) == 0.02
    assert comm.set_babystep_z(-0.04) == -0.02

    # 4. Cooling Fan (M106/M107)
    assert comm.set_fan_speed(200) == 200
    assert comm.fan_speed == 200
    assert comm.set_fan_speed(0) == 0
    assert comm.fan_speed == 0

    # 5. Bed mesh & EEPROM
    comm.request_bed_mesh()
    comm.save_eeprom()
    comm.load_eeprom()
    comm.disconnect()


def test_api_advanced_endpoints():
    cube_path = os.path.join(ROOT_DIR, "tests", "fixtures", "cube.stl")
    with open(cube_path, "rb") as f:
        upload = client.post("/api/files/upload", files={"file": ("advanced_api_cube.stl", f, "application/octet-stream")})
    assert upload.status_code == 200
    uploaded_name = upload.json()["filename"]
    # Connect explicitly in simulator mode so mock bed mesh and printer telemetry are active
    conn_res = client.post("/api/printer/connect", json={"simulator": True})
    assert conn_res.status_code == 200
    assert conn_res.json()["success"] is True

    # Speed mode endpoint
    res = client.post("/api/printer/speed", json={"speed": 166})
    assert res.status_code == 200
    assert res.json()["speed_factor"] == 166

    # Flow rate endpoint
    res = client.post("/api/printer/flow", json={"flow": 98})
    assert res.status_code == 200
    assert res.json()["flow_factor"] == 98

    # Babystep Z endpoint
    res = client.post("/api/printer/babystep", json={"offset": 0.025})
    assert res.status_code == 200
    assert "z_offset" in res.json()

    # Fan endpoint
    res = client.post("/api/printer/fan", json={"fan_speed": 180})
    assert res.status_code == 200
    assert res.json()["fan_speed"] == 180

    # Bed Mesh
    res = client.get("/api/printer/bed_mesh")
    assert res.status_code == 200
    assert len(res.json()["bed_mesh"]) == 5

    # Design Analysis API
    res = client.post(f"/api/slicer/analyze?filename={uploaded_name}")
    assert res.status_code == 200
    assert "printability_score" in res.json()

    # Advanced Slicing API
    res = client.post("/api/slicer/advanced_slice", json={
        "filename": uploaded_name,
        "config": {
            "layer_height": 0.20,
            "infill_pattern": "gyroid",
            "infill_density": 15,
            "wall_loops": 2
        }
    })
    assert res.status_code == 200
    assert res.json()["success"] is True
    assert "layers_metadata" in res.json()

    # OrcaSlicer Schema API (~150 parameters catalog)
    res = client.get("/api/slicer/schema")
    assert res.status_code == 200
    schema = res.json()
    assert "groups" in schema
    assert "machine" in schema["groups"]
    assert "quality" in schema["groups"]
    assert "strength" in schema["groups"]
    assert "speed" in schema["groups"]
    assert "support" in schema["groups"]
    assert "multimaterial" in schema["groups"]

    # Editing stays inside SmartPrint; external native GUI handoff is retired.
    res = client.post("/api/slicer/launch_native_orca")
    assert res.status_code == 410

    print("\n[ADVANCED_BACKEND_VERIFIED_SUCCESS]")


if __name__ == "__main__":
    test_design_failure_analyzer()
    test_advanced_slicer_with_full_bambu_config()
    test_marlin_advanced_controls()
    test_api_advanced_endpoints()
    print("All advanced features tested and verified.")
