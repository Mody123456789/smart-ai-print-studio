"""Regression cases for Orca/Prusa GCodeProcessor semantics used by the preview."""
import math
import hashlib

import pytest

from backend.slicer.gcode_parser import parse_gcode


def parse(tmp_path, code):
    path = tmp_path / "toolpath.gcode"
    path.write_bytes(code.encode("utf-8"))
    return parse_gcode(str(path))


def test_startup_state_and_command_boundaries(tmp_path):
    result = parse(tmp_path, """G90
M82
G1 X10 Y20 E30
;LAYER_CHANGE
;Z:0.2
;TYPE:Outer wall
G1 X11 E31
G10 X80 E32
G29 X90 E33
G1 X12 E32
""")
    assert result["layers_metadata"][0]["paths"]["outer"] == [[10, 20, 11, 20], [11, 20, 12, 20]]


def test_g92_changes_origin_not_physical_position_and_ignores_comments(tmp_path):
    result = parse(tmp_path, """G90
M82
G1 X50 Y60
G92 X0 Y0 E0 ; X999 E999 are comments
;LAYER_CHANGE
;Z:0.2
;TYPE:External perimeter
G1 X5 Y0 E1
""")
    assert result["layers_metadata"][0]["paths"]["outer"] == [[50, 60, 55, 60]]


def test_relative_modes_and_units(tmp_path):
    result = parse(tmp_path, """G20
G90
M82
G1 X1 Y1
;LAYER_CHANGE
;Z:0.2
;TYPE:Perimeter
G91
G1 X0.1 E0.1
G1 Y0.1 E0.1
G90
M83
G1 X1.2 E0.1
G21
G1 X31 E1
""")
    assert result["layers_metadata"][0]["paths"]["inner"] == [
        [25.4, 25.4, 27.94, 25.4], [27.94, 25.4, 27.94, 27.94],
        [27.94, 27.94, 30.48, 27.94], [30.48, 27.94, 31, 27.94],
    ]


@pytest.mark.parametrize("command,expected_y", [("G3", 10), ("G2", -10)])
def test_ij_arcs_follow_circle_instead_of_endpoint_chord(tmp_path, command, expected_y):
    result = parse(tmp_path, f"""M83
G1 X10 Y0
;LAYER_CHANGE
;Z:0.2
;TYPE:Outer wall
{command} X-10 Y0 I-10 J0 E1
""")
    segments = result["layers_metadata"][0]["paths"]["outer"]
    assert len(segments) > 20
    assert segments[0][:2] == [10, 0]
    assert segments[-1][2:] == [-10, 0]
    assert max(abs(math.hypot(s[0], s[1]) - 10) for s in segments) < 0.002
    ys = [s[1] for s in segments] + [segments[-1][3]]
    assert (max(ys) if expected_y > 0 else min(ys)) == pytest.approx(expected_y, abs=0.02)


def test_radius_long_arc_and_full_circle_helical_metadata(tmp_path):
    result = parse(tmp_path, """M83
G1 X10 Y0 Z0.2
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;TYPE:Outer wall
;WIDTH:0.61
G3 X0 Y10 R-10 E1
G2 X0 Y10 Z0.4 I0 J-10 E2
""")
    layer = result["layers_metadata"][0]
    segments = layer["paths"]["outer"]
    metadata = layer["path_metadata"]["outer"]
    assert len(segments) > 90
    assert min(s[0] for s in segments) < -9.9
    assert len(metadata) == len(segments)
    assert metadata[0][:2] == [0.61, 0.2]
    assert metadata[0][2] == pytest.approx(0.2)
    assert metadata[-1][3] == pytest.approx(0.4)
    assert [m[4] for m in metadata] == list(range(len(metadata)))


def test_prusa_roles_width_and_chronological_sequence(tmp_path):
    result = parse(tmp_path, """M83
G1 X10 Y10
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;TYPE:Support material
;WIDTH:0.5
G1 X20 E1
;TYPE:Top solid infill
;WIDTH:0.32
G1 Y20 E1
;TYPE:External perimeter
G1 X10 E1
;LAYER_CHANGE
;Z:0.4
;TYPE:Perimeter
G1 Y10 E1
""")
    assert result["total_layers"] == 2
    layer = result["layers_metadata"][0]
    assert layer["paths"]["support"] == [[10, 10, 20, 10]]
    assert layer["path_metadata"]["support"][0][:5] == [0.5, 0.2, 0.2, 0.2, 0]
    assert layer["path_metadata"]["top"][0][:2] == [0.32, 0.2]
    assert layer["path_metadata"]["outer"][0][4] == 2


