"""Verify Prepare's temporary Slice edit lock in an isolated source browser.

Uses temporary settings/uploads, denied serial and stubbed camera. Slice responses
are held and fulfilled by the browser: this gate never starts Orca or a printer.
"""
from __future__ import annotations

import json
from pathlib import Path
import time

from playwright.sync_api import expect, sync_playwright
from verify_prepare_tab_return import ROOT, WEBGL_PROBE, isolated_browser_app
from verify_marlin_workflow import boxes

EVIDENCE = ROOT / 'docs/verification/slice-performance/slice-lock-browser'

STATE = """() => {
  const m=window.__modelMesh; m.updateMatrixWorld(true);
  const snapshot=window.__sceneSnapshot;
  return {matrix:m.matrixWorld.toArray(), revision:snapshot.revision,
    objects:snapshot.objects, plates:snapshot.plates, activePlateId:snapshot.activePlateId};
}"""

MODEL_POINT = """() => {
  const m=window.__modelMesh, canvas=document.querySelector('canvas');
  m.updateMatrixWorld(true);m.geometry.computeBoundingBox();
  const point=m.geometry.boundingBox.getCenter(m.position.clone()).applyMatrix4(m.matrixWorld);
  const proof=canvas.__prepareProof;
  point.applyMatrix4(new m.matrixWorld.constructor().fromArray(proof.viewMatrix));
  point.applyMatrix4(new m.matrixWorld.constructor().fromArray(proof.projectionMatrix));
  const rect=canvas.getBoundingClientRect();
  return {x:rect.x+(point.x+1)*rect.width/2,y:rect.y+(1-point.y)*rect.height/2};
}"""


