"""Replay a recorded mesh through the real serial parser, websocket and UI.

Every serial open is replaced with an in-memory transport. Browser filament
actions are intercepted, never sent to a printer. --package inspects the built
executable without launching it or accessing physical hardware.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import time
import types
from unittest.mock import patch
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
EVIDENCE = ROOT / "docs/verification/bed-mesh"
PACKAGE = ROOT / "dist/bed-mesh-update/SmartPrintStudio"


def fixture():
    return runpy.run_path(str(ROOT / "tests/test_bed_mesh.py"))


def serve(port):
    import serial
    import uvicorn
    from backend.api import server
    from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
    from backend.config.app_settings import update_settings

    update_settings({"setup_completed": True, "tutorial_completed": True,
                     "printer": {"auto_connect": False, "port": None}, "ai": {"enabled": False}})
    wire = runpy.run_path(str(ROOT / "tests/test_usb_serial_flow.py"))["ScriptedSerial"]()
    data = fixture()

    def respond(number, command):
        if command == "G29":
            wire.emit("\r\n".join(data["RECORDED_REPORT"]) + "\r\nok\r\n")
            return True
        return False

    wire.on_command = respond
    # This replacement lasts for the entire isolated server process.
    serial.Serial = lambda **kwargs: wire
    comm = MarlinCommunicator(port="RECORDED_MESH_REPLAY", mock_mode=False)
    comm.BOOT_DELAY = 0.01
    comm.TEMP_POLL_INTERVAL = 1000
    assert comm.connect()
    assert comm.send_command("G29")
    deadline = time.monotonic() + 3
    while comm.bed_mesh != data["RECORDED_MESH"] and time.monotonic() < deadline:
        time.sleep(0.01)
    assert comm.bed_mesh == data["RECORDED_MESH"]
    comm._running = False
    comm._stop_event.set()
    for worker in (comm._comm_thread, comm._temp_poll_thread):
        worker.join(timeout=2)
        assert not worker.is_alive()
    comm.temperatures["tool0"] = {"actual": 210.0, "target": 210.0}
    comm._record_log("SYS", "Recorded mesh replay only: no physical printer connected")
    server.comm = comm
    server.ai_supervisor.comm = comm

    @server.app.post("/__verification/state")
    async def replay_state(body: dict):
        if "state" in body:
            comm.state = PrinterState(body["state"])
        if "temperature" in body:
            comm.temperatures["tool0"]["actual"] = body["temperature"]
        if "busy" in body:
            comm._waiting_for_ack = bool(body["busy"])
            comm._pending_cmd_gcode = body["busy"] or None
            comm._current_gcode = body["busy"] or None
        if "target" in body:
            heater = body.get("heater", "tool0")
            value = float(body["target"])
            if body.get("report_target", True):
                comm.temperatures[heater]["target"] = value
            if body.get("ack"):
                comm._waiting_for_ack = True
                comm._pending_cmd_gcode = f"{'M104' if heater == 'tool0' else 'M140'} S{value}"
                comm._line_counter += 1
                comm._pending_cmd_line_num = comm._line_counter
                if body.get("tx", True):
                    comm._record_log("TX", f"N{comm._line_counter} {comm._pending_cmd_gcode}",
                                     line_number=comm._line_counter, gcode=comm._pending_cmd_gcode)
                comm._handle_response_line(f"ok N{comm._line_counter - 1}" if body.get("stale_ack") else "ok")
        return {"ok": True}

    # The application mounts its frontend at '/'; put this test-only route first.
    server.app.router.routes.insert(0, server.app.router.routes.pop())

    try:
        uvicorn.run(server.app, host="127.0.0.1", port=port, log_level="warning")
    finally:
        comm.disconnect()


def verify_package():
    from PyInstaller.archive.readers import CArchiveReader
    data = fixture()
    archive = CArchiveReader(str(PACKAGE / "SmartPrintStudio.exe"))
    pyz = archive.open_embedded_archive(next(key for key in archive.toc if key.endswith(".pyz")))
    def constants(code):
        for value in code.co_consts:
            if isinstance(value, str):
                yield value
            elif isinstance(value, types.CodeType):
                yield from constants(value)
    assert "/api/printer/filament/change" in set(constants(pyz.extract("backend.api.server")))
    module = types.ModuleType("backend.comm.bed_mesh")
    exec(pyz.extract("backend.comm.bed_mesh"), module.__dict__)
    with patch.dict(sys.modules, {"backend.comm.bed_mesh": module}):
        namespace = {"__name__": "packaged_mesh_verification"}
        exec(pyz.extract("backend.comm.marlin_comm"), namespace)
        comm = namespace["MarlinCommunicator"](mock_mode=False)
        data["report"](comm)
        assert comm.bed_mesh == data["RECORDED_MESH"]
        comm._handle_response_line("FIRMWARE_NAME:Marlin 2.1.2.9 (Nov 20 2026 17:12:50) PROTOCOL_VERSION:1.0")
        assert comm.firmware_name == "Marlin 2.1.2.9 (Nov 20 2026 17:12:50)"
    assets = PACKAGE / "_internal/frontend/dist/assets"
    javascript = "\n".join(path.read_text(encoding="utf-8") for path in assets.glob("index-*.js"))
    assert "Extrude 5 mm" in javascript and "Change filament (M600)" in javascript
    print("[BED_MESH_PACKAGE_VERIFIED]")
    return comm


def verify_ui():
    from playwright.sync_api import expect, sync_playwright
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="smartprint_mesh_replay_") as temp:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        env = dict(os.environ, SMARTPRINT_SETTINGS_PATH=str(Path(temp) / "settings.json"),
                   SMARTPRINT_UPLOAD_DIR=str(Path(temp) / "uploads"))
        base = f"http://127.0.0.1:{port}"
        with (EVIDENCE / "server.log").open("w", encoding="utf-8") as log:
            process = subprocess.Popen([sys.executable, __file__, "--serve", str(port)], cwd=ROOT,
                                       env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 30
                while True:
                    try:
                        with urllib.request.urlopen(base + "/api/status", timeout=1) as response:
                            assert response.status == 200
                        break
                    except OSError:
                        if process.poll() is not None or time.monotonic() > deadline:
                            raise RuntimeError("Replay server failed; see server.log")
                        time.sleep(0.1)
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(headless=True, args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
                    page = browser.new_page(viewport={"width": 1500, "height": 1050})
                    calls, errors = [], []
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    page.route("**/api/ai/cameras", lambda route: route.fulfill(json={"cameras": [], "active_camera": None}))
                    page.route("**/api/ai/stream*", lambda route: route.fulfill(status=404, body="No camera in replay verification"))

                    def capture(route):
                        calls.append({"path": route.request.url.split(base)[1], "body": route.request.post_data_json})
                        route.fulfill(status=200, json={"status": "queued"})

                    page.route("**/api/printer/jog", capture)
                    page.route("**/api/printer/filament/change", capture)
                    page.goto(base + "/?mode=device", wait_until="domcontentloaded")
                    mesh = page.get_by_role("group", name="Bed mesh controls", exact=True)
                    cells = mesh.locator('[title^="Point "]')
                    expect(cells).to_have_count(16, timeout=30000)
                    expected = fixture()["RECORDED_MESH"]
                    for index, value in enumerate(value for row in expected for value in row):
                        expect(cells.nth(index)).to_have_attribute("title", f"Point {index}: {value:.3f}mm")
                    expect(mesh.get_by_text("No bed mesh yet", exact=False)).to_have_count(0)
                    extrude = page.get_by_role("button", name="Extrude 5 mm", exact=True)
                    retract = page.get_by_role("button", name="Retract 5 mm", exact=True)
                    change = page.get_by_role("button", name="Change filament (M600)", exact=True)
                    expect(extrude).to_be_enabled()
                    extrude.click()
                    retract.click()
                    change.click()
                    assert calls == [
                        {"path": "/api/printer/jog", "body": {"e": 5, "speed": 300}},
                        {"path": "/api/printer/jog", "body": {"e": -5, "speed": 300}},
                        {"path": "/api/printer/filament/change", "body": None},
                    ], calls
                    for state, temperature in [("OPERATIONAL", 25), ("PRINTING", 210), ("CLOSED", 210)]:
                        response = page.request.post(base + "/__verification/state", data={"state": state, "temperature": temperature})
                        assert response.ok, (response.status, response.text())
                        for button in (extrude, retract, change):
                            expect(button).to_be_disabled(timeout=5000)
                    page.request.post(base + "/__verification/state", data={"state": "OPERATIONAL", "temperature": 210})
                    expect(extrude).to_be_enabled(timeout=5000)
                    mesh.locator("..").screenshot(path=str(EVIDENCE / "mesh-and-filament.png"))
                    assert errors == [], errors
                    (EVIDENCE / "result.json").write_text(json.dumps({"mesh": expected, "cells": 16,
                        "filament_requests": calls, "cold_printing_disconnected_guards": True,
                        "physical_port_opened": False}, indent=2), encoding="utf-8")
                    browser.close()
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
    print("[BED_MESH_UI_VERIFIED]")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--serve", type=int)
    parser.add_argument("--package", action="store_true")
    args = parser.parse_args()
    if args.serve:
        serve(args.serve)
    elif args.package:
        verify_package()
    else:
        verify_ui()
