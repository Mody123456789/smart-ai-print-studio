"""SmartPrint API contracts: real errors, isolated simulator, no native handoff."""
import asyncio
import inspect
import json
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from backend.api import server
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("SMARTPRINT_SETTINGS_PATH", str(tmp_path / "settings.json"))
    monkeypatch.setattr(server, "UPLOAD_DIR", str(tmp_path))
    communicator = MarlinCommunicator(mock_mode=True)
    monkeypatch.setattr(server, "comm", communicator)
    monkeypatch.setattr(server.ai_supervisor, "comm", communicator)
    with TestClient(server.app) as client:
        yield client, communicator, tmp_path
    communicator.disconnect()


def connect(api):
    client, comm, _ = api
    response = client.post("/api/printer/connect", json={"simulator": True})
    assert response.status_code == 200
    assert response.json()["success"]
    return client, comm


def test_usb_connect_runs_in_threadpool_and_reports_real_errors(api, monkeypatch):
    client, comm, _ = api
    assert not inspect.iscoroutinefunction(server.connect_printer)
    assert client.post("/api/printer/connect", json={"simulator": False}).status_code == 400
    def fail():
        comm.last_error = "Scripted handshake failed"
        comm.state = PrinterState.ERROR
        return False
    monkeypatch.setattr(comm, "connect", fail)
    result = client.post("/api/printer/connect", json={"port": "SCRIPTED_ONLY", "simulator": False})
    assert result.status_code == 503
    assert result.json()["success"] is False
    assert "handshake" in result.json()["error"]


def test_blocking_handshake_does_not_block_status_and_second_connect_is_rejected(api, monkeypatch):
    client, comm, _ = api
    entered = threading.Event()
    release = threading.Event()
    def slow_connect():
        comm.state = PrinterState.CONNECTING
        entered.set()
        assert release.wait(3)
        comm.last_error = "Scripted timeout"
        comm.state = PrinterState.ERROR
        return False
    monkeypatch.setattr(comm, "connect", slow_connect)
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempt = pool.submit(client.post, "/api/printer/connect", json={"simulator": True})
        try:
            assert entered.wait(2)
            status = pool.submit(client.get, "/api/status").result(timeout=1)
            assert status.status_code == 200
            assert status.json()["printer_state"] == "CONNECTING"
            assert client.post("/api/printer/connect", json={"simulator": True}).status_code == 409
        finally:
            release.set()
        assert attempt.result(timeout=2).status_code == 503


@pytest.mark.parametrize("state", [PrinterState.CONNECTING, PrinterState.PRINTING, PrinterState.PAUSED, PrinterState.CANCELLING])
def test_connect_cannot_reset_active_connection_or_job(api, monkeypatch, state):
    client, comm, _ = api
    comm.state = state
    calls = []
    disconnect = comm.disconnect
    monkeypatch.setattr(comm, "disconnect", lambda: calls.append("disconnect"))
    monkeypatch.setattr(comm, "configure", lambda **kwargs: calls.append("configure"))
    response = client.post("/api/printer/connect", json={"simulator": True})
    assert response.status_code == 409
    assert response.json()["success"] is False
    assert calls == []
    monkeypatch.setattr(comm, "disconnect", disconnect)


@pytest.mark.parametrize("path,payload", [
    ("/api/printer/command", {"command": "G28"}),
    ("/api/printer/jog", {"x": 1}),
    ("/api/printer/home", None),
    ("/api/printer/temperature", {"tool0": 200}),
    ("/api/printer/speed", {"speed": 100}),
    ("/api/printer/flow", {"flow": 100}),
    ("/api/printer/babystep", {"offset": 0.1}),
    ("/api/printer/fan", {"fan_speed": 100}),
    ("/api/printer/bed_mesh/calibrate", None),
    ("/api/printer/eeprom/save", None),
    ("/api/printer/eeprom/load", None),
    ("/api/printer/pid_autotune", {"heater": "hotend", "target_temp": 210}),
    ("/api/printer/filament/load", None),
    ("/api/printer/filament/unload", None),
])
def test_disconnected_controls_cannot_report_success(api, path, payload):
    client, comm, _ = api
    assert client.post(path, json=payload).status_code == 409
    assert not comm._priority_queue


def test_jog_is_one_validated_fifo_batch_and_queue_rejection_is_visible(api, monkeypatch):
    client, comm = connect(api)
    batches = []
    monkeypatch.setattr(comm, "send_commands", lambda commands, priority=True: batches.append(commands) or True)
    response = client.post("/api/printer/jog", json={"x": 2, "z": 1, "speed": 1200})
    assert response.status_code == 200
    assert response.json()["status"] == "queued"
    assert batches == [["G91", "G1 X2.0 Z1.0 F1200.0", "G90"]]
    monkeypatch.setattr(comm, "send_commands", lambda *args, **kwargs: False)
    assert client.post("/api/printer/jog", json={"x": 1}).status_code == 409
    assert client.post("/api/printer/command", json={"command": "M105"}).status_code == 409