def test_missing_statistics_remain_unknown(tmp_path):
    result = parse(tmp_path, "M83\n;LAYER_CHANGE\n;Z:0.2\nG1 X10 E1\n")
    assert result["estimated_time_seconds"] is None
    assert result["estimated_time_human"] == "—"


def test_plain_marlin_without_annotations_uses_physical_extrusion_layers(tmp_path):
    result = parse(tmp_path, """G21
G90
M83
G1 X10 Y10 Z0.2
G1 X20 E1
G1 Z0.4
G1 Y20 E1
""")
    assert result["total_layers"] == 2
    assert result["layers_metadata"][0]["paths"]["solid"] == [[10, 10, 20, 10]]
    assert result["layers_metadata"][1]["z"] == pytest.approx(0.4)


def test_compact_commands_and_retractions_preserve_filament_statistics(tmp_path):
    result = parse(tmp_path, """G21
G90
M83
G1X10Y10Z.2
;LAYER_CHANGE
;Z:0.2
;TYPE:Outer wall
G1X20E1
G1E-5
G1E5
G1Y20E1
""")
    assert result["extruded_mm_parsed"] == 2
    assert len(result["layers_metadata"][0]["paths"]["outer"]) == 2


def test_recovery_motion_is_not_deposition_and_partial_recovery_is_trimmed(tmp_path):
    result = parse(tmp_path, """G90
M83
G1 X10 Y10 Z0.2
;LAYER_CHANGE
;Z:0.2
;TYPE:Outer wall
G1 E-2
G1 X20 E1
G1 X30 E2
""")
    layer = result["layers_metadata"][0]
    assert layer["paths"]["outer"] == [[25, 10, 30, 10]]
    assert layer["e_total"] == pytest.approx(1)
    assert result["dimensions"]["min_x"] == 25
    assert layer["path_metadata"]["outer"][0][7] == pytest.approx(1)


def test_e_only_purge_counts_filament_without_fabricating_geometry(tmp_path):
    result = parse(tmp_path, "M83\nG1 E3\nG1 E-1\nG1 E1\n")
    assert result["extruded_mm_parsed"] == 3
    assert result["total_layers"] == 0


def test_model_bounds_exclude_support_and_brim_and_include_bead_width(tmp_path):
    result = parse(tmp_path, """G90
M83
G1 X10 Y20 Z0.2
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;WIDTH:0.4
;TYPE:Outer wall
G1 X30 E1
G1 Y40 E1
;TYPE:Brim
G1 X50 E1
;TYPE:Support
G1 Y60 E1
""")
    model = result["model_dimensions"]
    assert model == {"min_x": 9.8, "max_x": 30.2, "min_y": 19.8, "max_y": 40.2,
                     "min_z": 0, "max_z": 0.2, "width": 20.4, "depth": 20.4, "height": 0.2}
    assert result["deposition_dimensions"]["max_x"] == 50.2
    assert result["deposition_dimensions"]["max_y"] == 60.2
    # Keep existing centerline dimensions compatible with earlier consumers.
    assert result["dimensions"]["max_x"] == 50


def test_helical_z_bounds_follow_motion_not_only_layer_annotation(tmp_path):
    result = parse(tmp_path, """M83
G1 X10 Y0 Z0.2
;LAYER_CHANGE
;Z:0.2
;HEIGHT:0.2
;TYPE:Outer wall
G3 X10 Y0 Z0.6 I-10 J0 E2
""")
    assert result["dimensions"]["max_z"] == pytest.approx(0.6)
    assert result["model_dimensions"]["max_z"] == pytest.approx(0.6)


