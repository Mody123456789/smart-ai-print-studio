"""Explainable stability evidence for actual baked-Z-up plate geometry/toolpaths."""
from collections import Counter
from copy import deepcopy
import hashlib
import json
import math
import struct

import pytest

from backend.slicer.print_stability import analyze_plate_stability, analyze_gcode_stability


def normal(triangle):
    a, b, c = triangle
    u = tuple(b[i] - a[i] for i in range(3))
    v = tuple(c[i] - a[i] for i in range(3))
    cross = (u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0])
    length = math.sqrt(sum(value*value for value in cross)) or 1
    return tuple(value/length for value in cross)


def box(origin=(10, 10, 0), dimensions=(20, 20, 20), subdivisions=1):
    """Closed outward-wound box, optionally tessellating the same physical faces."""
    x, y, z = origin
    w, d, h = dimensions
    quads = [
        ((x,y,z), (x,y+d,z), (x+w,y+d,z), (x+w,y,z)),
        ((x,y,z+h), (x+w,y,z+h), (x+w,y+d,z+h), (x,y+d,z+h)),
        ((x,y,z), (x+w,y,z), (x+w,y,z+h), (x,y,z+h)),
        ((x,y+d,z), (x,y+d,z+h), (x+w,y+d,z+h), (x+w,y+d,z)),
        ((x,y,z), (x,y,z+h), (x,y+d,z+h), (x,y+d,z)),
        ((x+w,y,z), (x+w,y+d,z), (x+w,y+d,z+h), (x+w,y,z+h)),
    ]
    triangles = []
    for a, b, _, dpoint in quads:
        def point(u, v):
            return tuple(a[k] + (b[k]-a[k])*u/subdivisions + (dpoint[k]-a[k])*v/subdivisions for k in range(3))
        for i in range(subdivisions):
            for j in range(subdivisions):
                p, q, r, s = point(i,j), point(i+1,j), point(i+1,j+1), point(i,j+1)
                triangles.extend(((p,q,r), (p,r,s)))
    return triangles


def binary_mesh(path, triangles, flip_stored_normals=False):
    content = bytearray(b'Stability fixture: baked Z up'.ljust(80, b'\0'))
    content.extend(struct.pack('<I', len(triangles)))
    for triangle in triangles:
        direction = normal(triangle)
        if flip_stored_normals:
            direction = tuple(-value for value in direction)
        content.extend(struct.pack('<12fH', *direction, *(value for vertex in triangle for value in vertex), 0))
    path.write_bytes(content)
    return path


def findings(report, code):
    return [finding for finding in report['findings'] if finding['code'] == code]


def test_grounded_cube_has_valid_evidence_without_floating_or_contact_warning(tmp_path):
    path = binary_mesh(tmp_path / 'grounded.stl', box())
    report = analyze_plate_stability(str(path), config={'initial_layer_height': .2}, plate_id=4, scene_revision=8)
    assert report['status'] == 'ready'
    assert not findings(report, 'FLOATING_COMPONENT')
    assert not findings(report, 'POOR_BED_CONTACT')
    assert not findings(report, 'SLENDER_COMPONENT')
    assert report['plate_id'] == 4 and report['scene_revision'] == 8
    assert report['mesh_sha256'] == hashlib.sha256(path.read_bytes()).hexdigest()


def test_raised_component_is_measured_at_physical_bed_zero(tmp_path):
    report = analyze_plate_stability(binary_mesh(tmp_path/'raised.stl', box((0, 0, 3))))
    assert report['status'] == 'ready'
    assert findings(report, 'FLOATING_COMPONENT')[0]['bounds']['min_z'] == 3


def test_each_disconnected_shell_is_examined_even_inside_one_object(tmp_path):
    triangles = box() + box((50, 10, 0)) + box((90, 10, 4))
    manifest = [{'id': 'assembly', 'name': 'Three shells', 'triangle_start': 0, 'triangle_count': len(triangles)}]
    report = analyze_plate_stability(binary_mesh(tmp_path/'shells.stl', triangles), object_manifest=manifest)
    floating = findings(report, 'FLOATING_COMPONENT')
    assert len(floating) == 1
    assert floating[0]['object_id'] == 'assembly'
    assert floating[0]['component_id']
    assert floating[0]['bounds']['min_x'] == 90