@pytest.mark.parametrize("amount", [5, -5])
def test_manual_extrusion_requires_hot_idle_printer(api, monkeypatch, amount):
    client, comm = connect(api)
    batches = []
    monkeypatch.setattr(comm, "send_commands", lambda commands, priority=True: batches.append(commands) or True)
    comm.temperatures["tool0"]["actual"] = 25
    assert client.post("/api/printer/jog", json={"e": amount, "speed": 300}).status_code == 409
    assert batches == []
    comm.temperatures["tool0"]["actual"] = 210
    response = client.post("/api/printer/jog", json={"e": amount, "speed": 300})
    assert response.status_code == 200
    assert batches == [["G91", f"G1 E{float(amount)} F300.0", "G90"]]
    comm.state = PrinterState.PRINTING
    assert client.post("/api/printer/jog", json={"e": amount, "speed": 300}).status_code == 409


def test_filament_change_is_one_idle_firmware_command(api, monkeypatch):
    client, comm = connect(api)
    batches = []
    monkeypatch.setattr(comm, "send_commands", lambda commands, priority=True: batches.append(commands) or True)
    comm.temperatures["tool0"]["actual"] = 25
    assert client.post("/api/printer/filament/change").status_code == 409
    assert batches == []
    comm.temperatures["tool0"]["actual"] = 210
    assert client.post("/api/printer/filament/change").status_code == 200
    assert batches == [["M600"]]
    comm.state = PrinterState.PRINTING
    assert client.post("/api/printer/filament/change").status_code == 409
    assert batches == [["M600"]]


@pytest.mark.parametrize("payload", [{"tool0": 300.01}, {"tool0": -1}, {"bed": 130.01}, {"bed": -1}])
def test_temperature_limits_reject_invalid_targets_without_queueing(api, monkeypatch, payload):
    client, comm = connect(api)
    batches = []
    monkeypatch.setattr(comm, "send_commands", lambda commands, priority=True: batches.append(commands) or True)
    assert client.post("/api/printer/temperature", json=payload).status_code == 422
    assert batches == []


def test_temperature_targets_are_nonblocking_and_accept_decimals(api, monkeypatch):
    client, comm = connect(api)
    batches = []
    monkeypatch.setattr(comm, "send_commands", lambda commands, priority=True: batches.append(commands) or True)
    result = client.post("/api/printer/temperature", json={"tool0": 200.5, "bed": 60.25})
    assert result.status_code == 200
    assert result.json()["status"] == "queued"
    assert batches == [["M104 S200.5", "M140 S60.25"]]


@pytest.mark.parametrize("state", [PrinterState.PRINTING, PrinterState.PAUSED, PrinterState.CANCELLING])
def test_home_and_jog_are_not_allowed_inside_active_job(api, state):
    client, comm = connect(api)
    comm.state = state
    assert client.post("/api/printer/home").status_code == 409
    assert client.post("/api/printer/jog", json={"x": 2}).status_code == 409


@pytest.mark.parametrize("path,body", [
    ("/api/printer/command", '{"command":"G28\\nM112"}'),
    ("/api/printer/command", '{"command":"M110N0"}'),
    ("/api/printer/command", '{"command":"M0110 N0"}'),
    ("/api/printer/jog", '{"x":NaN}'),
    ("/api/printer/jog", '{"x":1,"speed":0}'),
    ("/api/printer/temperature", '{"tool0":Infinity}'),
    ("/api/printer/babystep", '{"offset":NaN}'),
    ("/api/printer/pid_autotune", '{"heater":"other","target_temp":200}'),
])
def test_invalid_control_input_is_rejected_before_queue(api, path, body):
    client, comm = connect(api)
    assert client.post(path, content=body, headers={"content-type": "application/json"}).status_code in (400, 422)
    assert not comm._priority_queue


def test_home_axes_cannot_inject_a_second_command(api):
    client, comm = connect(api)
    assert client.post("/api/printer/home", params={"axes": "X\nM112"}).status_code == 400
    assert not comm._priority_queue


@pytest.mark.parametrize("name,data", [
    ("mesh.stl", b"solid bad\nendsolid\n"),
    ("empty.gcode", b"; only a comment\n"),
    ("binary.gcode", b"G1 X2\x00\n"),
    ("encoding.gcode", b"\xff\xfeG1 X2\n"),
    ("text.gcode", b"this is not gcode\n"),
    ("reset.gcode", b"M110N0\nG1 X1\n"),
])
def test_non_gcode_and_invalid_files_never_start_a_print(api, name, data):
    client, comm = connect(api)
    (api[2] / name).write_bytes(data)
    assert client.post(f"/api/files/print/{name}").status_code == 400
    assert comm.state == PrinterState.OPERATIONAL
    assert not comm._job_lines


