"""
Unit and API Tests for Live Marlin Serial Monitor
Covers protocol error/line parsing, mock firmware M115/M119 handlers,
communicator TX/RX/latency/error tracking, and REST + WebSocket serial endpoints.
"""
import os
import sys
import time
import tempfile
import json
import logging
import pytest
from fastapi.testclient import TestClient

if "SMARTPRINT_SETTINGS_PATH" not in os.environ:
    os.environ["SMARTPRINT_SETTINGS_PATH"] = os.path.join(
        tempfile.mkdtemp(prefix="smartprint_serial_test_"), "settings.json"
    )

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.comm.protocol import MarlinProtocol
from backend.comm.mock_printer import MockMarlinPrinter
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
from backend.api.server import app, comm as server_comm


def test_protocol_parse_error_variants():
    assert MarlinProtocol.parse_error("Error: Thermal Runaway, system stopped! Heater_ID: 0") == {
        "level": "error",
        "code": "THERMAL_RUNAWAY",
        "message": "Error: Thermal Runaway, system stopped! Heater_ID: 0",
    }
    assert MarlinProtocol.parse_error("Error:MINTEMP triggered, system stopped! Heater_ID: bed")["code"] == "MINTEMP"
    assert MarlinProtocol.parse_error("Error:MAXTEMP triggered, system stopped!")["code"] == "MAXTEMP"
    assert MarlinProtocol.parse_error("Error:Heating failed, system stopped! Heater_ID: 0")["code"] == "HEATING_FAILED"
    assert MarlinProtocol.parse_error("Error:checksum mismatch, Expected Checksum 42")["code"] == "CHECKSUM_MISMATCH"
    assert (
        MarlinProtocol.parse_error("Error:Line Number is not Last Line Number+1, Last Line: 5")["code"]
        == "LINE_NUMBER_MISMATCH"
    )
    assert MarlinProtocol.parse_error("Error: Emergency Stop triggered by M112!")["code"] == "EMERGENCY_STOP"
    assert MarlinProtocol.parse_error("Error:Printer halted. kill() called!")["code"] == "EMERGENCY_STOP"
    assert MarlinProtocol.parse_error("!! STOP")["code"] == "EMERGENCY_STOP"
    assert MarlinProtocol.parse_error('echo:Unknown command: "FOO"') == {
        "level": "warning",
        "code": "UNKNOWN_COMMAND",
        "message": 'echo:Unknown command: "FOO"',
    }
    assert MarlinProtocol.parse_error("Error:SD read failure")["code"] == "FIRMWARE_ERROR"
    assert MarlinProtocol.parse_error("some prefix error: custom failure")["code"] == "FIRMWARE_ERROR"
    assert MarlinProtocol.parse_error("ok T:200.0 /200.0 B:60.0 /60.0") is None


def test_protocol_extract_line_and_gcode():
    assert MarlinProtocol.extract_line_and_gcode("N14 G1 X10 Y20*88\n") == (14, "G1 X10 Y20")
    assert MarlinProtocol.extract_line_and_gcode("N3 G28") == (3, "G28")
    assert MarlinProtocol.extract_line_and_gcode("M112\n") == (None, "M112")


def test_mock_printer_m115_and_m119():
    mock = MockMarlinPrinter()
    m115_resp = mock.process_raw_line("M115")
    assert any("FIRMWARE_NAME:Marlin 2.1.2" in line for line in m115_resp)
    assert m115_resp[-1] == "ok"

    m119_resp = mock.process_raw_line("M119")
    assert m119_resp[0] == "Reporting endstop status"
    assert "x_min: open" in m119_resp
    assert "z_min: TRIGGERED" in m119_resp
    assert m119_resp[-1] == "ok"


def test_wire_logger_retains_structured_serial_entry_without_disk_handler():
    logger = logging.getLogger("serial_wire")
    previous_level = logger.level
    records = []
    class Capture(logging.Handler):
        def emit(self, record):
            records.append(json.loads(record.getMessage()))
    handler = Capture()
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    try:
        c = MarlinCommunicator(mock_mode=True)
        entry = c._record_log("ERR", "ClearCommError failed", level="error", error_code="SERIAL_READ_ERROR")
        assert records == [entry]
        assert records[0]["direction"] == "ERR"
        assert records[0]["error_code"] == "SERIAL_READ_ERROR"
        assert records[0]["seq"] == 1
    finally:
        logger.removeHandler(handler)
        logger.setLevel(previous_level)


def test_communicator_serial_logging_and_latency():
    c = MarlinCommunicator(mock_mode=True)
    assert c.connect() is True
    try:
        for cmd in ["G28", "M114", "M115", "M119", "G1 X10 Y20"]:
            c.send_command(cmd)

        deadline = time.time() + 2.0
        while time.time() < deadline:
            stats = c.get_serial_stats()
            if stats["tx_count"] >= 5 and stats["rx_count"] >= 5:
                logs_res = c.get_serial_logs(search="M119")
                if any("z_min: TRIGGERED" in e["message"] for e in c.get_serial_logs()["logs"]):
                    break
            time.sleep(0.02)

        all_logs = c.get_serial_logs(limit=500)
        messages = [entry["message"] for entry in all_logs["logs"]]
        assert any("Connected in SIMULATOR mode" in m for m in messages)
        assert any("FIRMWARE_NAME:Marlin 2.1.2" in m for m in messages)
        assert any("z_min: TRIGGERED" in m for m in messages)

        ok_rx = [
            entry
            for entry in all_logs["logs"]
            if entry["direction"] == "RX" and entry["message"] == "ok" and entry["gcode"] in ("G28", "M115", "M119")
        ]
        assert len(ok_rx) >= 3
        assert all(entry["response_time_ms"] is not None for entry in ok_rx)

        stats = c.get_serial_stats()
        assert stats["tx_count"] >= 5
        assert stats["rx_count"] >= 5
        assert stats["bytes_tx"] > 0
        assert stats["bytes_rx"] > 0
        assert stats["baudrate"] == 115200
        assert stats["simulator"] is True
        assert isinstance(stats["queue_depth"], int) and stats["queue_depth"] >= 0
        assert isinstance(stats["sent_buffer_size"], int) and stats["sent_buffer_size"] >= 0
        assert stats["firmware_name"] == "Marlin 2.1.2 (SmartPrint Simulator)"
        assert stats["avg_response_ms"] is not None
        assert stats["p95_response_ms"] is not None
        assert stats["min_response_ms"] is not None
        assert stats["max_response_ms"] is not None
        assert len(stats["recent_latencies"]) >= 3

        # Verify direction & hide_m105 filters
        tx_only = c.get_serial_logs(direction="TX")
        assert all(e["direction"] == "TX" for e in tx_only["logs"])
        no_m105 = c.get_serial_logs(hide_m105=True)
        assert all(not (e.get("gcode") or "").upper().startswith("M105") for e in no_m105["logs"])
    finally:
        c.disconnect()