def test_broad_object_cannot_hide_thin_upright_component(tmp_path):
    triangles = box((0, 0, 0), (100, 1, 80)) + box((110, 0, 0), (60, 60, 2))
    manifest = [{'id': 'frame', 'name': 'Upright frame', 'triangle_start': 0, 'triangle_count': 12},
                {'id': 'arms', 'name': 'Lying arms', 'triangle_start': 12, 'triangle_count': 12}]
    report = analyze_plate_stability(binary_mesh(tmp_path/'upright.stl', triangles), object_manifest=manifest)
    slender = findings(report, 'SLENDER_COMPONENT')
    assert len(slender) == 1
    assert slender[0]['object_id'] == 'frame'
    assert slender[0]['bounds']['max_z'] == 80
    assert any(e['name'] == 'narrow_contact_extent' and e['value'] < 1.5 for e in slender[0]['evidence'])


def test_baked_rotation_and_scale_are_not_applied_again(tmp_path):
    triangles = box((0, 0, 0), (100, 1, 80))
    angle = math.pi / 4
    baked = [tuple((50 + 2*(x*math.cos(angle)-y*math.sin(angle)),
                    50 + 2*(x*math.sin(angle)+y*math.cos(angle)), 2*z) for x,y,z in t) for t in triangles]
    report = analyze_plate_stability(binary_mesh(tmp_path/'baked.stl', baked), object_manifest=[
        {'id': 'rotated', 'name': 'Baked', 'triangle_start': 0, 'triangle_count': 12,
         'scale': [2,2,2], 'rotation': [0,0,45]}])
    f = findings(report, 'SLENDER_COMPONENT')[0]
    assert f['bounds']['max_z'] == 160
    assert f['bounds']['min_x'] == pytest.approx(50-math.sqrt(2), abs=.001)


def test_raster_area_and_normals_are_tessellation_independent(tmp_path):
    first = analyze_plate_stability(binary_mesh(tmp_path/'coarse.stl', box(dimensions=(100,1,80))))
    fine = analyze_plate_stability(binary_mesh(tmp_path/'fine.stl', box(dimensions=(100,1,80), subdivisions=5), True))
    assert Counter(f['code'] for f in first['findings']) == Counter(f['code'] for f in fine['findings'])
    a, b = (findings(r, 'SLENDER_COMPONENT')[0] for r in (first, fine))
    ea, eb = ({e['name']: e['value'] for e in f['evidence']} for f in (a,b))
    assert ea['contact_area_estimate'] == pytest.approx(eb['contact_area_estimate'], rel=.02)


@pytest.mark.parametrize('payload', [b'', b'not a mesh', b'0'*80+struct.pack('<I', 4),
    b'solid empty\nendsolid empty\n', b'solid x\nfacet normal 0 0 0\nouter loop\nvertex nan 0 0\nendloop\nendfacet\nendsolid x'])
def test_invalid_mesh_is_never_a_ready_empty_report(tmp_path, payload):
    path = tmp_path/'invalid.stl'
    path.write_bytes(payload)
    report = analyze_plate_stability(path)
    assert report['status'] in ('unknown', 'error')
    assert not report['coverage']['geometry']
    assert report['reasons']


def test_nonfinite_and_trailing_binary_data_rejected(tmp_path):
    for index, triangles in enumerate((box(), box())):
        path = binary_mesh(tmp_path/f'bad{index}.stl', triangles)
        content = bytearray(path.read_bytes())
        if index == 0:
            content[96:100] = struct.pack('<f', float('inf'))
        else:
            content.extend(b'trailing bytes')
        path.write_bytes(content)
        assert analyze_plate_stability(path)['status'] == 'error'


