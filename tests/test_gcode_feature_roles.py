"""Extrusion role identity must survive Orca/Prusa preview interpretation."""
import hashlib

import pytest

from backend.slicer.gcode_parser import parse_gcode


ROLE_ALIASES = [
    ('Outer wall', 'outer'), ('External perimeter', 'outer'),
    ('Inner wall', 'inner'), ('Perimeter', 'inner'),
    ('Sparse infill', 'infill'), ('Internal infill', 'infill'),
    ('Internal solid infill', 'solid'), ('Solid infill', 'solid'),
    ('Overhang wall', 'overhang'), ('Overhang perimeter', 'overhang'),
    ('Bridge', 'bridge'), ('Bridge infill', 'bridge'),
    ('Internal Bridge', 'internalBridge'), ('Internal bridge infill', 'internalBridge'),
    ('Support', 'support'), ('Support material', 'support'),
    ('Support interface', 'supportInterface'), ('Support material interface', 'supportInterface'),
    ('Support transition', 'supportInterface'),
    ('Gap infill', 'gap'), ('Gap fill', 'gap'),
    ('Top surface', 'top'), ('Top solid infill', 'top'),
    ('Bottom surface', 'bottom'), ('Bottom solid infill', 'bottom'),
    ('Ironing', 'ironing'), ('Brim', 'brim'), ('Skirt/Brim', 'brim'), ('Skirt', 'brim'),
]


def parsed(tmp_path, content):
    path = tmp_path / 'feature-roles.gcode'
    original = content.encode('utf8')
    path.write_bytes(original)
    result = parse_gcode(str(path))
    assert path.read_bytes() == original
    assert result['gcode_metadata']['sha256'] == hashlib.sha256(original).hexdigest()
    return result


@pytest.mark.parametrize('annotation,expected', ROLE_ALIASES)
def test_slicer_roles_remain_distinct_without_duplicate_legacy_buckets(tmp_path, annotation, expected):
    result = parsed(tmp_path, f'''G90
M83
G1 X10 Y20 Z0.2
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;WIDTH:0.43
;TYPE:{annotation}
G1 X20 Y20 E1 F1234
''')
    layer = result['layers_metadata'][0]
    assert layer['paths'][expected] == [[10, 20, 20, 20]]
    assert sum(map(len, layer['paths'].values())) == 1
    assert layer['path_metadata'][expected] == [[.43, .2, .2, .2, 0, 9, 1234, 1]]
    assert layer['type_breakdown'] == [expected]
    assert result['gcode_metadata']['segment_count'] == 1


def test_unknown_roles_are_explicit_other_and_keep_the_original_source_label(tmp_path):
    result = parsed(tmp_path, '''M83
G1 X10 Y20 Z0.2
;LAYER_CHANGE
;Z:0.2
;TYPE:Vendor magic extrusion
G1 X20 E1 F1200
;TYPE:A different vendor role
G1 Y30 E2
;TYPE:Custom
G1 X90 E3
''')
    layer = result['layers_metadata'][0]
    assert len(layer['paths']['other']) == 2
    assert sum(map(len, layer['paths'].values())) == 2
    assert layer['path_metadata']['other'][0][8] == 'Vendor magic extrusion'
    assert layer['path_metadata']['other'][1][8] == 'A different vendor role'
    assert [m[5] for m in layer['path_metadata']['other']] == [6, 8]


def test_role_changes_preserve_metadata_order_widths_and_model_bounds(tmp_path):
    annotations = ['Overhang wall', 'Bridge', 'Internal Bridge', 'Top surface', 'Bottom surface', 'Ironing', 'Support interface']
    content = 'M83\nG1 X10 Y20 Z0.2\n;LAYER_CHANGE\n;Z:0.2\n;HEIGHT:0.2\n'
    for i, role in enumerate(annotations):
        content += f';TYPE:{role}\n;WIDTH:{.4 + i/100:.2f}\nG1 X{20+i} E1 F{1200+i}\n'
    result = parsed(tmp_path, content)
    layer = result['layers_metadata'][0]
    metadata = sorted((m for values in layer['path_metadata'].values() for m in values), key=lambda m: m[4])
    assert [m[4] for m in metadata] == list(range(7))
    assert [m[0] for m in metadata] == pytest.approx([.4 + i/100 for i in range(7)])
    assert [m[6] for m in metadata] == list(range(1200, 1207))
    assert [m[5] for m in metadata] == list(range(8, 27, 3))
    assert all(m[1:4] == [.2, .2, .2] and m[7] == 1 for m in metadata)
    assert layer['is_solid'] and layer['support_enabled']
    assert result['model_dimensions']['max_x'] == pytest.approx(25.23)
    assert result['deposition_dimensions']['max_x'] == pytest.approx(26.23)
    assert result['gcode_metadata']['segment_count'] == 7
