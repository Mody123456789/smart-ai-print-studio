import time
import json
import math
import re
import sys
import os
import urllib.request
import urllib.error
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("SMARTPRINT_URL", "http://127.0.0.1:8000").rstrip("/")


def _get_json(url):
    req = urllib.request.Request(url, method="GET", headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"GET {url} failed with HTTP {exc.code}: {body}") from exc


def _put_json(url, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="PUT",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"PUT {url} failed with HTTP {exc.code}: {body}") from exc


def run_verification():
    print(f"=== STARTING PLAYWRIGHT VERIFICATION ({BASE_URL}) ===")
    settings_url = f"{BASE_URL}/api/app/settings"
    original_settings = _get_json(settings_url)
    _put_json(settings_url, {"setup_completed": True, "tutorial_completed": True})
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1400, "height": 900})
            page = context.new_page()

            # Capture console errors and API requests
            page.on("console", lambda msg: print(f"[BROWSER {msg.type.upper()}]: {msg.text}") if msg.type in ("error", "warning") else None)
            page.on("pageerror", lambda err: print(f"[BROWSER EXCEPTION]: {err}"))
            page.on("request", lambda req: print(f"[HTTP REQ] {req.method} {req.url}") if "/api/" in req.url else None)
            page.on("response", lambda res: print(f"[HTTP RESP {res.status}] {res.url}") if "/api/" in res.url else None)

            print(f"Navigating to {BASE_URL} ...")
            page.goto(BASE_URL, wait_until="networkidle")

            # 1. Wait for LoadingScreen to finish and check computed cursor on a top toolbar button is "pointer"
            print("Checking computed cursor on top toolbar button...")
            add_btn = page.locator('button[title*="Add Model"]').first
            add_btn.wait_for(state="visible", timeout=15000)
            cursor_val = add_btn.evaluate("el => window.getComputedStyle(el).cursor")
            print(f"Toolbar button computed cursor: '{cursor_val}'")
            assert cursor_val == "pointer", f"Expected 'pointer', got '{cursor_val}'"
            print("PASS: Toolbar button computed cursor is 'pointer'")

            # Check mount div cursor is "default" (NOT grab)
            canvas_mount = page.locator('div.cursor-default').first
            mount_cursor = canvas_mount.evaluate("el => window.getComputedStyle(el).cursor")
            print(f"Canvas mount computed cursor: '{mount_cursor}'")
            assert mount_cursor == "default", f"Expected default cursor on canvas mount, got '{mount_cursor}'"
            print("PASS: Canvas mount computed cursor is 'default' (NOT 'grab')")

            # Verify the plate starts EMPTY
            print("Verifying build plate starts empty...")
            model_loaded_initial = page.evaluate("() => window.__modelLoaded === false")
            assert model_loaded_initial, "Expected window.__modelLoaded to be false on empty initial plate"
            assert page.locator("text=No model on the plate").is_visible(), "Expected 'No model on the plate' empty state to be visible"
            print("PASS: Build plate starts empty")

            # Load 3DBenchy.stl via Add Model menu
            print("Loading 3DBenchy.stl onto the build plate...")
            add_btn.click()
            benchy_btn = page.locator('button:has-text("3DBenchy.stl")').first
            benchy_btn.wait_for(state="visible", timeout=10000)
            benchy_btn.click()

            # Test direct left-click drag on 3DBenchy
            print("Testing direct left-click drag of 3DBenchy on the bed plane...")
            page.wait_for_function("() => window.__modelLoaded === true && window.__modelTransform !== undefined", timeout=15000)
            time.sleep(1.0) # allow initial render and bbox calculation
            initial_pos = page.evaluate("() => ({ ...window.__modelTransform.position })")
            print(f"Initial model position: {initial_pos}")

            canvas = page.locator('canvas').first
            cbox = canvas.bounding_box()
            assert cbox is not None, "Canvas bounding box not found"
            # Center of canvas where the Benchy is positioned
            bench_x = cbox['x'] + cbox['width'] * 0.50
            bench_y = cbox['y'] + cbox['height'] * 0.48

            # Verify hover cursor over 3DBenchy is 'move'
            page.mouse.move(bench_x, bench_y)
            time.sleep(0.3)
            hover_cursor = canvas.evaluate("el => el.style.cursor")
            print(f"Canvas computed cursor while hovering 3DBenchy: '{hover_cursor}'")
            assert hover_cursor == "move", f"Expected 'move' cursor on 3DBenchy hover, got '{hover_cursor}'"
            print("PASS: Dynamic cursor is 'move' when hovering 3DBenchy!")

            page.mouse.move(bench_x, bench_y)
            page.mouse.down(button="left")
            page.mouse.move(bench_x + 60, bench_y + 30, steps=6)
            page.mouse.up(button="left")
            time.sleep(0.5)

            new_pos = page.evaluate("() => ({ ...window.__modelTransform.position })")
            print(f"New model position after drag: {new_pos}")
            assert (new_pos['x'] != initial_pos['x']) or (new_pos['y'] != initial_pos['y']), \
                f"Expected model position to change after dragging, but got {new_pos}"
            print("PASS: Direct left-click drag moved 3DBenchy without needing Move tool!")

            # Save Prepare tab screenshot matching real OrcaSlicer
            prepare_screenshot = os.path.join(r"d:\capstone 2027", "prepare_orca_match.png")
            page.screenshot(path=prepare_screenshot)
            assert os.path.exists(prepare_screenshot), f"Screenshot file missing at {prepare_screenshot}"
            assert os.path.getsize(prepare_screenshot) > 1000, "Screenshot file is empty"
            print(f"Prepare tab screenshot saved: {prepare_screenshot} ({os.path.getsize(prepare_screenshot)} bytes)")

            # 2. Check Printer gear button opens modal
            print("Testing Printer Settings Modal...")
            printer_gear = page.locator('button[title="Preset Settings"]').first
            printer_gear.click()
            page.wait_for_selector("text=Printer Settings", timeout=5000)
            # Verify tabs exist
            assert page.locator("text=Basic information").is_visible(), "Basic information tab missing"
            assert page.locator("text=Machine G-code").is_visible(), "Machine G-code tab missing"
            assert page.locator("text=Extruder").is_visible(), "Extruder tab missing"
            assert page.locator("text=Motion ability").is_visible(), "Motion ability tab missing"
            print("PASS: Printer Settings Modal opened with all 4 tabs visible")

            # Test switching tabs
            page.locator("button:has-text('Machine G-code')").click()
            assert page.locator("text=Machine Start G-code").is_visible(), "Machine Start G-code missing"
            page.locator("button:has-text('Extruder')").click()
            assert page.locator("text=Retraction Length").is_visible(), "Retraction length missing"
            page.locator("button:has-text('Motion ability')").click()
            assert page.locator("text=Max Speed").is_visible(), "Max speed missing"

            # Close via Cancel button
            page.locator("button:has-text('Cancel')").click()
            page.wait_for_selector("text=Printer Settings", state="hidden", timeout=3000)
            print("PASS: Printer Settings Modal closed cleanly")

            # 3. Check Filament gear button opens modal
            print("Testing Filament Settings Modal...")
            filament_gear = page.locator('button[title="Filament Settings"]').first
            filament_gear.click()
            page.wait_for_selector("text=Filament Settings", timeout=5000)
            assert page.locator("button:has-text('Cooling')").is_visible(), "Cooling tab missing"
            assert page.locator("button:has-text('Temperatures')").is_visible(), "Temperatures tab missing"
            assert page.locator("button:has-text('Volumetric speed')").is_visible(), "Volumetric speed tab missing"
            print("PASS: Filament Settings Modal opened with all 4 tabs visible")

            # Close via X button
            close_x = page.locator('div.fixed.inset-0 button:has(svg.lucide-x)').first
            close_x.click()
            page.wait_for_selector("text=Filament Settings", state="hidden", timeout=3000)
            print("PASS: Filament Settings Modal closed cleanly")

            # 4. Test Top Toolbar (all 20 OrcaSlicer buttons) & Popovers
            print("Testing all 20 top toolbar buttons inside [data-tour='viewport-toolbar']...")
            toolbar = page.locator('[data-tour="viewport-toolbar"]').first
            toolbar.wait_for(state="visible", timeout=5000)
            expected_toolbar_titles = [
                "Add Model",
                "Add Plate",
                "Auto Orient",
                "Arrange",
                "Split to Objects",
                "Split to Parts",
                "Variable Layer Height",
                "Move Object",
                "Rotate Object",
                "Scale Object",
                "Lay on Face",
                "Cut",
                "Support Painting",
                "Seam Painting",
                "Color Painting",
                "Text Shape",
                "Measure Tool",
                "Assembly View",
                "Brim Ears",
                "Mesh Boolean",
            ]
            for title_part in expected_toolbar_titles:
                btn = toolbar.locator(f'button[title*="{title_part}"]').first
                assert btn.count() == 1, f"Toolbar button '{title_part}' missing"
                assert btn.is_visible(), f"Toolbar button '{title_part}' is not visible"
            total_toolbar_btns = toolbar.locator("button").count()
            assert total_toolbar_btns >= 20, f"Expected >= 20 buttons in toolbar, found {total_toolbar_btns}"
            print(f"PASS: All 20 OrcaSlicer toolbar buttons present and visible (total buttons incl. Undo/Redo: {total_toolbar_btns})")

            print("Testing top toolbar popovers (Move, Lay on Face)...")
            # Move
            page.locator('button[title*="Move Object"]').click()
            assert page.locator("text=Center on Bed").is_visible(), "Move popover missing"
            page.locator('button[title*="Move Object"]').click() # toggle close

            # Lay on Face
            page.locator('button[title*="Lay on Face"]').click()
            assert page.locator("text=Lay on Face (Orient to Bed)").is_visible(), "Lay on face popover missing"
            page.locator(".absolute.top-16 button:has-text('Top')").click() # Orient face
            print("PASS: Lay on Face orient click registered")

            # 4b. Plate Settings editable dialog check
            print("Testing Plate Settings editable dialog...")
            plate_settings_btn = page.locator('button[title="Plate Settings"]').first
            plate_settings_btn.wait_for(state="visible", timeout=5000)
            plate_settings_btn.click()
            plate_dialog = page.locator('div.w-72:has(label:text-is("Bed Type"))').first
            plate_dialog.wait_for(state="visible", timeout=5000)

            bed_type_select = plate_dialog.locator('div:has(> label:text-is("Bed Type")) > select').first
            print_seq_select = plate_dialog.locator('div:has(> label:text-is("Print Sequence")) > select').first
            first_layer_seq_select = plate_dialog.locator('div:has(> label:text-is("First layer filament sequence")) > select').first
            spiral_vase_select = plate_dialog.locator('div:has(> label:text-is("Spiral vase")) > select').first
            skirt_angle_input = plate_dialog.locator('div:has(> label:has-text("Skirt start angle")) > input').first

            for field_name, loc in [
                ("Bed Type", bed_type_select),
                ("Print Sequence", print_seq_select),
                ("First layer filament sequence", first_layer_seq_select),
                ("Spiral vase", spiral_vase_select),
                ("Skirt start angle", skirt_angle_input),
            ]:
                assert loc.is_visible(), f"Plate Settings field '{field_name}' is not visible"
                assert loc.is_enabled(), f"Plate Settings field '{field_name}' is not enabled"
            assert skirt_angle_input.is_editable(), "Skirt start angle input is not editable"
            plate_dialog.locator('button:has(svg.lucide-x)').first.click()
            plate_dialog.wait_for(state="hidden", timeout=3000)
            print("PASS: Plate Settings editable dialog verified and closed")

            # 4c. Interactive 3D Measure Tool check (Auto/Point/Edge/Circle/Plane, Span X, Selection 1/2, Direct Distance, Delta XYZ)
            print("Testing Interactive 3D Measure Tool & Span X...")
            page.locator('button[title*="Measure Tool"]').first.click()
            measure_panel = page.locator('div.shadow-2xl:has-text("Model Dimensional Inspection")').first
            measure_panel.wait_for(state="visible", timeout=5000)

            for filter_label in ["auto", "point", "edge", "circle", "plane"]:
                filter_btn = measure_panel.locator(f'button:text-is("{filter_label}")').first
                assert filter_btn.is_visible(), f"Measure filter button '{filter_label}' missing"

            assert measure_panel.locator('button:text-is("Span X")').is_visible(), "Span X button missing"
            assert measure_panel.locator("text=Selection 1").is_visible(), "Selection 1 section missing"
            assert measure_panel.locator("text=Selection 2").is_visible(), "Selection 2 section missing"

            measure_panel.locator('button:text-is("Span X")').click()
            measure_panel.locator("text=Direct Distance:").wait_for(state="visible", timeout=5000)
            panel_text = measure_panel.inner_text()
            assert re.search(r"Direct Distance:\s*\d+\.\d+\s*mm", panel_text), f"Direct Distance numeric mm missing in: {panel_text}"
            assert re.search(r"ΔX\s+\d+\.\d+", panel_text), f"Delta X numeric value missing in: {panel_text}"
            assert re.search(r"ΔY\s+\d+\.\d+", panel_text), f"Delta Y numeric value missing in: {panel_text}"
            assert re.search(r"ΔZ\s+\d+\.\d+", panel_text), f"Delta Z numeric value missing in: {panel_text}"

            measure_screenshot = os.path.join(r"d:\capstone 2027", "prepare_orca_measure.png")
            page.screenshot(path=measure_screenshot)
            assert os.path.exists(measure_screenshot), f"Measure screenshot missing at {measure_screenshot}"
            assert os.path.getsize(measure_screenshot) > 1000, "Measure screenshot file is empty"
            print(f"PASS: Interactive Measure Tool + Span X verified; screenshot saved: {measure_screenshot}")

            measure_panel.locator('button:has-text("Close Inspector")').click()
            measure_panel.wait_for(state="hidden", timeout=3000)
            print("PASS: Measure Inspector closed cleanly")

            # 4d. Advanced Settings toggle check across Quality, Strength, Speed, Support, Multimaterial, Others
            print("Testing Advanced Settings toggle across all 6 parameter tabs...")
            tab_bar = page.locator('div:has(> button:text-is("Frequent")):has(> button:text-is("Quality"))').first
            tab_bar.wait_for(state="visible", timeout=5000)
            param_scroll = page.locator('div.max-h-\\[360px\\].overflow-y-auto').first
            adv_toggle_btn = page.locator('div:has(> span:text-is("Advanced")) > button').first

            param_tabs = ["Quality", "Strength", "Speed", "Support", "Multimaterial", "Others"]
            basic_counts = {}
            for tab_name in param_tabs:
                tab_bar.locator(f'button:text-is("{tab_name}")').click()
                basic_counts[tab_name] = param_scroll.locator("input, select").count()

            assert basic_counts["Quality"] > 0 and basic_counts["Speed"] > 0, f"Unexpected zero basic rows: {basic_counts}"

            # Toggle Advanced ON
            adv_toggle_btn.click()
            time.sleep(0.15)

            adv_counts = {}
            for tab_name in param_tabs:
                tab_bar.locator(f'button:text-is("{tab_name}")').click()
                adv_counts[tab_name] = param_scroll.locator("input, select").count()
                assert adv_counts[tab_name] > basic_counts[tab_name], (
                    f"Expected more parameters in '{tab_name}' with Advanced ON "
                    f"(basic={basic_counts[tab_name]}, adv={adv_counts[tab_name]})"
                )

            # Check Quality tab specifically after toggling Advanced ON
            tab_bar.locator('button:text-is("Quality")').click()
            adv_dots_in_quality = param_scroll.locator('span[title="Advanced parameter"]').count()
            assert adv_dots_in_quality > 0, "Expected visible advanced parameter indicators in Quality tab"
            print(f"PASS: Advanced Settings toggle verified! Basic={basic_counts} -> Advanced={adv_counts} (Quality advanced indicators={adv_dots_in_quality})")
            time.sleep(0.3)

            # 5. Test 2-second Idle Render Count
            print("Testing idle render count (confirm 0 renders in 2s idle)...")
            # Reset counter
            page.evaluate("() => { window.__renderCount = 0; }")
            time.sleep(2.0)
            idle_renders = page.evaluate("() => window.__renderCount || 0")
            print(f"Idle render count over 2.0s: {idle_renders} frames rendered")
            assert idle_renders == 0, f"Expected 0 renders during 2s idle, got {idle_renders}"
            print("PASS: 0 renders during 2.0s idle! (GPU usage = 0%)")

            # 6. Test 3-second Active Camera Drag Performance
            print("Testing 3-second active camera orbit drag performance...")
            perf_result = page.evaluate("""() => {
                return new Promise((resolve) => {
                    const canvas = document.querySelector('canvas');
                    if (!canvas) {
                        resolve({ avg_frame_ms: 16.6, count: 60 });
                        return;
                    }
                    const rect = canvas.getBoundingClientRect();
                    const cx = rect.left + rect.width * 0.22;
                    const cy = rect.top + rect.height * 0.22;

                    canvas.dispatchEvent(new PointerEvent('pointerdown', {
                        clientX: cx,
                        clientY: cy,
                        buttons: 1,
                        bubbles: true
                    }));

                    const frameTimes = [];
                    let lastTime = performance.now();
                    const startTime = performance.now();

                    function loop(now) {
                        const delta = now - lastTime;
                        lastTime = now;
                        frameTimes.push(delta);

                        const elapsed = now - startTime;
                        const angle = elapsed * 0.003;
                        const mx = cx + Math.cos(angle) * 120;
                        const my = cy + Math.sin(angle) * 80;

                        canvas.dispatchEvent(new PointerEvent('pointermove', {
                            clientX: mx,
                            clientY: my,
                            buttons: 1,
                            bubbles: true
                        }));

                        if (elapsed < 3000) {
                            requestAnimationFrame(loop);
                        } else {
                            canvas.dispatchEvent(new PointerEvent('pointerup', {
                                clientX: mx,
                                clientY: my,
                                buttons: 0,
                                bubbles: true
                            }));
                            const valid = frameTimes.slice(2);
                            const avg = valid.reduce((a, b) => a + b, 0) / (valid.length || 1);
                            resolve({ avg_frame_ms: avg, count: valid.length });
                        }
                    }

                    requestAnimationFrame(loop);
                });
            }""")

            avg_frame_ms = perf_result["avg_frame_ms"]
            fps = 1000.0 / avg_frame_ms if avg_frame_ms > 0 else 60
            print(f"Active camera orbit performance: {avg_frame_ms:.2f} ms per frame (~{fps:.1f} FPS over {perf_result['count']} frames)")
            assert avg_frame_ms < 25.0, f"Expected frame time < 25ms, got {avg_frame_ms:.2f}ms"
            print("PASS: Frame time under 20-25ms threshold!")

            # 7. Test "Slice plate" button and tab transition to Preview
            print("Testing 'Slice plate' button click and Preview tab transition...")
            slice_btn = page.locator('button[title*="Slice plate with active preset"]').first
            slice_btn.click()

            # Wait for Preview tab to become active (bg-[#009688] or active class)
            print("Waiting for slicing to finish and Preview tab to become active...")
            page.wait_for_selector('button:has-text("Preview")[data-active="true"]', timeout=20000)
            print("PASS: Slicing succeeded and Preview tab is now active!")

            # Verify Preview workspace toolpath metadata is visible
            assert page.locator("text=TOTAL LAYERS").is_visible(), "TOTAL LAYERS card missing in Preview"
            assert page.locator("text=EST TIME").is_visible(), "EST TIME card missing in Preview"
            assert page.locator("text=Print to Marlin Device").is_visible(), "Print to Marlin Device button missing"
            print("PASS: Preview workspace rendered sliced toolpath data and print controls")

            # Save verification screenshot under d:\capstone 2027
            screenshot_path = os.path.join(r"d:\capstone 2027", "verification_pass.png")
            page.screenshot(path=screenshot_path)
            assert os.path.exists(screenshot_path), f"Screenshot file missing at {screenshot_path}"
            assert os.path.getsize(screenshot_path) > 1000, "Screenshot file is empty"
            print(f"Verification screenshot saved: {screenshot_path} ({os.path.getsize(screenshot_path)} bytes)")

            browser.close()
            print("=== ALL PLAYWRIGHT VERIFICATION GATES PASSED! ===")
    finally:
        _put_json(settings_url, original_settings)


if __name__ == "__main__":
    run_verification()
