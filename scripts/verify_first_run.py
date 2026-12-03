"""End-to-end Playwright verification of SmartPrint AI first-run onboarding flow (Gate G12)."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import Page, Route, sync_playwright

ROOT_DIR = Path(__file__).resolve().parent.parent
BASE_URL = "http://127.0.0.1:8000"

LOADING_SHOT = ROOT_DIR / "first_run_loading.png"
WIZARD_SHOT = ROOT_DIR / "first_run_wizard.png"
TOUR_SHOT = ROOT_DIR / "first_run_tour.png"


def is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


def http_get_json(url: str, timeout: float = 5.0) -> tuple[int, dict]:
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, json.loads(raw)


def wait_for_backend_ready(timeout_s: float = 20.0) -> None:
    deadline = time.monotonic() + timeout_s
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            status, _ = http_get_json(f"{BASE_URL}/api/status", timeout=2.0)
            if status == 200:
                return
        except Exception as exc:
            last_err = exc
        time.sleep(0.35)
    raise RuntimeError(f"Backend did not become ready within {timeout_s}s: {last_err}")


def wait_for_tutorial_completed(timeout_s: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout_s
    last_data: dict = {}
    while time.monotonic() < deadline:
        _, data = http_get_json(f"{BASE_URL}/api/app/settings", timeout=3.0)
        last_data = data
        if data.get("tutorial_completed") is True:
            return data
        time.sleep(0.25)
    raise AssertionError(
        f"Expected tutorial_completed=True in /api/app/settings, got: {last_data}"
    )


def terminate_process_tree(proc: subprocess.Popen[bytes] | subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.wait(timeout=3)
        except Exception:
            pass
    if os.name == "nt" and proc.poll() is None:
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )


def assert_screenshot_valid(path: Path) -> None:
    assert path.exists(), f"Expected screenshot missing: {path}"
    size = path.stat().st_size
    assert size > 1000, f"Screenshot too small ({size} bytes): {path}"


def verify_first_run() -> None:
    if is_port_in_use("127.0.0.1", 8000):
        raise RuntimeError(
            "Port 8000 is already bound by another process. Stop it before running verify_first_run.py."
        )

    tmp = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
    temp_settings_path = Path(tmp.name)
    tmp.close()
    if temp_settings_path.exists():
        temp_settings_path.unlink()

    env = os.environ.copy()
    env["SMARTPRINT_SETTINGS_PATH"] = str(temp_settings_path)

    proc = subprocess.Popen(
        [sys.executable, "launcher/app.py", "--server"],
        cwd=str(ROOT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    page_errors: list[str] = []
    console_errors: list[str] = []

    try:
        wait_for_backend_ready(timeout_s=20.0)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1400, "height": 900})
            page: Page = context.new_page()

            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "console",
                lambda msg: console_errors.append(msg.text)
                if msg.type == "error"
                else None,
            )

            loading_captured = {"done": False}

            def handle_first_settings(route: Route) -> None:
                if route.request.method == "GET" and not loading_captured["done"]:
                    loading_captured["done"] = True
                    # Hold the first GET /api/app/settings briefly while LoadingScreen is visible
                    loading = page.locator('[data-testid="loading-screen"]')
                    loading.wait_for(state="visible", timeout=5000)
                    svg_count = loading.locator("svg").count()
                    assert svg_count >= 1, "Expected Logo SVG inside LoadingScreen"
                    checklist_count = loading.locator("ul li").count()
                    assert checklist_count == 4, (
                        f"Expected 4 boot checklist items, found {checklist_count}"
                    )
                    page.wait_for_timeout(550)
                    page.screenshot(path=str(LOADING_SHOT))
                    assert_screenshot_valid(LOADING_SHOT)
                route.continue_()
                page.unroute("**/api/app/settings", handle_first_settings)

            page.route("**/api/app/settings", handle_first_settings)
            page.goto(BASE_URL, wait_until="domcontentloaded")

            # Wait for Setup Wizard
            wizard = page.locator('[data-testid="setup-wizard"]')
            wizard.wait_for(state="visible", timeout=15000)
            assert loading_captured["done"], "LoadingScreen route interception did not trigger"

            welcome_step = page.locator('[data-testid="setup-step-welcome"]')
            welcome_step.wait_for(state="visible", timeout=5000)
            page.screenshot(path=str(WIZARD_SHOT))
            assert_screenshot_valid(WIZARD_SHOT)

            # Step 1: Welcome -> Next
            wizard.locator('button:has-text("Next")').click()

            # Step 2: Connect Printer -> Simulator -> Next
            conn_step = page.locator('[data-testid="setup-step-connection"]')
            conn_step.wait_for(state="visible", timeout=5000)
            conn_step.locator('input[type="radio"][value="simulator"]').check()
            conn_step.get_by_text("Simulator Mode Active").wait_for(
                state="visible", timeout=5000
            )
            wizard.locator('button:has-text("Next")').click()

            # Step 3: Printer Model -> Brand -> Model -> Bed X > 0 -> Next
            printer_step = page.locator('[data-testid="setup-step-printer"]')
            printer_step.wait_for(state="visible", timeout=5000)

            brand_select = printer_step.locator("#wizard-brand")
            page.wait_for_function(
                "() => document.querySelectorAll('#wizard-brand option').length > 1",
                timeout=10000,
            )
            brand_select.select_option(index=1)

            model_select = printer_step.locator("#wizard-model")
            page.wait_for_function(
                "() => document.querySelectorAll('#wizard-model option').length > 1",
                timeout=10000,
            )
            model_select.select_option(index=1)

            bed_x_val = float(printer_step.locator("#wizard-bed-x").input_value())
            assert bed_x_val > 0, f"Expected #wizard-bed-x > 0, got {bed_x_val}"
            wizard.locator('button:has-text("Next")').click()

            # Step 4: Camera -> Next
            camera_step = page.locator('[data-testid="setup-step-camera"]')
            camera_step.wait_for(state="visible", timeout=5000)
            wizard.locator('button:has-text("Next")').click()

            # Step 5: AI Guard -> Next
            ai_step = page.locator('[data-testid="setup-step-ai"]')
            ai_step.wait_for(state="visible", timeout=5000)
            wizard.locator('button:has-text("Next")').click()

            # Step 6: Finish -> Verify summary -> Click Finish -> Wizard hidden
            finish_step = page.locator('[data-testid="setup-step-finish"]')
            finish_step.wait_for(state="visible", timeout=5000)
            finish_step.get_by_text("Simulator (Demo)").wait_for(
                state="visible", timeout=5000
            )
            wizard.locator('button:has-text("Finish")').click()
            wizard.wait_for(state="hidden", timeout=10000)

            # Verify persisted settings after Setup Wizard
            status_code, settings_after_wizard = http_get_json(
                f"{BASE_URL}/api/app/settings"
            )
            assert status_code == 200
            assert settings_after_wizard.get("setup_completed") is True, (
                f"Expected setup_completed=True, got: {settings_after_wizard}"
            )
            assert settings_after_wizard.get("printer", {}).get("connection") == "simulator", (
                f"Expected printer.connection=='simulator', got: {settings_after_wizard}"
            )

            # Wait for Guided Tour
            tour = page.locator('[data-testid="guided-tour"]')
            tour.wait_for(state="visible", timeout=10000)
            page.screenshot(path=str(TOUR_SHOT))
            assert_screenshot_valid(TOUR_SHOT)

            tour.locator('button:has-text("Skip tour")').first.click()
            tour.wait_for(state="hidden", timeout=10000)

            wait_for_tutorial_completed(timeout_s=5.0)

            # Open Help Center & verify Printer Setup Guide 10-step checklist
            help_btn = page.locator('button[data-tour="nav-help"][title="Help & Tutorials"]')
            help_btn.wait_for(state="visible", timeout=5000)
            help_btn.click()

            help_center = page.locator('[data-testid="help-center"]')
            help_center.wait_for(state="visible", timeout=5000)
            help_center.locator('button:has-text("Printer Setup Guide")').click()

            checklist_checkboxes = help_center.locator('[role="checkbox"]')
            assert checklist_checkboxes.count() == 10, (
                f"Expected 10 printer checklist steps, found {checklist_checkboxes.count()}"
            )

            help_text_lower = help_center.inner_text().lower()
            for expected_phrase in (
                "pid autotune",
                "e-steps calibration",
                "z-offset babystepping",
            ):
                assert expected_phrase in help_text_lower, (
                    f"Missing expected checklist text '{expected_phrase}' in HelpCenter"
                )

            assert not page_errors, f"Uncaught pageerror(s) detected: {page_errors}"

            context.close()
            browser.close()

        print("[FIRST_RUN_FLOW_VERIFIED]")
    finally:
        terminate_process_tree(proc)
        if temp_settings_path.exists():
            try:
                temp_settings_path.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    verify_first_run()
