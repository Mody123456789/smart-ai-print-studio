"""Real geometry/API warning regression in an isolated, printer-free browser."""
from __future__ import annotations

import json
import struct

from playwright.sync_api import expect, sync_playwright
from verify_prepare_tab_return import ROOT, isolated_browser_app
from verify_marlin_workflow import boxes


EVIDENCE = ROOT / 'docs/verification/print-stability/frontend'


def cuboid(width, depth, height, dx=0, dy=0):
    data = bytearray(boxes([(0, 0, 0, 1)]))
    for triangle in range(struct.unpack_from('<I', data, 80)[0]):
        for vertex in range(3):
            start = 84 + triangle * 50 + 12 + vertex * 12
            x, y, z = struct.unpack_from('<3f', data, start)
            struct.pack_into('<3f', data, start, dx + x * width, dy + y * depth, z * height)
    return bytes(data)


def combined(*parts):
    count = sum(struct.unpack_from('<I', part, 80)[0] for part in parts)
    return b'Print stability combined component fixture'.ljust(80, b'\0') + struct.pack('<I', count) + b''.join(part[84:] for part in parts)


def check(page):
    panel = page.get_by_role('region', name='Print stability', exact=True)
    with page.expect_response(lambda response: response.url.endswith('/api/slicer/stability'), timeout=60000) as pending:
        panel.get_by_role('button', name='Recheck' if panel.get_by_role('button', name='Recheck').count() else 'Check print stability', exact=True).click()
    response = pending.value
    assert response.ok, (response.status, response.text())
    result = response.json()
    expect(panel).to_have_attribute('data-status', result['status'])
    return result


