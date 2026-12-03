"""Verify actual G-code source, plate settings, geometry scale and slice scopes.

Uses the application's source frontend and a real isolated API/Orca engine. Serial
construction is denied and camera capture is stubbed before importing the API.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import time
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from verify_prepare_tab_return import ROOT, isolated_browser_app
from verify_marlin_workflow import boxes

DEFAULT_GCODE = ROOT / 'uploads/plate_1_1795590572994_cef0279b5f59_orca_sliced.gcode'


def rectangular_stl(width, depth, height):
    data = bytearray(boxes([(0, 0, 0, 1)]))
    for triangle in range(struct.unpack_from('<I', data, 80)[0]):
        offset = 84 + triangle * 50
        for vertex in range(3):
            start = offset + 12 + vertex * 12
            x, y, z = struct.unpack_from('<3f', data, start)
            struct.pack_into('<3f', data, start, x * width, y * depth, z * height)
    return bytes(data)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def actual_model(page):
    return page.evaluate("""() => {
      const m=window.__modelMesh;
      m.updateMatrixWorld(true);m.geometry.computeBoundingBox();
      const b=m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
      return {id:m.uuid,scale:m.scale.toArray(),
        width:b.max.x-b.min.x,depth:b.max.z-b.min.z,height:b.max.y-b.min.y,
        min_x:b.min.x,max_x:b.max.x,min_y:b.min.z,max_y:b.max.z,
        plate:m.userData.plateId};
    }""")


def assert_source_page(panel, original_lines):
    rows = panel.locator('[data-source-line]')
    expect(rows.first).to_be_visible(timeout=30000)
    rendered = rows.evaluate_all("items=>items.map(item=>({line:Number(item.dataset.sourceLine),text:item.querySelector('code').textContent}))")
    assert 0 < len(rendered) <= 200, len(rendered)
    for row in rendered:
        assert row['text'] == original_lines[row['line'] - 1], row
    return {'first': rendered[0]['line'], 'last': rendered[-1]['line'], 'count': len(rendered)}


def browser_proof(app, evidence, original_path, report, gcode_only=False):
    base = app['base']
    original = original_path.read_bytes()
    lines = original.decode('utf-8-sig').splitlines()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 1600, 'height': 1020}, accept_downloads=True)
        errors, connections, native, requests, responses = [], [], [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda req: connections.append(req.url) if req.url.endswith('/api/printer/connect') else None)
        page.on('request', lambda req: native.append(req.url) if '/api/app/native' in req.url else None)
        page.on('request', lambda req: requests.append(req.post_data_json) if req.url.endswith('/api/slicer/advanced_slice') else None)
        page.on('response', lambda response: responses.append(response) if response.url.endswith('/api/slicer/advanced_slice') else None)
        try:
            page.goto(base, wait_until='domcontentloaded')
            page.locator('button[title*="Add Model"]').first.wait_for(timeout=45000)
            expect(page.get_by_test_id('loading-screen')).to_have_count(0)
            page.get_by_role('button', name='Preview', exact=True).click()
            with page.expect_response(lambda response: '/api/files/preview/' in response.url, timeout=180000) as preview_response:
                with page.expect_file_chooser() as chooser:
                    page.get_by_role('button', name='Open G-code', exact=True).click()
                chooser.value.set_files(original_path)
            response = preview_response.value
            assert response.ok, (response.status, response.text())
            preview = response.json()
            assert preview['success'] and preview['total_layers'] == 283, preview.get('total_layers')
            assert preview['source_line_count'] == len(lines), (preview['source_line_count'], len(lines))
            header_filament = re.search(rb';\s*filament used \[mm\]\s*=\s*([\d.]+)', original)
            assert header_filament
            assert abs(preview['filament_mm'] - float(header_filament[1])) <= .01
            expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=180000)
            page.get_by_role('button', name='Show G-code', exact=True).click()
            panel = page.get_by_role('complementary', name='G-code source', exact=True)
            expect(panel).to_be_visible()
            panel.get_by_label('Go to line', exact=True).fill('1')
            panel.get_by_role('button', name='Go', exact=True).click()
            expect(panel.locator('[data-source-line="1"]')).to_be_visible(timeout=30000)
            first_page = assert_source_page(panel, lines)
            assert first_page['first'] == 1 and first_page['count'] == 200
            page.screenshot(path=str(evidence / 'original-gcode-source.png'))
            panel.get_by_role('button', name='Next G-code page', exact=True).click()
            expect(panel.locator('[data-source-line="201"]')).to_be_visible(timeout=30000)
            next_page = assert_source_page(panel, lines)
            assert next_page['first'] == 201
            panel.get_by_role('button', name='Previous G-code page', exact=True).click()
            expect(panel.locator('[data-source-line="1"]')).to_be_visible(timeout=30000)
            slider = page.get_by_role('slider', name='Preview layer', exact=True)
            slider.focus(); slider.press('Home'); slider.press('ArrowRight')
            expect(slider).to_have_value('2')
            panel.get_by_label('Follow layer', exact=True).set_checked(True)
            layer_two = preview['layers_metadata'][1]
            start = layer_two['source_line_start']
            expect(panel.locator(f'[data-source-line="{start}"]')).to_be_visible(timeout=30000)
            layer_page = assert_source_page(panel, lines)
            page.screenshot(path=str(evidence / 'source-follows-layer-two.png'))
            page.locator('button[title="Output Options"]').click()
            with page.expect_download() as download:
                page.get_by_role('button', name='Export original G-code (raw)', exact=True).click()
            exported = evidence / 'original-export.gcode'
            download.value.save_as(exported)
            assert digest(exported.read_bytes()) == digest(original), 'Imported G-code export changed the source bytes'
            report['original_gcode'] = {'filename': preview['filename'], 'source_filename': original_path.name,
                'total_layers': preview['total_layers'], 'source_line_count': len(lines),
                'filament_mm': preview['filament_mm'], 'sha256': digest(original),
                'export_sha256': digest(exported.read_bytes()), 'first_page': first_page,
                'next_page': next_page, 'layer_two_range': [start, layer_two['source_line_end']],
                'layer_two_page': layer_page, 'model_dimensions': preview.get('model_dimensions'),
                'deposition_dimensions': preview.get('deposition_dimensions'), 'warnings': preview.get('warnings')}
            if gcode_only:
                report.update(page_errors=errors, printer_connect_requests=connections, native_handoffs=native,
                              physical_serial_opens=int(app['physical_attempts'].exists()))
                assert not errors and not connections and not native
                assert not app['physical_attempts'].exists()
                return

            page.get_by_role('button', name='Prepare', exact=True).click()
            # Prepare's first input is the native model picker; use its accepted
            # model type rather than App's separate G-code picker.
            picker = page.locator('input[type=file][accept*="stl"]').first
            picker.set_input_files({'name': 'true-size-190x190x1.stl', 'mimeType': 'model/stl',
                                    'buffer': rectangular_stl(190, 190, 1)})
            page.wait_for_function('window.__sceneSnapshot?.objects.length === 1')
            model = actual_model(page)
            assert abs(model['width'] - 190) < .001 and abs(model['depth'] - 190) < .001, model
            assert abs(model['height'] - 1) < .001 and model['scale'] == [1, 1, 1], model
            assert page.evaluate('window.__sceneSnapshot.boundsIssues.length') == 0
            page.screenshot(path=str(evidence / 'true-size-fits-bed.png'))
            page.locator('button[title="Move Object (M)"]').click()
            move_x = page.get_by_text('X (mm)', exact=True).locator('..').locator('input')
            move_x.fill('100')
            page.wait_for_function('window.__sceneSnapshot.boundsIssues.length > 0')
            count = len(requests)
            slice_button = page.locator('button[title="Slice plate with active preset"]')
            if slice_button.is_enabled():
                slice_button.click()
            expect(page.get_by_text(re.compile('outside the .*build volume', re.I)).first).to_be_visible(timeout=15000)
            assert len(requests) == count, 'Out-of-bounds geometry reached the slice API'
            page.screenshot(path=str(evidence / 'out-of-bounds-rejected.png'))
            move_x.fill('0')
            page.wait_for_function('window.__sceneSnapshot.boundsIssues.length === 0')
            page.locator('button[title="Move Object (M)"]').click()
            recovered = actual_model(page)
            assert recovered['id'] == model['id'] and recovered['scale'] == model['scale'], recovered
            assert abs(recovered['width'] - 190) < .001 and abs(recovered['depth'] - 190) < .001
            report['true_size'] = {'initial': model, 'recovered': recovered, 'outside_slice_requests': len(requests) - count}

            def settings(bed_type, sequence):
                page.locator('button[title="Plate Settings"]').click()
                page.get_by_text('Bed Type', exact=True).locator('..').locator('select').select_option(bed_type)
                page.get_by_text('Print Sequence', exact=True).locator('..').locator('select').select_option(sequence)
                page.get_by_role('button', name='Apply', exact=True).click()

            settings('Smooth High Temp Plate', 'By layer')
            page.locator('button[title="Add Plate"]').click()
            page.wait_for_function('window.__sceneSnapshot.activePlateId === 2')
            picker.set_input_files({'name': 'plate-two-12x12x2.stl', 'mimeType': 'model/stl',
                                    'buffer': rectangular_stl(12, 12, 2)})
            page.wait_for_function('window.__sceneSnapshot.objects.length === 2')
            settings('Textured PEI Plate', 'By object')
            page.screenshot(path=str(evidence / 'second-plate-settings.png'))

            def slice_scope(scope):
                before = len(requests)
                if scope == 'all':
                    page.locator('button[title="Slice Options"]').click()
                    page.get_by_role('button', name='Slice all', exact=True).click()
                else:
                    slice_button.click()
                page.wait_for_function("""() => {
                  const preview=[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Preview');
                  return preview?.dataset.active==='true' || !!document.querySelector('[class*="bg-rose-900"]');
                }""", timeout=180000)
                error = page.locator('[class*="bg-rose-900"]')
                assert error.count() == 0, error.inner_text() if error.count() else ''
                expect(page.get_by_role('button', name='Preview', exact=True)).to_have_attribute('data-active', 'true')
                expect(slice_button).to_be_enabled(timeout=180000)
                wanted = 2 if scope == 'all' else 1
                assert len(requests) - before == wanted, (scope, len(requests), before)
                results = []
                for response in responses[before:]:
                    assert response.ok, (response.status, response.text())
                    result = response.json()
                    assert result['success'] and 'orca' in result.get('engine', '').lower(), result
                    results.append(result)
                assert len(results) == wanted
                return requests[before:], results

            single_requests, single_results = slice_scope('plate')
            assert single_requests[0]['config']['bed_type'] == 'Textured PEI Plate'
            assert single_requests[0]['config']['print_sequence'] == 'by_object'
            assert single_results[0]['model_dimensions']['width'] < 15
            page.screenshot(path=str(evidence / 'slice-active-plate.png'))
            page.get_by_role('button', name='Prepare', exact=True).click()
            all_requests, all_results = slice_scope('all')
            assert [request['config']['bed_type'] for request in all_requests] == ['Smooth High Temp Plate', 'Textured PEI Plate']
            assert [request['config']['print_sequence'] for request in all_requests] == ['by_layer', 'by_object']
            assert abs(all_results[0]['model_dimensions']['width'] - 190) < 1
            assert abs(all_results[0]['model_dimensions']['depth'] - 190) < 1
            assert all_results[1]['model_dimensions']['width'] < 15
            plate_select = page.get_by_role('combobox', name='Preview plate', exact=True)
            mappings = []
            for number, result in enumerate(all_results, 1):
                plate_select.select_option(result['filename'])
                with page.expect_download() as download:
                    page.get_by_role('button', name='Export G-code file', exact=True).first.click()
                assert download.value.suggested_filename == result['filename']
                output = evidence / f'plate-{number}.gcode'
                download.value.save_as(output)
                actual = page.request.get(base + '/api/files/download/' + urllib.parse.quote(result['filename'], safe='') + '?format=portable')
                assert actual.ok and digest(output.read_bytes()) == digest(actual.body())
                assert b'generated by OrcaSlicer' in output.read_bytes()
                page.screenshot(path=str(evidence / f'slice-all-plate-{number}.png'))
                mappings.append({'plate': number, 'filename': result['filename'], 'sha256': digest(output.read_bytes()),
                                 'config': all_requests[number - 1]['config'], 'dimensions': result.get('model_dimensions')})
            report['slice_scopes'] = {'plate_requests': len(single_requests), 'all_requests': len(all_requests), 'plate_exports': mappings}
            report.update(page_errors=errors, printer_connect_requests=connections, native_handoffs=native,
                          physical_serial_opens=int(app['physical_attempts'].exists()))
            assert not errors, errors
            assert not connections and not native
            assert not app['physical_attempts'].exists()
        except Exception:
            report['slice_requests'] = requests
            report['slice_responses'] = [{'status': response.status,
                'body': response.json() if not response.ok else {'success': response.json().get('success'),
                    'filename': response.json().get('filename')}} for response in responses]
            page.screenshot(path=str(evidence / 'failure.png'))
            (evidence / 'failure-dom.txt').write_text(page.locator('body').inner_text(), encoding='utf8')
            raise
        finally:
            report['page_errors'] = errors
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', type=Path, default=ROOT / 'docs/verification/gcode-plate-workflow')
    parser.add_argument('--gcode', type=Path, default=DEFAULT_GCODE)
    parser.add_argument('--gcode-only', action='store_true', help='Check the original-file viewer without Prepare/slicing gates')
    args = parser.parse_args()
    evidence = args.evidence.resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    assert args.gcode.is_file(), args.gcode
    report = {'verified': False, 'state_isolated': True}
    try:
        with isolated_browser_app(evidence) as app:
            browser_proof(app, evidence, args.gcode.resolve(), report, args.gcode_only)
        report['verified'] = True
    except Exception as error:
        report['error'] = str(error)
        raise
    finally:
        (evidence / 'results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print('GCODE_SOURCE_WORKFLOW_VERIFIED' if args.gcode_only else 'GCODE_PLATE_WORKFLOW_VERIFIED')


if __name__ == '__main__':
    main()
