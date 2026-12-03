"""Browser proof for genuine Orca catalog selections in Smart AI Print Studio.

Requires a current frontend/dist. All catalog responses come from the source API;
the isolated server delays them to exercise edits made while loading. No catalog
payloads are intercepted or substituted, no physical serial may open, and no
native Orca GUI handoff is permitted. Outputs stay under the catalog evidence dir.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright, expect

from verify_marlin_workflow import boxes

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'docs' / 'verification' / 'marlin-workflow' / 'catalog'


def modal_field(page, label):
    return page.get_by_text(label, exact=True).locator('..').locator('input, select').first


def process_field(page, label):
    return page.get_by_text(label, exact=True).locator('..').locator('..').locator('input').first


def assert_values(config, expected):
    actual = {key: config.get(key) for key in expected}
    assert actual == expected, {'expected': expected, 'actual': actual}


def machine_patch(preset):
    return {'printer_name': preset['name'], **{key: preset[key] for key in
            ('bed_x', 'bed_y', 'bed_z', 'nozzle_diameter')}}


def filament_patch(preset):
    return {'filament_type': preset['type'], 'nozzle_temp_initial': preset['nozzle_temp_initial'],
            'nozzle_temp_other': preset['nozzle_temp'], 'bed_temp_initial': preset['bed_temp_initial'],
            'bed_temp_other': preset['bed_temp'], 'filament_density': preset['density'],
            'flow_ratio': preset['flow_ratio'], 'fan_speed_min': int(preset['fan_min'] * 255 / 100 + .5),
            'fan_speed_max': int(preset['fan_max'] * 255 / 100 + .5)}


def process_patch(preset):
    return {'layer_height': preset['layer_height'], 'initial_layer_height': preset['initial_layer'],
            'speed_outer_wall': preset['speed_outer'], 'speed_inner_wall': preset['speed_inner'],
            'speed_infill': preset['infill_speed']}


def browser_proof(base, physical_attempts):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 960}, accept_downloads=True)
        errors, native, connections, catalog_requests, export_requests = [], [], [], [], []
        active_machines = set()
        concurrency = [0]

        def on_request(request):
            if '/api/app/native' in request.url:
                native.append(request.url)
            if request.url.endswith('/api/printer/connect'):
                connections.append(request.post_data_json)
            if '/api/slicer/printers/' in request.url:
                active_machines.add(request)
                concurrency[0] = max(concurrency[0], len(active_machines))
                catalog_requests.append(request.url)
            if request.url.endswith('/api/slicer/export_3mf'):
                export_requests.append(request.post_data_json)

        page.on('request', on_request)
        page.on('requestfinished', lambda request: active_machines.discard(request))
        page.on('requestfailed', lambda request: active_machines.discard(request))
        page.on('pageerror', lambda error: errors.append(str(error)))
        try:
            page.goto(base, wait_until='domcontentloaded')
            page.locator('button[title="Edit preset"]').wait_for(timeout=30000)
            expect(page.get_by_test_id('preset-catalog-loading')).to_be_visible()
            assert page.get_by_role('button', name='Open OrcaSlicer', exact=True).count() == 0

            # Edit the actual controls while genuine asynchronous catalog loads run.
            custom_machine = {'bed_x': 231, 'bed_y': 223, 'bed_z': 239, 'nozzle_diameter': .6}
            page.locator('button[title="Edit preset"]').click()
            for label, value in [('Bed Width X (mm)', 231), ('Bed Depth Y (mm)', 223),
                                 ('Max Height Z (mm)', 239), ('Nozzle Diameter (mm)', .6)]:
                modal_field(page, label).fill(str(value))
            page.get_by_role('button', name='Save & Apply', exact=True).click()
            process_field(page, 'Layer height').fill('.16')
            process_field(page, 'Sparse infill density').fill('31')
            process_field(page, 'Enable support').set_checked(False)
            page.locator('button[title="Filament Settings"]').click()
            modal_field(page, 'Density (g/cm³)').fill('1.31')
            modal_field(page, 'Flow Ratio').fill('1.03')
            page.get_by_role('button', name='Temperatures', exact=True).click()
            for label, value in [('Nozzle Temp First Layer (°C)', 217), ('Nozzle Temp Other Layers (°C)', 211),
                                 ('Bed Temp First Layer (°C)', 61), ('Bed Temp Other Layers (°C)', 57)]:
                modal_field(page, label).fill(str(value))
            page.get_by_role('button', name='Cooling', exact=True).click()
            modal_field(page, 'Min Fan Speed (0-255)').fill('64')
            modal_field(page, 'Max Fan Speed (0-255)').fill('192')
            page.get_by_role('button', name='Save & Apply', exact=True).click()
            expect(page.get_by_test_id('preset-catalog-loading')).to_be_visible()
            page.screenshot(path=str(EVIDENCE / 'custom-edits-while-loading.png'))
            expect(page.get_by_test_id('preset-catalog-loading')).to_have_count(0, timeout=120000)
            expect(page.get_by_test_id('preset-catalog-error')).to_have_count(0)

            def api(path):
                response = page.request.get(base + path)
                assert response.ok, (path, response.status, response.text())
                return response.json()

            brands = api('/api/slicer/brands')['brands']
            filaments = api('/api/slicer/filaments')['filaments']
            processes = api('/api/slicer/processes')['processes']
            printer_select = page.get_by_role('combobox', name='Printer preset', exact=True)
            filament_select = page.get_by_role('combobox', name='Filament preset 1', exact=True)
            process_select = page.get_by_role('combobox', name='Process preset', exact=True)
            group_labels = printer_select.locator('optgroup').evaluate_all('(items)=>items.map(x=>x.label)')
            assert group_labels == brands, (group_labels, brands)
            assert len(brands) == 71, len(brands)
            assert printer_select.locator('option').count() == 1195
            assert filament_select.locator('option').count() == len(filaments) + 1 == 30
            assert process_select.locator('option').count() == len(processes) + 1 == 7
            assert concurrency[0] <= 6, concurrency
            assert len(catalog_requests) == len(brands), len(catalog_requests)
            for select in (printer_select, filament_select, process_select):
                assert select.input_value() == ''
            expect(page.locator('button[title^="Multiple filament assignments"]')).to_be_disabled()

            picker = page.locator('input[type=file]').first
            picker.set_input_files({'name': 'catalog_cube.stl', 'mimeType': 'model/stl',
                                    'buffer': boxes([(0, 0, 0, 5)])})
            page.wait_for_function('window.__sceneSnapshot?.objects.length === 1')

            def probe(name):
                previous = len(export_requests)
                with page.expect_download(timeout=90000) as pending:
                    page.locator('button[title="Save Project (Ctrl+S)"]').click()
                pending.value.save_as(EVIDENCE / f'{name}.3mf')
                assert len(export_requests) == previous + 1
                config = export_requests[-1]['config']
                (EVIDENCE / f'{name}-config.json').write_text(json.dumps(config, indent=2), encoding='utf8')
                return config

            initial = probe('custom-after-catalog-load')
            custom_filament = {'filament_type': 'PLA', 'filament_density': 1.31, 'flow_ratio': 1.03,
                               'nozzle_temp_initial': 217, 'nozzle_temp_other': 211,
                               'bed_temp_initial': 61, 'bed_temp_other': 57,
                               'fan_speed_min': 64, 'fan_speed_max': 192}
            assert_values(initial, {**custom_machine, **custom_filament, 'layer_height': .16,
                                   'initial_layer_height': .24, 'infill_density': 31, 'support_enabled': False})
            page.locator('button[title="Save preset"]').click()
            saved_id = process_select.input_value()
            assert saved_id.startswith('process_'), saved_id

            prusa = next(item for item in api('/api/slicer/printers/Prusa')['printers']
                         if item['name'] == 'Prusa CORE One 0.25 nozzle')
            creality = next(item for item in api('/api/slicer/printers/Creality')['printers']
                            if item['name'] == 'Creality Ender-3 V2 0.4 nozzle')
            petg = next(item for item in filaments if item['name'] == 'Generic PETG @System')
            pla = next(item for item in filaments if item['name'] == 'Generic PLA @System')
            standard = next(item for item in processes if item['name'] == '0.20mm Standard @MyMarlin')
            printer_select.select_option('Prusa:' + prusa['id'])
            filament_select.select_option(petg['id'])
            process_select.select_option(standard['id'])
            genuine = probe('prusa-petg-standard')
            assert_values(genuine, {**machine_patch(prusa), **filament_patch(petg), **process_patch(standard)})
            assert_values(genuine, {'infill_density': 31, 'support_enabled': False})
            page.screenshot(path=str(EVIDENCE / 'prusa-petg-standard.png'))

            # The saved process restores process edits while the later machine
            # and filament selections remain active. Compare all process keys.
            process_select.select_option(saved_id)
            restored = probe('custom-process-with-later-machine-material')
            assert_values(restored, {**machine_patch(prusa), **filament_patch(petg)})
            backend = (ROOT / 'backend/slicer/advanced_slicer.py').read_text(encoding='utf8')
            import re
            process_keys = re.findall(r'^    ([a-z][a-z0-9_]*):',
                backend.split('# === 3. Quality Settings ===')[1].split('    model_transform:')[0], re.M)
            aliases = ['accel_normal', 'accel_outer_wall', 'accel_inner_wall', 'accel_infill',
                       'accel_initial_layer', 'accel_top_surface', 'accel_bridge', 'accel_travel',
                       'auto_flush', 'flush_multiplier', 'toolchange_retraction_length', 'exclude_objects']
            retained = [key for key in process_keys + aliases if key in initial]
            assert_values(restored, {key: initial[key] for key in retained})
            assert printer_select.input_value() == 'Prusa:' + prusa['id']
            assert filament_select.input_value() == petg['id']
            assert process_select.input_value() == saved_id
            page.screenshot(path=str(EVIDENCE / 'custom-process-isolated.png'))

            printer_select.select_option('Creality:' + creality['id'])
            filament_select.select_option(pla['id'])
            process_select.select_option(standard['id'])
            page.screenshot(path=str(EVIDENCE / 'creality-pla-standard.png'))
            with page.expect_response(lambda response: response.url.endswith('/api/slicer/advanced_slice'),
                                      timeout=120000) as pending_slice:
                page.locator('button[title="Slice plate with active preset"]').click()
            response = pending_slice.value
            assert response.ok, (response.status, response.text())
            result = response.json()
            assert result['success'] is True and result['total_layers'] > 0, result
            expected = {**machine_patch(creality), **filament_patch(pla), **process_patch(standard)}
            assert_values(result['config_applied'], expected)
            slice_request = response.request.post_data_json
            assert_values(slice_request['config'], expected)
            expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=120000)
            page.screenshot(path=str(EVIDENCE / 'genuine-preset-slice-preview.png'))
            with page.expect_download() as pending_gcode:
                page.get_by_role('button', name='Export G-code file', exact=True).first.click()
            output = EVIDENCE / 'creality-pla-standard.gcode'
            pending_gcode.value.save_as(output)
            gcode = output.read_text(encoding='utf8')
            assert 'generated by OrcaSlicer' in gcode
            assert re.search(r'^M10[49].*S220', gcode, re.M), 'Preset nozzle temperature absent'
            assert re.search(r'^M1[49]0.*S55', gcode, re.M), 'Preset bed temperature absent'
            assert '; layer_height = 0.2' in gcode
            assert '; outer_wall_speed = 60' in gcode
            assert '; inner_wall_speed = 80' in gcode
            assert '; sparse_infill_speed = 80' in gcode
            assert not native, native
            assert not connections, connections
            assert not physical_attempts.exists()
            assert len(browser.contexts[0].pages) == 1
            assert not errors, errors
            report = {'ui_title': page.title(), 'catalog_source': 'actual source API; unchanged genuine payloads',
                      'catalog_delay_seconds': 1, 'brands': len(brands), 'machines': 1194,
                      'filaments': len(filaments), 'processes': len(processes),
                      'maximum_concurrent_machine_requests': concurrency[0],
                      'custom_edits_preserved_during_async_load': True,
                      'custom_process_fields_restored': len(retained),
                      'custom_process_kept_later_machine_and_material': True,
                      'prusa': prusa, 'petg': petg, 'creality': creality, 'pla': pla, 'standard': standard,
                      'slice': {'total_layers': result['total_layers'], 'engine': result['engine'],
                                'config_applied': {key: result['config_applied'][key] for key in expected},
                                'gcode': output.name, 'gcode_size': output.stat().st_size},
                      'native_handoffs': native, 'printer_connect_requests': connections,
                      'physical_serial_opens': 0, 'page_errors': errors, 'state_isolated': True}
            (EVIDENCE / 'results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
            print(json.dumps({'verified': True, 'brands': len(brands), 'machines': 1194,
                              'process_fields_restored': len(retained), 'total_layers': result['total_layers']}))
        except Exception:
            page.screenshot(path=str(EVIDENCE / 'failure.png'))
            (EVIDENCE / 'failure-dom.txt').write_text(page.locator('body').inner_text(), encoding='utf8')
            raise
        finally:
            browser.close()


def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='smartprint_catalog_verification_') as temporary:
        temp = Path(temporary)
        env = os.environ.copy()
        env['LOCALAPPDATA'] = str(temp / 'local-app-data')
        env['APPDATA'] = str(temp / 'roaming-app-data')
        env['SMARTPRINT_SETTINGS_PATH'] = str(temp / 'settings.json')
        env['SMARTPRINT_UPLOAD_DIR'] = str(temp / 'uploads')
        (temp / 'settings.json').write_text(json.dumps({
            'setup_completed': True, 'tutorial_completed': True,
            'printer': {'connection': 'serial', 'port': None, 'baudrate': 115200, 'auto_connect': False,
                        'bed_x': 250, 'bed_y': 210, 'bed_z': 210, 'nozzle_diameter': .4},
            'ai': {'enabled': False}, 'camera': {'id': 0}}), encoding='utf8')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        base = f'http://127.0.0.1:{port}'
        physical_attempts = temp / 'physical-serial-attempts.log'
        guarded_server = (
            'import serial, uvicorn, asyncio, cv2; from pathlib import Path\n'
            'class DisabledCamera:\n'
            '    def __init__(self, *args, **kwargs): pass\n'
            '    def isOpened(self): return False\n'
            '    def release(self): pass\n'
            '    def set(self, *args): return False\n'
            '    def read(self): return False, None\n'
            'cv2.VideoCapture = DisabledCamera\n'
            f'attempts = Path({str(physical_attempts)!r})\n'
            'def deny_physical(*args, **kwargs):\n'
            '    attempts.write_text("Physical serial open was attempted", encoding="utf8")\n'
            '    raise RuntimeError("Physical serial is disabled during UI verification")\n'
            'serial.Serial = deny_physical\n'
            'from backend.api.server import app\n'
            '@app.middleware("http")\n'
            'async def delay_catalog(request, call_next):\n'
            '    if request.url.path.startswith(("/api/slicer/brands", "/api/slicer/printers/", '
            '"/api/slicer/filaments", "/api/slicer/processes")):\n'
            '        await asyncio.sleep(1)\n'
            '    return await call_next(request)\n'
            f'uvicorn.run(app, host="127.0.0.1", port={port}, log_level="warning")\n')
        with (EVIDENCE / 'server.log').open('w', encoding='utf8') as log:
            server = subprocess.Popen([sys.executable, '-c', guarded_server], cwd=ROOT, env=env,
                                      stdout=log, stderr=log)
            try:
                deadline = time.monotonic() + 45
                while True:
                    try:
                        urllib.request.urlopen(base + '/api/status', timeout=1).close()
                        break
                    except OSError:
                        if server.poll() is not None or time.monotonic() > deadline:
                            raise RuntimeError('Isolated API startup failed; inspect catalog/server.log')
                        time.sleep(.2)
                browser_proof(base, physical_attempts)
                assert not physical_attempts.exists()
            finally:
                server.terminate()
                try:
                    server.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=5)


if __name__ == '__main__':
    main()
