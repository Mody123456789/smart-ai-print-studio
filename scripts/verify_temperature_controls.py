"""Exercise heater forms against an isolated replay server, never real hardware."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "docs/verification/temperature-controls"
PACKAGE = ROOT / "dist/temperature-controls-update/SmartPrintStudio"


def verify_package():
    import verify_bed_mesh
    verify_bed_mesh.PACKAGE = PACKAGE
    comm = verify_bed_mesh.verify_package()
    comm._waiting_for_ack = True
    comm._pending_cmd_gcode = "M104 S200.5"
    comm._pending_cmd_line_num = 50
    comm._handle_response_line("ok N49 P15 B4")
    assert comm._waiting_for_ack
    stale = next(entry for entry in comm.get_serial_logs()["logs"] if entry["message"] == "ok N49 P15 B4")
    assert stale["acknowledged"] is False
    comm._handle_response_line("ok N50 P15 B4")
    assert not comm._waiting_for_ack
    assert comm.get_serial_logs()["logs"][-1]["acknowledged"] is True
    assets = PACKAGE / "_internal/frontend/dist/assets"
    javascript = "\n".join(path.read_text(encoding="utf-8") for path in assets.glob("index-*.js"))
    for marker in ("awaiting printer acknowledgement", "Temperature request timed out", "target temperature", "Target "):
        assert marker in javascript, marker
    print("[TEMPERATURE_CONTROLS_PACKAGE_VERIFIED]")


def verify_ui():
    from playwright.sync_api import expect, sync_playwright
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="smartprint_temperature_replay_") as temp:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        env = dict(os.environ, SMARTPRINT_SETTINGS_PATH=str(Path(temp) / "settings.json"),
                   SMARTPRINT_UPLOAD_DIR=str(Path(temp) / "uploads"))
        with (EVIDENCE / "server.log").open("w", encoding="utf-8") as log:
            process = subprocess.Popen([sys.executable, str(ROOT / "scripts/verify_bed_mesh.py"), "--serve", str(port)],
                                       cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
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
                    page.add_init_script("""(() => {
                      const timer = window.setTimeout.bind(window);
                      window.__fastTemperatureTimeout = false;
                      window.setTimeout = (fn, delay, ...args) => timer(fn,
                        delay === 10000 && window.__fastTemperatureTimeout ? 150 : delay, ...args);
                    })();""")
                    page.route("**/api/ai/cameras", lambda route: route.fulfill(json={"cameras": [], "active_camera": None}))
                    page.route("**/api/ai/stream*", lambda route: route.fulfill(status=404, body="No camera in replay"))
                    calls, held, errors = [], [], []
                    mode = {"value": "hold"}
                    page.on("pageerror", lambda error: errors.append(str(error)))

                    def capture(route):
                        calls.append(route.request.post_data_json)
                        if mode["value"] == "hold":
                            held.append(route)
                        elif mode["value"] == "reject":
                            route.fulfill(status=503, json={"detail": "Scripted temperature rejection"})
                        else:
                            route.fulfill(json={"status": "queued"})

                    page.route("**/api/printer/temperature", capture)
                    page.goto(base + "/?mode=device", wait_until="domcontentloaded")
                    hot = page.locator('[aria-label="Hotend temperature controls"]')
                    bed = page.locator('[aria-label="Bed temperature controls"]')
                    hot_input = hot.get_by_label("Hotend target temperature", exact=True)
                    bed_input = bed.get_by_label("Bed target temperature", exact=True)
                    hot_set = hot.get_by_role("button", name="Set hotend target temperature", exact=True)
                    bed_set = bed.get_by_role("button", name="Set bed target temperature", exact=True)
                    expect(hot_set).to_be_enabled(timeout=30000)
                    expect(hot_input).to_have_value("210")

                    def state(**body):
                        result = page.request.post(base + "/__verification/state", data=body)
                        assert result.ok, result.text()

                    def acknowledge(heater, target, **extra):
                        state(heater=heater, target=target, ack=True, **extra)

                    for text in ("", "-1", "301"):
                        hot_input.fill(text)
                        hot_set.click()
                        expect(hot.get_by_role("alert")).to_contain_text("Enter a temperature")
                    assert calls == []
                    hot_input.fill("200.5")
                    hot_set.click()
                    expect(hot.get_by_role("status")).to_contain_text("Sending 200.5°C")
                    expect(hot_set).to_be_disabled()
                    hot.locator("form").evaluate("form => { for(let n=0;n<3;n++) form.requestSubmit(); }")
                    assert calls == [{"tool0": 200.5}], calls
                    state(busy="G29")
                    held.pop(0).fulfill(json={"status": "queued"})
                    expect(hot.get_by_role("status")).to_contain_text("waiting for G29")
                    hot.locator("form").evaluate("form => form.requestSubmit()")
                    assert len(calls) == 1
                    hot_input.fill("")
                    hot_set.click()
                    expect(hot.get_by_role("alert")).to_contain_text("Enter a temperature")
                    hot_input.fill("200.5")
                    expect(hot_set).to_be_disabled()
                    state(heater="tool0", target=200.5, ack=True, tx=False)
                    expect(hot.locator("span").filter(has_text="/201°C")).to_have_count(1)
                    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                    expect(hot.get_by_role("status")).to_contain_text("Queued 200.5°C")
                    state(heater="tool0", target=200.5, ack=True, stale_ack=True)
                    expect(page.get_by_text("Ignoring ACK for N", exact=False)).to_have_count(1)
                    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                    expect(hot.get_by_role("status")).to_contain_text("Queued 200.5°C")
                    acknowledge("tool0", 200.5)
                    expect(hot.get_by_role("status")).to_have_text("Target 200.5°C accepted")

                    mode["value"] = "ok"
                    hot_input.fill("230")
                    hot.get_by_role("button", name="215", exact=True).click()
                    expect(hot_input).to_have_value("215")
                    expect(hot.get_by_role("status")).to_contain_text("Queued 215°C")
                    hot.locator("form").evaluate("form => form.requestSubmit()")
                    assert calls[-1] == {"tool0": 215} and len(calls) == 2, calls
                    acknowledge("tool0", 215)
                    expect(hot.get_by_role("status")).to_have_text("Target 215°C accepted")
                    hot_input.fill("225.5")
                    state(heater="tool0", target=190)
                    expect(hot.locator("span").filter(has_text="/190°C")).to_have_count(1)
                    expect(hot_input).to_have_value("225.5")

                    bed_input.fill("60.25")
                    bed_set.click()
                    expect(bed.get_by_role("status")).to_contain_text("Queued 60.25°C")
                    assert calls[-1] == {"bed": 60.25}
                    bed_input.fill("")
                    bed_set.click()
                    expect(bed.get_by_role("alert")).to_contain_text("Enter a temperature")
                    bed.get_by_role("button", name="Off", exact=True).click()
                    expect(bed_input).to_have_value("0")
                    assert calls[-1] == {"bed": 0}, 'Off must be sent even while live target is still zero'
                    expect(bed.get_by_role("status")).to_contain_text("Queued 0°C")
                    acknowledge("bed", 0)
                    expect(bed.get_by_role("status")).to_have_text("Target 0°C accepted")
                    bed_input.fill("60.25")
                    bed_set.click()
                    expect(bed.get_by_role("status")).to_contain_text("Queued 60.25°C")
                    acknowledge("bed", 60.25)
                    expect(bed.get_by_role("status")).to_have_text("Target 60.25°C accepted")
                    bed.get_by_role("button", name="Off", exact=True).click()
                    expect(bed_input).to_have_value("0")
                    assert calls[-1] == {"bed": 0}
                    acknowledge("bed", 0, report_target=False)
                    expect(bed.get_by_role("status")).to_have_text("Target 0°C accepted")
                    state(heater="bed", target=0)
                    expect(bed.locator("span").filter(has_text="/0°C")).to_have_count(1)
                    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                    expect(bed_input).to_have_value("0")

                    mode["value"] = "reject"
                    hot_input.fill("210")
                    hot_set.click()
                    expect(hot.get_by_role("alert")).to_contain_text("Request not confirmed")
                    expect(hot_set).to_be_enabled()

                    mode["value"] = "hold"
                    page.evaluate("window.__fastTemperatureTimeout = true")
                    hot_input.fill("220")
                    hot_set.click()
                    expect(hot.get_by_role("alert")).to_contain_text("Request not confirmed", timeout=5000)
                    expect(hot_set).to_be_enabled()
                    for route in held:
                        try:
                            route.abort()
                        except Exception:
                            pass
                    held.clear()
                    page.evaluate("window.__fastTemperatureTimeout = false")
                    mode["value"] = "ok"
                    hot_input.fill("210")
                    hot_set.click()
                    expect(hot.get_by_role("status")).to_contain_text("Queued 210°C")
                    acknowledge("tool0", 210)
                    expect(hot.get_by_role("status")).to_have_text("Target 210°C accepted")

                    mode["value"] = "hold"
                    bed_input.fill("65")
                    bed_set.click()
                    expect(bed.get_by_role("status")).to_contain_text("Sending 65°C")
                    state(state="CLOSED")
                    expect(bed.get_by_role("alert")).to_contain_text("Request not confirmed")
                    held[-1].fulfill(json={"status": "queued"})
                    state(state="OPERATIONAL")
                    expect(bed_set).to_be_enabled()
                    expect(bed.get_by_role("alert")).to_contain_text("Request not confirmed")
                    mode["value"] = "ok"
                    bed_input.fill("60")
                    bed_set.click()
                    expect(bed.get_by_role("status")).to_contain_text("Queued 60°C")
                    acknowledge("bed", 60)
                    expect(bed.get_by_role("status")).to_have_text("Target 60°C accepted")
                    page.get_by_role("group", name="Heaters and fan controls", exact=True).screenshot(path=str(EVIDENCE / "temperature-controls.png"))
                    assert errors == [], errors
                    (EVIDENCE / "result.json").write_text(json.dumps({"requests": calls,
                        "invalid_input_rejected": True, "decimals_supported": True,
                        "duplicates_blocked_while_sending_and_queued": True,
                        "busy_command_displayed": True, "matching_ack_required": True,
                        "stale_and_preexisting_ack_ignored": True,
                        "preset_updates_draft": True, "typing_survives_telemetry": True,
                        "rejection_timeout_disconnect_recover": True, "physical_heating_commands_sent": False}, indent=2), encoding="utf-8")
                    browser.close()
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
    print("[TEMPERATURE_CONTROLS_UI_VERIFIED]")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--package", action="store_true")
    args = parser.parse_args()
    verify_package() if args.package else verify_ui()