def test_communicator_error_capture_during_job_and_estop():
    c = MarlinCommunicator(mock_mode=True)
    assert c.connect() is True
    try:
        # Start a print job so job_sec is populated
        assert c.start_print("error_test.gcode", ["G28", "G1 X10 Y10", "G1 X20 Y20", "G1 X30 Y30"]) is True
        time.sleep(0.05)

        # Simulate a pending command and incoming firmware Thermal Runaway error
        c._send_raw_line("N99 M109 S210*10\n")
        c._handle_response_line("Error: Thermal Runaway, system stopped! Heater_ID: 0")

        errors = c.get_serial_logs()["errors"]
        thermal_errs = [e for e in errors if e.get("error_code") == "THERMAL_RUNAWAY"]
        assert len(thermal_errs) == 1
        err_entry = thermal_errs[0]
        assert err_entry["session_sec"] >= 0.0
        assert err_entry["job_sec"] is not None
        assert err_entry["job_sec"] >= 0.0
        assert err_entry["gcode"] == "M109 S210"

        stats = c.get_serial_stats()
        assert stats["error_count"] >= 1
        assert stats["last_error_sec"] is not None
        assert stats["last_error_job_sec"] is not None

        # Dispatch M112 emergency stop
        c.emergency_stop()
        assert c.state == PrinterState.ERROR
        errors_after = c.get_serial_logs()["errors"]
        estop_errs = [e for e in errors_after if e.get("error_code") == "EMERGENCY_STOP"]
        assert len(estop_errs) >= 1
        assert any(e.get("gcode") == "M112" for e in estop_errs)
    finally:
        c.disconnect()


def test_serial_monitor_api_and_websocket():
    client = TestClient(app)
    try:
        server_comm.disconnect()
        server_comm.clear_serial_logs()

        res = client.post("/api/printer/connect", json={"simulator": True})
        assert res.status_code == 200
        assert res.json()["success"] is True

        client.post("/api/printer/command", json={"command": "M115"})
        client.post("/api/printer/command", json={"command": "M119"})

        deadline = time.time() + 2.0
        while time.time() < deadline:
            logs_res = client.get("/api/serial/logs")
            assert logs_res.status_code == 200
            payload = logs_res.json()
            if any("z_min: TRIGGERED" in e["message"] for e in payload["logs"]):
                break
            time.sleep(0.03)

        logs_res = client.get("/api/serial/logs", params={"search": "M119"})
        assert logs_res.status_code == 200
        data = logs_res.json()
        assert len(data["logs"]) >= 1
        assert "stats" in data
        assert data["stats"]["firmware_name"] == "Marlin 2.1.2 (SmartPrint Simulator)"
        assert data["stats"]["baudrate"] == 115200
        assert data["stats"]["queue_depth"] >= 0
        assert data["stats"]["sent_buffer_size"] >= 0
        assert data["stats"]["bytes_tx"] > 0
        assert data["stats"]["bytes_rx"] > 0
        assert "errors" in data
        assert "last_seq" in data

        # Export plain text log
        exp_res = client.get("/api/serial/logs/export")
        assert exp_res.status_code == 200
        assert "smartprint_serial.log" in exp_res.headers.get("content-disposition", "")
        assert "Connected in SIMULATOR mode" in exp_res.text
        assert "z_min: TRIGGERED" in exp_res.text

        # WebSocket /ws serial payload
        with client.websocket_connect("/ws") as ws:
            frame = ws.receive_json()
            assert "printer" in frame
            assert frame["printer"]["baudrate"] == 115200
            assert frame["printer"]["firmware_name"] == "Marlin 2.1.2 (SmartPrint Simulator)"
            assert "serial" in frame
            assert "logs" in frame["serial"]
            assert "errors" in frame["serial"]
            assert "stats" in frame["serial"]
            assert frame["serial"]["stats"]["tx_count"] >= 2
            assert frame["serial"]["stats"]["bytes_tx"] > 0
            assert frame["serial"]["stats"]["bytes_rx"] > 0

        # Clear logs
        clr_res = client.post("/api/serial/logs/clear")
        assert clr_res.status_code == 200
        clr_data = clr_res.json()
        assert clr_data["status"] == "cleared"
        assert clr_data["stats"]["tx_count"] == 0
        assert clr_data["stats"]["bytes_tx"] == 0
        assert clr_data["stats"]["bytes_rx"] == 0
        assert client.get("/api/serial/logs").json()["logs"] == []
    finally:
        server_comm.disconnect()
        server_comm.configure(port=None, baudrate=115200, mock_mode=False)