def test_ascii_stl_and_config_freshness(tmp_path):
    triangles = box()
    text = ['solid fixture']
    for triangle in triangles:
        text += ['facet normal 0 0 0', 'outer loop']
        text += ['vertex '+' '.join(str(n) for n in p) for p in triangle]
        text += ['endloop', 'endfacet']
    text += ['endsolid fixture']
    path = tmp_path/'ascii.stl'
    path.write_text('\n'.join(text))
    a = analyze_plate_stability(path, {'layer_height': .2})
    b = analyze_plate_stability(path, {'layer_height': .3})
    assert a['status'] == 'ready'
    assert a['config_sha256'] != b['config_sha256']
    assert a['mesh_sha256'] == b['mesh_sha256']


def test_analysis_has_hard_input_limits(tmp_path):
    path = tmp_path/'excess.stl'
    path.write_bytes(b'0'*80+struct.pack('<I', 10_000_000))
    report = analyze_plate_stability(path)
    assert report['status'] in ('unknown', 'error')
    assert report['reasons']


def test_manifest_overlap_or_uncovered_faces_cannot_claim_full_coverage(tmp_path):
    report = analyze_plate_stability(binary_mesh(tmp_path/'cube.stl', box()), object_manifest=[
        {'id': 'bad', 'triangle_start': 0, 'triangle_count': 6}])
    assert report['status'] != 'ready'
    assert report['reasons']


def test_support_enabled_does_not_hide_geometric_overhang(tmp_path):
    # Floating cube has a downward horizontal face regardless of stored normals/settings.
    path = binary_mesh(tmp_path/'overhang.stl', box((0,0,10)))
    for enabled in (False, True):
        report = analyze_plate_stability(path, {'support_enabled': enabled, 'support_threshold_angle': 30})
        overhang = findings(report, 'GEOMETRIC_OVERHANG')[0]
        area = next(e['value'] for e in overhang['evidence'] if e['name'] == 'downward_overhang_area')
        assert area == pytest.approx(400)


def test_overhang_area_does_not_depend_on_tessellation_or_stored_normals(tmp_path):
    areas = []
    for n in (1,5):
        path = binary_mesh(tmp_path/f'overhang-{n}.stl', box((0,0,5), subdivisions=n), True)
        finding = findings(analyze_plate_stability(path), 'GEOMETRIC_OVERHANG')[0]
        areas.append(next(e['value'] for e in finding['evidence'] if e['name'] == 'downward_overhang_area'))
    assert areas == pytest.approx([400,400])


def test_threshold_angle_is_surface_slope_from_horizontal(tmp_path):
    areas = []
    for angle in (20,70):
        radians = math.radians(angle)
        triangles = [tuple((x,y*math.cos(radians)-z*math.sin(radians),
                            50+y*math.sin(radians)+z*math.cos(radians)) for x,y,z in t)
                     for t in box((0,0,0),(20,20,.2))]
        path = binary_mesh(tmp_path/f'slope-{angle}.stl', triangles)
        finding = findings(analyze_plate_stability(path, {'support_threshold_angle': 30}), 'GEOMETRIC_OVERHANG')[0]
        areas.append(next(e['value'] for e in finding['evidence'] if e['name'] == 'downward_overhang_area'))
    assert areas[0] == pytest.approx(400,rel=.0001)
    assert areas[1] < 10


def toolpath(layers):
    result = {'layers_metadata': []}
    sequence = 0
    for index, roles in enumerate(layers):
        layer = {'layer_number': index+1, 'z': .2*(index+1), 'layer_height': .2, 'line_width': .45,
                 'paths': {}, 'path_metadata': {}}
        for role, segments in roles.items():
            layer['paths'][role] = segments
            layer['path_metadata'][role] = []
            for segment in segments:
                layer['path_metadata'][role].append([.45,.2,layer['z'],layer['z'],sequence,sequence+10,1200,1])
                sequence += 1
        result['layers_metadata'].append(layer)
    return result


def test_true_bridge_has_two_real_anchors_but_island_does_not():
    first = {'outer': [[0,0,1,0],[9,0,10,0]]}
    bridge = toolpath([first, {'bridge': [[.5,0,9.5,0]]}])
    snapshot = deepcopy(bridge)
    report = analyze_gcode_stability(bridge)
    assert report['status'] == 'ready'
    assert findings(report, 'ANCHORED_BRIDGE')
    assert not findings(report, 'UNSUPPORTED_ISLAND')
    assert bridge == snapshot
    island = analyze_gcode_stability(toolpath([first, {'outer': [[3,5,7,5]]}]))
    finding = findings(island, 'UNSUPPORTED_ISLAND')[0]
    assert finding['affected_layers'] == {'start': 2, 'end': 2}
    assert finding['source_line'] == 12
    assert finding['object_id'] is None


