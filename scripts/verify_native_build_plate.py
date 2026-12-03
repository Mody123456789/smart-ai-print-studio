"""Smoke-test native Orca build plates in an isolated, hardware-denied browser."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import struct
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from verify_prepare_tab_return import ROOT, isolated_browser_app
from verify_marlin_workflow import boxes


def native_stl(data):
    assert len(data) >= 84, 'Native bed STL is truncated'
    triangles = struct.unpack_from('<I', data, 80)[0]
    assert len(data) == 84 + triangles * 50, 'Expected the bundled binary STL'
    vertices = [struct.unpack_from('<3f', data, 84 + triangle * 50 + 12 + vertex * 12)
                for triangle in range(triangles) for vertex in range(3)]
    return {'vertex_count': len(vertices), 'first': vertices[0],
            'min': [min(vertex[axis] for vertex in vertices) for axis in range(3)],
            'max': [max(vertex[axis] for vertex in vertices) for axis in range(3)]}


SCENE = """() => {
  const model=window.__modelMesh;
  if (!model || !model.parent) return null;
  let scene=model;
  while(scene.parent) scene=scene.parent;
  const beds=[];
  scene.traverse(object=>{if(object.name==='__officialOrcaBed') beds.push(object)});
  const modelBox=model.geometry.boundingBox.clone().applyMatrix4(model.matrixWorld);
  return {model:{id:model.uuid,scale:model.scale.toArray(),position:model.position.toArray(),
                min:modelBox.min.toArray(),max:modelBox.max.toArray()},
    beds:beds.map(bed=>{
      bed.geometry.computeBoundingBox();bed.updateWorldMatrix(true,false);
      const bounds=bed.geometry.boundingBox;
      const vertices=bed.geometry.getAttribute('position');
      return {scale:bed.scale.toArray(),position:bed.position.toArray(),
        vertex_count:vertices.count,first:[vertices.getX(0),vertices.getY(0),vertices.getZ(0)],
        min:bounds.min.toArray(),max:bounds.max.toArray(),
        matrix_world:bed.matrixWorld.toArray(),visible:bed.visible};
    })};
}"""


def close(actual, expected, message):
    assert len(actual) == len(expected)
    assert all(abs(a - b) < .002 for a, b in zip(actual, expected)), (message, actual, expected)


def verify_profile(page, base, name, screenshot, responses, previous_model_id=None):
    picker = page.get_by_role('combobox', name='Printer preset', exact=True)
    expect(picker.locator('option').filter(has_text=name)).to_have_count(1, timeout=45000)
    with page.expect_response(lambda response: '/api/slicer/bed_assets?' in response.url
                             and urllib.parse.parse_qs(urllib.parse.urlparse(response.url).query).get('printer') == [name],
                             timeout=45000) as asset_response:
        picker.select_option(label=name)
    response = asset_response.value
    assert response.status == 200
    assets = response.json()
    assert assets['available'] and assets['source'] == 'orca', assets
    assert assets['profile_name'] == name
    width, depth = assets['bed_size']

    if previous_model_id is None:
        page.locator('input[type=file][accept*="stl"]').first.set_input_files({
            'name': 'native-bed-smoke-10mm.stl', 'mimeType': 'model/stl', 'buffer': boxes([(0, 0, 0, 10)])})
    page.wait_for_function('window.__sceneSnapshot?.objects.length === 1', timeout=30000)
    page.wait_for_function("""() => {
      let scene=window.__modelMesh;if(!scene?.parent)return false;
      while(scene.parent)scene=scene.parent;
      let count=0;scene.traverse(object=>{if(object.name==='__officialOrcaBed')count++});
      return count===1;
    }""", timeout=45000)
    model_response = page.request.get(base + assets['model_url'])
    assert model_response.status == 200, (assets['model_url'], model_response.status)
    original = native_stl(model_response.body())
    offset_x, offset_y = assets['model_offset_xy']
    offset_z = assets['model_offset_z']
    expected_first = [original['first'][0] + offset_x, original['first'][2] + offset_z,
                      depth - offset_y - original['first'][1]]
    expected_min = [original['min'][0] + offset_x, original['min'][2] + offset_z,
                    depth - offset_y - original['max'][1]]
    expected_max = [original['max'][0] + offset_x, original['max'][2] + offset_z,
                    depth - offset_y - original['min'][1]]
    # Wait for the selected profile's mesh, not the previous profile's async asset.
    page.wait_for_function("""expected => {
      let scene=window.__modelMesh;while(scene?.parent)scene=scene.parent;
      let result=false;scene?.traverse(object=>{
        if(object.name!=='__officialOrcaBed')return;
        const p=object.geometry.getAttribute('position');
        result=Math.abs(p.getX(0)-expected[0])<.002&&Math.abs(p.getY(0)-expected[1])<.002&&Math.abs(p.getZ(0)-expected[2])<.002;
      });return result;
    }""", arg=expected_first, timeout=45000)
    inspected = page.evaluate(SCENE)
    assert inspected and len(inspected['beds']) == 1
    bed = inspected['beds'][0]
    assert bed['visible'] and bed['vertex_count'] == original['vertex_count']
    close(bed['scale'], [1, 1, 1], 'Native geometry must never be autoscaled')
    close(bed['position'], [0, 0, 0], 'Authored placement is baked into native vertices')
    close(bed['first'], expected_first, 'Native vertex mapping')
    close(bed['min'], expected_min, 'Native minimum bounds')
    close(bed['max'], expected_max, 'Native maximum bounds')
    assert any(item['url'].endswith(assets['model_url']) and item['status'] == 200 for item in responses), responses
    texture_status = None
    if assets['texture_url']:
        texture = page.request.get(base + assets['texture_url'])
        assert texture.status == 200 and 'SmartPrint' in texture.text()
        page.wait_for_function("() => [...document.images].every(image=>image.complete)")
        # The texture is loaded through an off-DOM Image; observe its real response too.
        assert any(item['url'].endswith(assets['texture_url']) and item['status'] == 200 for item in responses), responses
        texture_status = texture.status
    original_texture_status = None
    if assets.get('original_texture_url'):
        original_texture = page.request.get(base + assets['original_texture_url'])
        assert original_texture.status == 200
        original_texture_status = original_texture.status
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    page.screenshot(path=str(screenshot))
    if previous_model_id:
        assert inspected['model']['id'] == previous_model_id, 'Changing printer lost the imported model'
    close(inspected['model']['scale'], [1, 1, 1], 'Changing printer changed the model scale')
    assert page.evaluate('window.__sceneSnapshot.boundsIssues.length') == 0
    return {'profile': name, 'assets': assets, 'model_http_status': model_response.status,
            'texture_http_status': texture_status, 'original_texture_http_status': original_texture_status,
            'authored_stl': original, 'rendered': inspected, 'screenshot': screenshot.name}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', type=Path, default=ROOT / 'docs/verification/build-plate/final')
    args = parser.parse_args()
    evidence = args.evidence.resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    report = {'verified': False, 'state_isolated': True}
    try:
        with isolated_browser_app(evidence) as app, sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1600, 'height': 1020})
            errors, connections, responses = [], [], []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('request', lambda request: connections.append(request.url) if request.url.endswith('/api/printer/connect') else None)
            page.on('response', lambda response: responses.append({'url': response.url, 'status': response.status})
                    if any(part in response.url for part in ('/orca-profiles/', '/api/slicer/bed_')) else None)
            try:
                page.goto(app['base'], wait_until='domcontentloaded')
                page.get_by_role('combobox', name='Printer preset', exact=True).wait_for(timeout=45000)
                expect(page.get_by_test_id('preset-catalog-loading')).to_have_count(0, timeout=60000)
                prusa = verify_profile(page, app['base'], 'Prusa MK3S 0.4 nozzle', evidence / 'prusa-mk3s-native-bed.png', responses)
                close(prusa['assets']['model_offset_xy'], [125, 105], 'Prusa uses its authored center origin')
                bambu = verify_profile(page, app['base'], 'Bambu Lab X1 Carbon 0.4 nozzle', evidence / 'bambu-x1c-native-bed.png', responses,
                                       prusa['rendered']['model']['id'])
                close(bambu['assets']['model_offset_xy'], [0, 0], 'Bambu native corner-origin exception')
                close([bambu['rendered']['beds'][0]['min'][0], bambu['rendered']['beds'][0]['max'][0]], [-1, 257], 'Bambu bed must not receive a second center offset')
                report.update(profiles=[prusa, bambu], page_errors=errors, printer_connect_requests=connections,
                              asset_responses=responses, physical_serial_opens=int(app['physical_attempts'].exists()))
                assert not errors and not connections and not app['physical_attempts'].exists()
                report['verified'] = True
            except Exception:
                page.screenshot(path=str(evidence / 'failure.png'))
                (evidence / 'failure-dom.txt').write_text(page.locator('body').inner_text(), encoding='utf8')
                report.update(page_errors=errors, asset_responses=responses)
                raise
            finally:
                browser.close()
    except Exception as error:
        report['error'] = str(error)
        raise
    finally:
        (evidence / 'results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print('NATIVE_BUILD_PLATE_VERIFIED')


if __name__ == '__main__':
    main()