def main():
    report = {'kind': 'isolated-source-browser-controlled-api', 'slice_engine_runs': 0}
    with isolated_browser_app(EVIDENCE) as app, sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1600, 'height': 1020})
        page.add_init_script(f'({WEBGL_PROBE})();')
        errors, printer_requests, pending = [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: printer_requests.append(request.url)
                if '/api/printer/connect' in request.url else None)
        page.route('**/api/slicer/advanced_slice', lambda route: pending.append(route))
        try:
            page.goto(app['base'], wait_until='domcontentloaded')
            page.locator('button[title*="Add Model"]').first.wait_for(timeout=45000)
            expect(page.get_by_test_id('loading-screen')).to_have_count(0)
            page.locator('input[type=file][accept*="stl"]').first.set_input_files({
                'name': 'slice-lock-cube.stl', 'mimeType': 'model/stl', 'buffer': boxes([(0, 0, 0, 32)])})
            page.wait_for_function('window.__sceneSnapshot?.objects.length === 1')
            page.wait_for_function("document.querySelector('canvas').__prepareProof?.viewMatrix?.length === 16")
            page.locator('button[title="Move Object (M)"]').click()
            numeric = page.get_by_text('X (mm)', exact=True).locator('..').locator('input')
            numeric.fill('4')
            page.wait_for_function('window.__modelTransform.position.x === 4')
            baseline = page.evaluate(STATE)
            point = page.evaluate(MODEL_POINT)
            add_plate = page.locator('button[title="Add Plate"]').bounding_box()
            slice_button = page.locator('button[title="Slice plate with active preset"]')
            slice_button.click()
            expect(page.get_by_test_id('slicing-edit-lock')).to_be_visible()
            page.wait_for_function("document.querySelector('[aria-busy=true] [inert]') !== null")
            deadline = time.monotonic() + 15
            while not pending and time.monotonic() < deadline:
                page.wait_for_timeout(50)
            assert pending, 'Slice API was not held for the lock check'
            # Real input attempts are covered by the busy overlay and inert subtree.
            page.mouse.move(point['x'], point['y']); page.mouse.down()
            page.mouse.move(point['x'] + 85, point['y'] + 20, steps=8); page.mouse.up()
            page.keyboard.press('Delete')
            numeric.evaluate('(input)=>input.focus()')
            page.keyboard.press('Control+A'); page.keyboard.type('27')
            page.mouse.click(add_plate['x'] + add_plate['width']/2, add_plate['y'] + add_plate['height']/2)
            page.wait_for_timeout(200)
            locked = page.evaluate(STATE)
            assert locked == baseline, 'A blocked input changed scene geometry, revision or plate state'
            assert numeric.input_value() == '4', 'A busy numeric transform was edited'
            page.screenshot(path=str(EVIDENCE / 'slice-lock-pending.png'))
            pending.pop(0).fulfill(status=500, content_type='application/json', body=json.dumps({'success': False, 'detail': 'Controlled slice failure'}))
            expect(page.get_by_test_id('slicing-edit-lock')).to_have_count(0)
            page.wait_for_function("document.querySelector('[aria-busy=true]') === null")
            assert not page.evaluate("Boolean(document.querySelector('[inert]'))")
            expect(page.get_by_text('Controlled slice failure', exact=True).first).to_be_visible()
            assert page.evaluate(STATE) == baseline
            # Editing resumes after the failed request, including direct canvas drag.
            page.locator('button[title="Move Object (M)"]').click()
            point = page.evaluate(MODEL_POINT)
            page.mouse.move(point['x'], point['y']); page.mouse.down()
            page.mouse.move(point['x'] + 65, point['y'] + 8, steps=10); page.mouse.up()
            page.wait_for_function('(before)=>window.__sceneSnapshot.revision>before', arg=baseline['revision'])
            recovered = page.evaluate(STATE)
            assert recovered['matrix'] != baseline['matrix'], 'Canvas drag remained locked after failure'
            page.screenshot(path=str(EVIDENCE / 'slice-lock-error-recovered.png'))
            report.update(blocked_scene_unchanged=True, busy_numeric_unchanged=True,
                          error_unlocked=True, drag_after_error=True,
                          initial=baseline, while_pending=locked, after_error_drag=recovered)
            # A second, successful request also releases the lock and reaches Preview.
            slice_button.click()
            expect(page.get_by_test_id('slicing-edit-lock')).to_be_visible()
            deadline = time.monotonic() + 15
            while not pending and time.monotonic() < deadline:
                page.wait_for_timeout(50)
            assert pending
            layer = {'layer': 1, 'layer_number': 1, 'z': .2, 'z_height': .2,
                     'line_width': .45, 'layer_height': .2, 'paths': {'outer': [[110, 95, 140, 95]]},
                     'path_metadata': {'outer': [[.45, .2, .2, .2, 0, 1, 1200, 1]]},
                     'bbox': {'x_min': 110, 'x_max': 140, 'y_min': 95, 'y_max': 95}}
            fixture = {'success': True, 'engine': 'Controlled verification fixture', 'filename': 'slice-lock-fixture.gcode',
                       'total_layers': 1, 'layers_metadata': [layer], 'config_applied': {'bed_x': 250, 'bed_y': 210, 'bed_z': 210, 'layer_height': .2, 'line_width': .45}}
            pending.pop(0).fulfill(status=200, content_type='application/json', body=json.dumps(fixture))
            expect(page.get_by_role('button', name='Preview', exact=True)).to_have_attribute('data-active', 'true')
            expect(page.get_by_test_id('slicing-edit-lock')).to_have_count(0)
            assert not page.evaluate("Boolean(document.querySelector('[inert]'))")
            report.update(success_unlocked=True, success_preview=True, page_errors=errors,
                          printer_connect_requests=printer_requests,
                          physical_serial_opens=int(app['physical_attempts'].exists()))
            assert not errors and not printer_requests and not app['physical_attempts'].exists()
        finally:
            browser.close()
    (EVIDENCE / 'slice-lock-results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print(json.dumps({'passed': True, 'evidence': str(EVIDENCE), **{key: value for key, value in report.items() if isinstance(value, bool)}}))


if __name__ == '__main__':
    main()