def test_brim_cannot_support_an_upper_layer_and_bridge_label_is_not_enough():
    first = {'outer': [[0,0,1,0]], 'brim': [[4,4,10,4]]}
    report = analyze_gcode_stability(toolpath([first, {'outer': [[5,4,9,4]], 'bridge': [[20,4,30,4]]}]))
    assert findings(report, 'UNSUPPORTED_ISLAND')
    assert findings(report, 'UNANCHORED_BRIDGE')


def test_real_support_contact_is_distinguished_from_unsupported_model():
    first = {'outer': [[0,0,1,0]], 'supportInterface': [[4,4,10,4]]}
    report = analyze_gcode_stability(toolpath([first, {'outer': [[5,4,9,4]]}]))
    assert not findings(report, 'UNSUPPORTED_ISLAND')
    assert findings(report, 'SUPPORT_CONTACT_VERIFIED')


def test_support_only_intermediate_layer_does_not_erase_last_model_deposition():
    parsed = toolpath([{'outer': [[0,0,10,0]]}, {'support': [[20,20,30,20]]}, {'outer': [[0,0,10,0]]}])
    for index, z in ((1,.3),(2,.4)):
        layer = parsed['layers_metadata'][index]
        layer['z'] = z
        for values in layer['path_metadata'].values():
            for meta in values:
                meta[2] = meta[3] = z
    report = analyze_gcode_stability(parsed)
    assert report['status'] == 'ready'
    assert not findings(report, 'UNSUPPORTED_ISLAND')


def test_distant_tall_support_cannot_exempt_a_floating_model_bead_as_bed_contact():
    # Both paths end at Z.4, but only the support's .4 mm height reaches Z0.
    # Its remote footprint provides no support for the .2 mm model bead.
    for with_support in (False,True):
        roles = {'outer': [[0,0,10,0]]}
        if with_support:
            roles['support'] = [[30,30,40,30]]
        parsed = toolpath([roles])
        layer = parsed['layers_metadata'][0]
        layer['z'] = .4
        for role, values in layer['path_metadata'].items():
            for meta in values:
                meta[1] = .4 if role == 'support' else .2
                meta[2] = meta[3] = .4
        report = analyze_gcode_stability(parsed)
        assert report['status'] == 'ready'
        assert findings(report, 'UNSUPPORTED_ISLAND'), report


def test_mixed_model_heights_are_unknown_instead_of_inheriting_an_unrelated_bed_contact():
    parsed = toolpath([{'outer': [[0,0,10,0],[30,30,40,30]]}])
    layer = parsed['layers_metadata'][0]
    layer['z'] = .4
    for index, meta in enumerate(layer['path_metadata']['outer']):
        meta[1] = .2 if index == 0 else .4
        meta[2] = meta[3] = .4
    report = analyze_gcode_stability(parsed)
    assert report['status'] == 'unknown'
    assert not report['coverage']['toolpath']
    assert report['reasons']


def test_excessive_layer_components_stop_before_any_later_projected_region_analysis(monkeypatch):
    import backend.slicer.print_stability as stability
    monkeypatch.setattr(stability,'MAX_COMPONENTS',2)
    called = []
    real_slender = stability._toolpath_slender
    def later_projected_regions(*args):
        called.append(True)
        return real_slender(*args)
    monkeypatch.setattr(stability,'_toolpath_slender',later_projected_regions)
    parsed = toolpath([{'outer': [[0,0,1,0]]},
                       {'outer': [[10,0,11,0],[20,0,21,0],[30,0,31,0]]}])
    report = analyze_gcode_stability(parsed)
    assert report['status'] == 'unknown'
    assert not report['coverage']['toolpath']
    assert not called, 'Per-layer component limit must stop before any subsequent region analysis'