def test_print_accepts_bom_and_streams_only_gcode(api, monkeypatch):
    client, comm = connect(api)
    (api[2] / "bom.gcode").write_bytes(b"\xef\xbb\xbf; generated\nG28\nG1 X5 ; move\n")
    captured = []
    monkeypatch.setattr(comm, "start_print", lambda name, lines: captured.append((name, lines)) or True)
    response = client.post("/api/files/print/bom.gcode")
    assert response.status_code == 200
    assert captured == [("bom.gcode", ["G28", "G1 X5"])]
    assert response.json()["lines"] == 2


def test_rejected_pause_resume_cancel_and_live_control_race_are_errors(api, monkeypatch):
    client, comm = connect(api)
    for action in ["pause", "resume", "cancel"]:
        assert client.post(f"/api/printer/{action}").status_code == 409
    def reject(_):
        raise RuntimeError("USB connection lost")
    monkeypatch.setattr(comm, "set_fan_speed", reject)
    response = client.post("/api/printer/fan", json={"fan_speed": 100})
    assert response.status_code == 409
    assert "USB" in response.json()["detail"]


def test_cancel_response_and_emergency_stop_remain_available_during_shutdown(api, monkeypatch):
    client, comm = connect(api)
    def cancel():
        comm.state = PrinterState.CANCELLING
        return True
    monkeypatch.setattr(comm, "cancel_print", cancel)
    response = client.post("/api/printer/cancel")
    assert response.status_code == 200
    assert response.json()["status"] == "cancelling"
    assert response.json()["state"] == "CANCELLING"
    response = client.post("/api/printer/emergency_stop")
    assert response.status_code == 200
    assert response.json()["status"] == "emergency_stop_sent"
    assert comm.state == PrinterState.ERROR


def test_legacy_uploads_preserve_existing_files_and_never_fake_print_success(api):
    client, comm, root = api
    (root / "same.gcode").write_text("G1 X1\n")
    response = client.post("/api/files/local", files={"file": ("same.gcode", b"G1 X2\n")})
    assert response.status_code == 200
    uploaded = response.json()["files"]["local"]["name"]
    assert uploaded != "same.gcode"
    assert (root / "same.gcode").read_text() == "G1 X1\n"
    response = client.post("/api/files/local", data={"print": "true"}, files={"file": ("job.gcode", b"G1 X3\n")})
    assert response.status_code == 409


@pytest.mark.parametrize("name", ["CON.gcode", "COM3.gcode", "job?.gcode", "job.gcode."])
def test_invalid_windows_filenames_are_rejected_before_file_io(api, name):
    client, _, root = api
    before = set(root.iterdir())
    response = client.post("/api/files/upload", files={"file": (name, b"G1 X1\n")})
    assert response.status_code == 400
    assert set(root.iterdir()) == before


def test_raw_control_character_in_filename_is_rejected():
    # HTTP clients percent-escape newlines in multipart filenames before upload.
    with pytest.raises(server.HTTPException) as rejected:
        server._valid_filename("bad\nname.gcode")
    assert rejected.value.status_code == 400


def test_uppercase_gcode_remains_printable_in_file_catalog(api):
    client, comm, root = api
    (root / "part.GCODE").write_text("G1 X1\n")
    files = client.get("/api/files").json()["files"]
    assert next(entry for entry in files if entry["name"] == "part.GCODE")["type"] == "gcode"


def test_legacy_job_and_port_discovery_use_actual_state(api, monkeypatch):
    client, comm, _ = api
    monkeypatch.setattr("serial.tools.list_ports.comports", lambda: [])
    payload = client.get("/api/connection").json()
    assert payload["current"]["port"] is None
    assert payload["options"]["ports"] == []
    assert client.post("/api/job", json={"command": "pause"}).status_code == 409
    assert client.post("/api/job", json={"command": "nonsense"}).status_code == 400


def test_gui_handoff_is_disabled_and_native_router_is_not_mounted(api):
    client, _, _ = api
    assert client.post("/api/slicer/launch_native_orca").status_code == 410
    assert not any(getattr(route, "path", "") == "/api/app/native" for route in server.app.routes)


def test_websocket_cursor_advances_only_after_entries_actually_sent(api, monkeypatch):
    _, comm, _ = api
    queries = []
    def logs(since_seq=0, limit=500, **kwargs):
        queries.append((since_seq, limit))
        entries = [{"seq": i} for i in range(since_seq + 1, 451)]
        return {"logs": entries if limit == 0 else entries[-limit:], "last_seq": 450,
                "errors": [], "stats": {"last_seq": 450}}
    monkeypatch.setattr(comm, "get_serial_stats", lambda: {"last_seq": 0})
    monkeypatch.setattr(comm, "get_serial_logs", logs)
    frames = []
    class Socket:
        async def accept(self):
            pass
        async def send_text(self, message):
            frames.append(json.loads(message))
            if len(frames) == 3:
                raise server.WebSocketDisconnect()
    asyncio.run(server.websocket_telemetry(Socket()))
    assert [[entry["seq"] for entry in frame["serial"]["logs"]] for frame in frames] == [
        list(range(1, 201)), list(range(201, 401)), list(range(401, 451))]
    assert [query[0] for query in queries] == [0, 200, 400]