def test_raw_source_positions_modal_feed_and_embedded_preview_configuration(tmp_path):
    code = """; HEADER_BLOCK_START
; generated by OrcaSlicer 2.5.2
; filament_density: 1.27
; filament_diameter: 2.85
; HEADER_BLOCK_END
; CONFIG_BLOCK_START
; printable_area = 10x20,110x20,110x120,10x120
; printable_height = 180
; nozzle_diameter = 0.6
; layer_height = 0.3
; filament_type = PETG
; outer_wall_speed = 40
; CONFIG_BLOCK_END
M104 S205
M140 S60
G21
G90
M83
G1 X10 Y20 Z0.3 F1800
;LAYER_CHANGE
;Z:0.3
;HEIGHT:0.3
;TYPE:Outer wall
;WIDTH:0.6
G1 X20 E1
G1 Y30 E2 F1200
;LAYER_CHANGE
;Z:0.6
G1 Z0.6 F2400
G1 X10 E1 F1500
M104 S0
M140 S0
"""
    result = parse(tmp_path, code)
    lines = code.splitlines()
    first, second = result["layers_metadata"]
    assert result["source_line_count"] == len(lines)
    assert result["gcode_metadata"]["line_count"] == len(lines)
    assert result["gcode_metadata"]["generator"] == "generated by OrcaSlicer 2.5.2"
    assert result["gcode_metadata"]["sha256"] == hashlib.sha256(code.encode("utf-8")).hexdigest()
    assert (tmp_path / "toolpath.gcode").read_bytes() == code.encode("utf-8")
    assert result["gcode_metadata"]["extrusion_move_count"] == 3
    assert first["source_line_start"] == lines.index(";LAYER_CHANGE") + 1
    assert first["source_line_end"] == lines.index("G1 Y30 E2 F1200") + 1
    assert second["source_line_end"] == len(lines)
    assert first["path_metadata"]["outer"][0][5:] == [lines.index("G1 X20 E1") + 1, 1800, 1]
    assert first["path_metadata"]["outer"][1][6] == 1200
    assert result["slicer_config"]["filament_type"] == "PETG"
    assert result["preview_config"]["bed_x"] == 100
    assert result["preview_config"]["bed_y"] == 100
    assert result["preview_config"]["bed_z"] == 180
    assert result["preview_config"]["nozzle_diameter"] == 0.6
    assert result["preview_config"]["layer_height"] == 0.3
    assert result["preview_config"]["filament_diameter"] == 2.85
    assert result["preview_config"]["filament_type"] == "PETG"
    assert result["bed_dimensions"]["min_x"] == 10
    assert result["bed_dimensions"]["min_y"] == 20
    assert result["temperature_commands"][0] == {
        "source_line": lines.index("M104 S205") + 1, "command": "M104", "heater": "tool0",
        "target": 205, "wait": False,
    }


def test_arc_segments_refer_to_their_single_original_line(tmp_path):
    code = "M83\nG1 X10 Z0.2 F1200\n;LAYER_CHANGE\n;Z:0.2\nG3 X-10 I-10 E2\n"
    result = parse(tmp_path, code)
    metadata = result["layers_metadata"][0]["path_metadata"]["solid"]
    assert len(metadata) > 20
    assert {entry[5] for entry in metadata} == {5}
    assert sum(entry[7] for entry in metadata) == pytest.approx(2, abs=0.0001)


def test_z_only_annotations_create_distinct_layers_and_bom_is_supported(tmp_path):
    result = parse(tmp_path, "\ufeffM83\nG1 X10 Z0.2\n;Z:0.2\nG1 X20 E1\n;Z:0.4\nG1 Z0.4\nG1 Y20 E1\n")
    assert result["total_layers"] == 2
    assert [layer["z"] for layer in result["layers_metadata"]] == [0.2, 0.4]


def test_crlf_and_blank_lines_keep_original_source_positions(tmp_path):
    code = "\ufeffM83\r\n\r\nG1 X10 Z0.2\r\n;Z:0.2\r\nG1 X20 E1\r\n"
    result = parse(tmp_path, code)
    assert result["source_line_count"] == 5
    assert result["layers_metadata"][0]["path_metadata"]["solid"][0][5] == 5
    assert result["gcode_metadata"]["sha256"] == hashlib.sha256(code.encode("utf-8")).hexdigest()


@pytest.mark.parametrize("prefix,arc", [
    ("G18", "G2 X10 Z0.2 I5 K0 E1"),
    ("G17", "G2 X10 Y0 R1 E1"),
    ("G17", "G2 X10 Y0 I0 J1 E1"),
])
def test_unsupported_or_invalid_arcs_warn_instead_of_showing_fabricated_paths(tmp_path, prefix, arc):
    result = parse(tmp_path, f"M83\nG1 Z0.2\n;LAYER_CHANGE\n;Z:0.2\n{prefix}\n{arc}\n")
    assert not any(result["layers_metadata"][0]["paths"].values())
    assert result["warnings"]
    assert result["warnings"][0]["source_line"] == 6