def test_missing_toolpath_metadata_cannot_be_green():
    report = analyze_gcode_stability({'layers_metadata': [{'paths': {'outer': [[0,0,1,0]]}}]})
    assert report['status'] != 'ready'
    assert not report['coverage']['toolpath']


def test_segmented_bridge_is_evaluated_as_a_connected_span():
    report = analyze_gcode_stability(toolpath([
        {'outer': [[0,0,1,0], [9,0,10,0]]},
        {'bridge': [[.5,0,3,0], [3,0,7,0], [7,0,9.5,0]]}]))
    assert findings(report, 'ANCHORED_BRIDGE')
    assert not findings(report, 'UNANCHORED_BRIDGE')


def test_partial_overhang_is_not_hidden_by_one_attached_endpoint():
    report = analyze_gcode_stability(toolpath([
        {'outer': [[0,0,1,0]]}, {'overhang': [[.5,0,8,0]]}]))
    assert findings(report, 'UNSUPPORTED_OVERHANG')


def test_imported_thin_upright_paths_have_stability_evidence():
    # Dense enough deposition layer spacing to represent a real tall wall.
    layers = []
    for _ in range(150):
        layers.append({'outer': [[10,10,30,10]]})
    report = analyze_gcode_stability(toolpath(layers))
    assert report['status'] == 'ready'
    assert findings(report, 'SLENDER_TOOLPATH')


def test_common_225000_triangle_closed_mesh_is_not_rejected_by_old_limit(tmp_path):
    import numpy as np
    # A closed 225228-face tessellated box, generated without Python object duplication.
    n = 137
    base = np.asarray(box(origin=(0,0,0), dimensions=(1,1,1)), dtype=np.float32)
    grid = np.stack(np.meshgrid(np.arange(n),np.arange(n), indexing='ij'),axis=-1).reshape(-1,2) / n
    corners = np.array([[0,0],[1/n,0],[1/n,1/n],[0,1/n]], dtype=np.float32)
    records = np.zeros(n*n*12, dtype=np.dtype([('normal','<f4',(3,)),('vertices','<f4',(3,3)),('attr','<u2')]))
    for face in range(6):
        a, b, c = base[face*2]
        d = base[face*2+1, 2]
        uv = grid[:,None,:] + corners[None,:,:]
        points = a + uv[:,:,0,None]*(b-a) + uv[:,:,1,None]*(d-a)
        records['vertices'][face*n*n*2:(face+1)*n*n*2] = points[:,[0,1,2,0,2,3]].reshape(-1,3,3)
    path = tmp_path/'dense-cube.stl'
    path.write_bytes(b'dense closed mesh'.ljust(80,b'\0')+struct.pack('<I',len(records))+records.tobytes())
    report = analyze_plate_stability(path)
    assert report['status'] == 'ready', report['reasons']
    assert report['coverage']['geometry']


def test_degenerate_face_keeps_useful_evidence_but_cannot_claim_full_coverage(tmp_path):
    triangles = [((0,0,0),(0,0,0),(0,0,0))] + box((0,0,0),(100,1,80))
    report = analyze_plate_stability(binary_mesh(tmp_path/'partly-invalid.stl', triangles))
    assert report['status'] == 'unknown'
    assert not report['coverage']['geometry']
    assert report['reasons']
    assert findings(report, 'SLENDER_COMPONENT')[0]['component_id'] == 'component-1'


def test_open_mesh_reports_unknown_topology(tmp_path):
    report = analyze_plate_stability(binary_mesh(tmp_path/'open.stl', box()[2:]))
    assert report['status'] == 'unknown'
    assert not report['coverage']['geometry']
    assert any('boundary edges' in reason for reason in report['reasons'])


def test_combined_report_prefers_object_specific_geometry_over_path_fallback(tmp_path):
    path = binary_mesh(tmp_path/'upright.stl', box((10,10,0),(20,.45,30)))
    report = analyze_plate_stability(path, parsed_gcode=toolpath([{'outer': [[10,10,30,10]]} for _ in range(150)]))
    assert findings(report, 'SLENDER_COMPONENT')
    assert not findings(report, 'SLENDER_TOOLPATH')
    assert report['coverage'] == {'geometry': True, 'toolpath': True}
