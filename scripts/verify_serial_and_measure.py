import json
import os
import re
import time
import urllib.error
import urllib.request
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("SMARTPRINT_URL", "http://127.0.0.1:8010").rstrip("/")
ROOT_DIR = r"d:\capstone 2027"


def _request_json(url, method="GET", payload=None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {url} failed with HTTP {exc.code}: {body}") from exc


def _get_selection_1_text(hud):
    row = hud.locator('div:has(> span:text-is("Selection 1:"))').first
    return row.locator("span").nth(2).inner_text().strip()


def _restart_selection(hud):
    restart_btn = hud.locator('button:text-is("Restart selection")').first
    restart_btn.click()
    time.sleep(0.08)


def _find_feature_click(page, hud, candidate_points, matcher, feature_name):
    for idx, (px, py) in enumerate(candidate_points):
        page.mouse.move(px, py)
        time.sleep(0.03)
        page.mouse.click(px, py)
        time.sleep(0.06)
        sel1 = _get_selection_1_text(hud)
        if matcher(sel1):
            print(f"PASS: Selected {feature_name} at ({px:.0f}, {py:.0f}) after {idx + 1} probe(s): '{sel1}'")
            return sel1
        if sel1 and sel1 != "None":
            _restart_selection(hud)
    raise AssertionError(
        f"Could not select {feature_name} in Auto mode across {len(candidate_points)} candidate points"
    )


def run_verification():
    print(f"=== STARTING SERIAL & PRUSA MEASURE VERIFICATION ({BASE_URL}) ===")
    settings_url = f"{BASE_URL}/api/app/settings"
    original_settings = _request_json(settings_url, "GET")
    _request_json(settings_url, "PUT", {"setup_completed": True, "tutorial_completed": True})
    pageerrors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1400, "height": 900})
            page = context.new_page()

            def _on_pageerror(err):
                msg = str(err)
                pageerrors.append(msg)
                print(f"[BROWSER EXCEPTION]: {msg}")

            page.on(
                "console",
                lambda msg: print(f"[BROWSER {msg.type.upper()}]: {msg.text}")
                if msg.type == "error"
                else None,
            )
            page.on("pageerror", _on_pageerror)

            print(f"Navigating to {BASE_URL} ...")
            page.goto(BASE_URL, wait_until="networkidle")

            # =====================================================================
            # PART A — PrusaSlicer 3D Measure Tool Verification
            # =====================================================================
            print("--- PART A: PrusaSlicer 3D Measure Tool Verification ---")
            add_btn = page.locator('button[title*="Add Model"]').first
            add_btn.wait_for(state="visible", timeout=15000)
            add_btn.click()

            cyl_btn = page.locator('button:text-is("Cylinder")').first
            cyl_btn.wait_for(state="visible", timeout=5000)
            cyl_btn.click()

            page.wait_for_function("() => window.__modelLoaded === true", timeout=10000)
            time.sleep(0.5)
            print("PASS: Cylinder primitive spawned (window.__modelLoaded === true)")

            # Zoom in slightly toward build plate center so Cylinder features are well-separated
            canvas = page.locator("canvas").first
            cbox = canvas.bounding_box()
            assert cbox is not None, "Canvas bounding box not found"
            cx = cbox["x"] + cbox["width"] * 0.50
            cy = cbox["y"] + cbox["height"] * 0.50

            page.mouse.move(cx, cy)
            for _ in range(7):
                page.mouse.wheel(0, -120)
                time.sleep(0.03)
            time.sleep(0.3)

            measure_btn = page.locator('button[title*="Measure Tool"]').first
            measure_btn.click()

            hud = page.locator('div.shadow-2xl:has-text("Model Dimensional Inspection")').first
            hud.wait_for(state="visible", timeout=5000)
            hud_text = hud.inner_text()
            for expected_hint in [
                "Measure [U]",
                "Left mouse button",
                "Shift",
                "Delete",
                "Esc",
                "Restart selection",
            ]:
                assert expected_hint in hud_text, f"Missing '{expected_hint}' in Measure HUD: {hud_text}"
            print("PASS: Bottom-left Measure [U] HUD visible with all hotkey hints")

            # Ensure we are in Auto mode
            hud.locator('button:text-is("auto")').first.click()
            time.sleep(0.05)

            # 1. Circle rim selection + floating 3D pill + edit pencil button
            circle_candidates = []
            for dy in (-45, -35, -55, -25, -65, -75, -15, -85):
                for dx in (0, -35, 35, -60, 60, -80, 80, -20, 20):
                    circle_candidates.append((cx + dx, cy + dy))
            _find_feature_click(
                page,
                hud,
                circle_candidates,
                lambda s: s.startswith("Circle (Diameter:"),
                "Circle rim",
            )

            # Verify floating on-canvas 3D pill (mm) + orange edit pencil button
            edit_pencil_btn = page.locator('button[title="Edit dimension to scale model"]').first
            edit_pencil_btn.wait_for(state="visible", timeout=3000)
            pill_container = edit_pencil_btn.locator("xpath=..")
            pill_text = pill_container.inner_text()
            assert re.search(r"\d+\.\d+\s*mm", pill_text), (
                f"Floating 3D pill missing numeric 'mm' value: {pill_text}"
            )
            print(f"PASS: Floating on-canvas 3D dimension pill visible: '{pill_text.strip()}'")

            circle_shot = os.path.join(ROOT_DIR, "measure_prusa_circle.png")
            page.screenshot(path=circle_shot)
            assert os.path.exists(circle_shot) and os.path.getsize(circle_shot) > 1000
            print(f"Saved {circle_shot}")

            # 2. Plane selection on flat top center
            _restart_selection(hud)
            plane_candidates = []
            for dy in (-64, -60, -68, -56, -48, -40, -32, -24, -16):
                for dx in (0, -12, 12, -24, 24, -40, 40, -52, 52):
                    plane_candidates.append((cx + dx, cy + dy))
            _find_feature_click(
                page,
                hud,
                plane_candidates,
                lambda s: s == "Plane",
                "Plane",
            )

            plane_shot = os.path.join(ROOT_DIR, "measure_prusa_plane.png")
            page.screenshot(path=plane_shot)
            assert os.path.exists(plane_shot) and os.path.getsize(plane_shot) > 1000
            print(f"Saved {plane_shot}")

            # 3. Edge selection on curved vertical side wall
            _restart_selection(hud)
            edge_candidates = []
            for dy in (10, 22, 34, 0, 46, -8, 58):
                for dx in (0, -25, 25, -45, 45, -60, 60):
                    edge_candidates.append((cx + dx, cy + dy))
            _find_feature_click(
                page,
                hud,
                edge_candidates,
                lambda s: s.startswith("Edge (Length:"),
                "Edge",
            )

            edge_shot = os.path.join(ROOT_DIR, "measure_prusa_edge.png")
            page.screenshot(path=edge_shot)
            assert os.path.exists(edge_shot) and os.path.getsize(edge_shot) > 1000
            print(f"Saved {edge_shot}")

            # Exit Measure cleanly
            hud.locator('button:has-text("Close Inspector")').first.click()
            hud.wait_for(state="hidden", timeout=3000)
            print("PASS: Closed Measure Inspector cleanly")

            # =====================================================================
            # PART B — Live Marlin Serial Monitor with Full Printer Details
            # =====================================================================
            print("--- PART B: Live Marlin Serial Monitor Verification ---")
            connect_resp = _request_json(
                f"{BASE_URL}/api/printer/connect", "POST", {"simulator": True}
            )
            assert connect_resp and connect_resp.get("success") is True, (
                f"Simulator connect failed: {connect_resp}"
            )
            print(f"PASS: Connected simulator: {connect_resp}")

            page.locator('button:has-text("Device")').first.click()
            serial_heading = page.locator('h3:text-is("Marlin Serial Monitor")').first
            serial_heading.wait_for(state="visible", timeout=10000)
            serial_card = serial_heading.locator("xpath=ancestor::div[contains(@class,'rounded-fc-card')][1]")
            print("PASS: Marlin Serial Monitor visible in Device tab")

            # Click quick macros M115, G28, M114, M119
            for macro in ["M115", "G28", "M114", "M119"]:
                serial_card.locator(f'button:text-is("{macro}")').first.click()
                time.sleep(0.15)

            # Type G1 X15 Y25 into command input and submit
            cmd_input = serial_card.locator(
                'input[placeholder*="Send Marlin G-code"]'
            ).first
            cmd_input.fill("G1 X15 Y25")
            cmd_input.press("Enter")
            time.sleep(0.8)

            # Verify Live Printer Telemetry Ribbon
            ribbon = serial_card.locator('[data-testid="printer-diagnostics-ribbon"]').first
            ribbon.wait_for(state="visible", timeout=5000)
            ribbon_text = ribbon.inner_text()
            ribbon_lower = ribbon_text.lower()
            for expected_tok in [
                "SIMULATOR",
                "115200",
                "Marlin 2.1.2",
                "Hotend",
                "Bed",
                "X",
                "Y",
                "Z",
                "E",
                "Fan",
                "Speed",
                "Flow",
                "Z-Offset",
            ]:
                assert expected_tok.lower() in ribbon_lower, (
                    f"Missing '{expected_tok}' in Telemetry Ribbon: {ribbon_text}"
                )
            print("PASS: Telemetry Ribbon verified (SIMULATOR, 115200, Marlin 2.1.2, thermals & motion)")

            # Verify Serial log stream displays M115, G28, G1 X15 Y25 and ok responses with numeric ms
            log_stream = serial_card.locator('[data-testid="serial-log-stream"]').first
            log_text = log_stream.inner_text()
            for expected_cmd in ["M115", "G28", "G1 X15 Y25", "ok"]:
                assert expected_cmd in log_text, (
                    f"Expected '{expected_cmd}' in serial log stream, got:\n{log_text}"
                )
            assert re.search(r"\d+\.\d+\s*ms", log_text), (
                f"Expected numeric response time in ms in serial log stream, got:\n{log_text}"
            )
            print("PASS: Serial log stream displays M115, G28, G1 X15 Y25, ok, and numeric ms latencies")

            # Trigger M112 Emergency Stop via Serial Monitor input
            cmd_input.fill("M112")
            cmd_input.press("Enter")
            time.sleep(0.6)

            card_text = serial_card.inner_text()
            # Check Error count > 0 in Errors card / Errors tab
            err_tab_match = re.search(r"Errors\s*\((\d+)\)", card_text)
            assert err_tab_match and int(err_tab_match.group(1)) > 0, (
                f"Expected Errors count > 0 after M112, got card text:\n{card_text}"
            )
            assert "EMERGENCY_STOP" in card_text or "M112" in card_text, (
                f"Expected EMERGENCY_STOP / M112 in Serial Monitor after M112:\n{card_text}"
            )
            assert re.search(r"@\s*\d+\.\d+s", card_text), (
                f"Expected exact timestamp '@ <sec>s' in Error Timeline / Serial Monitor:\n{card_text}"
            )
            print(
                f"PASS: M112 Emergency Stop recorded (Errors={err_tab_match.group(1)}, EMERGENCY_STOP + @ <sec>s visible)"
            )

            serial_card.scroll_into_view_if_needed()
            time.sleep(0.2)
            serial_shot = os.path.join(ROOT_DIR, "serial_monitor_verified.png")
            page.screenshot(path=serial_shot)
            assert os.path.exists(serial_shot) and os.path.getsize(serial_shot) > 1000
            print(f"Saved {serial_shot}")

            # Switch back to Prepare tab and open global Serial Monitor modal via Navbar button
            page.locator('button:has-text("Prepare")').first.click()
            nav_serial_btn = page.locator('button[data-tour="nav-serial"]').first
            nav_serial_btn.wait_for(state="visible", timeout=5000)
            nav_serial_btn.click()

            modal = page.locator('div[role="dialog"][aria-label="Live Marlin Serial Monitor"]').first
            modal.wait_for(state="visible", timeout=5000)
            assert modal.locator('h3:text-is("Marlin Serial Monitor")').is_visible()
            print("PASS: Global Serial Monitor modal opened cleanly from Prepare tab")

            page.keyboard.press("Escape")
            modal.wait_for(state="hidden", timeout=3000)
            print("PASS: Global Serial Monitor modal closed cleanly on Escape")

            # Disconnect simulator
            disc_resp = _request_json(f"{BASE_URL}/api/printer/disconnect", "POST", {})
            print(f"PASS: Disconnected simulator: {disc_resp}")

            assert len(pageerrors) == 0, f"Uncaught pageerror(s) detected: {pageerrors}"
            browser.close()
            print("[SERIAL_AND_PRUSA_MEASURE_VERIFIED]")
    finally:
        try:
            _request_json(f"{BASE_URL}/api/printer/disconnect", "POST", {})
        except Exception:
            pass
        _request_json(settings_url, "PUT", original_settings)


if __name__ == "__main__":
    run_verification()