def main():
    # A broad lying arm must not conceal the disconnected upright thin frame.
    fixture = combined(cuboid(100, 1, 80), cuboid(100, 10, 2, dy=25))
    report = {'kind': 'isolated-source-browser-real-stability-api', 'fixture': 'thin100x1x80-plus-lying100x10x2', 'viewports': []}
    with isolated_browser_app(EVIDENCE) as app, sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1920, 'height': 1080})
        errors, printer_requests = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: printer_requests.append(request.url) if '/api/printer/connect' in request.url or '/api/files/print/' in request.url else None)
        try:
            page.goto(app['base'], wait_until='domcontentloaded')
            page.locator('button[title*="Add Model"]').first.wait_for(timeout=45000)
            picker = page.locator('input[type=file][accept*="stl"]').first
            picker.set_input_files({'name': 'glasses-components.stl', 'mimeType': 'model/stl', 'buffer': fixture})
            page.wait_for_function('window.__sceneSnapshot?.objects.length === 1')
            model_id = page.evaluate('window.__modelMesh.uuid')
            matrix = page.evaluate('window.__modelMesh.matrixWorld.toArray()')
            panel = page.get_by_role('region', name='Print stability', exact=True)
            expect(panel).to_have_attribute('data-status', 'unknown')
            result = check(page)
            assert result['status'] == 'ready' and result['coverage']['geometry']
            thin = [finding for finding in result['findings'] if finding['code'] == 'SLENDER_COMPONENT']
            assert thin, result
            assert all(finding['object_id'] == model_id for finding in thin)
            assert any(finding['bounds']['max_z'] - finding['bounds']['min_z'] >= 79 for finding in thin)
            assert not any(finding['bounds']['max_z'] - finding['bounds']['min_z'] <= 3 for finding in thin)
            card = panel.locator('[data-finding-code="SLENDER_COMPONENT"]').first
            expect(card).to_be_visible()
            card.get_by_role('button').click()
            page.wait_for_function('(id)=>window.__findingFocus?.objectId===id', arg=model_id)
            assert page.evaluate('window.__modelMesh.matrixWorld.toArray()') == matrix, 'Locating a finding moved the object'
            for width, height in [(1920, 1080), (1366, 768)]:
                page.set_viewport_size({'width': width, 'height': height})
                expect(card).to_be_visible()
                page.screenshot(path=str(EVIDENCE / f'prepare-thin-component-{width}x{height}.png'))
                report['viewports'].append({'width': width, 'height': height, 'thin_warning_visible': True})
            # A real numeric transform invalidates the report until rechecked.
            page.locator('button[title="Move Object (M)"]').click()
            page.get_by_text('X (mm)', exact=True).locator('..').locator('input').fill('2')
            expect(panel).to_have_attribute('data-status', 'stale')
            expect(card.get_by_role('button')).to_be_disabled()
            page.screenshot(path=str(EVIDENCE / 'prepare-stale-after-move.png'))
            result = check(page)
            assert result['status'] == 'ready'
            # A new plate has its own Unknown state, not the prior plate's result.
            page.locator('button[title="Add Plate"]').click()
            page.wait_for_function('window.__sceneSnapshot.activePlateId===2')
            expect(panel).to_have_attribute('data-status', 'unknown')
            picker.set_input_files({'name': 'lying-control.stl', 'mimeType': 'model/stl', 'buffer': cuboid(80, 20, 2)})
            page.wait_for_function('window.__sceneSnapshot.objects.length===2')
            flat = check(page)
            assert not any(finding['code'] == 'SLENDER_COMPONENT' for finding in flat['findings'])
            assert flat['plate_id'] == 2
            page.screenshot(path=str(EVIDENCE / 'prepare-flat-control-plate-two.png'))
            page.get_by_role('button', name='Select Plate 1', exact=True).click()
            page.wait_for_function('window.__sceneSnapshot.activePlateId===1')
            expect(panel).to_have_attribute('data-status', 'stale')
            result = check(page)
            # Imported real G-code exercises post-slice toolpath warnings + layer jump.
            gcode = b'''; generated by OrcaSlicer 2.5.2
; printable_area = 0x0,250x0,250x210,0x210
M83
G1 X30 Y30 Z0.2
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;TYPE:Outer wall
G1 X40 E1 F1200
;LAYER_CHANGE
;Z:0.4
;HEIGHT:0.2
;TYPE:Overhang wall
G1 X100 Y100 Z0.4
G1 X120 E1
'''
            with page.expect_response(lambda response: '/api/files/preview/' in response.url, timeout=60000) as imported:
                page.get_by_test_id('gcode-file-input').set_input_files({'name': 'unsupported-overhang.gcode', 'mimeType': 'text/plain', 'buffer': gcode})
            assert imported.value.ok
            preview = imported.value.json()
            assert preview['stability']['coverage']['toolpath']
            affected = [finding for finding in preview['stability']['findings'] if finding.get('affected_layers')]
            assert affected, preview['stability']
            warnings = page.get_by_role('complementary', name='Preview print warnings', exact=True)
            expect(page.get_by_role('button', name='Print warnings', exact=False)).to_have_attribute('aria-pressed', 'true')
            target = warnings.locator(f'[data-finding-code="{affected[0]["code"]}"]').first
            try:
                expect(target).to_be_visible(timeout=15000)
                target.get_by_role('button').click()
            except Exception:
                page.screenshot(path=str(EVIDENCE / 'preview-warning-failure.png'))
                (EVIDENCE / 'preview-warning-failure.json').write_text(json.dumps({'parsed': preview, 'page_text': page.locator('body').inner_text(), 'errors': errors}, indent=2), encoding='utf8')
                raise
            expect(page.get_by_role('slider', name='Preview layer', exact=True)).to_have_value(str(affected[0]['affected_layers']['start']))
            for width, height in [(1366, 768), (1920, 1080)]:
                page.set_viewport_size({'width': width, 'height': height})
                expect(target).to_be_visible()
                page.screenshot(path=str(EVIDENCE / f'preview-affected-layer-{width}x{height}.png'))
            report.update(geometry=result, flat_control=flat, preview=preview['stability'], per_component_located=True,
                          transform_marks_stale=True, plate_scoped=True, layer_jump=True, page_errors=errors,
                          printer_requests=printer_requests, physical_serial_opens=int(app['physical_attempts'].exists()))
            assert not errors and not printer_requests and not app['physical_attempts'].exists()
        finally:
            browser.close()
    (EVIDENCE / 'warning-results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print('PRINT_WARNINGS_UI_VERIFIED')


if __name__ == '__main__':
    main()
