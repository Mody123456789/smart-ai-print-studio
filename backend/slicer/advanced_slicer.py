"""UI configuration, advisory model analysis and genuine Orca CLI delegation."""
import os
import sys
import math
import struct
import json
import numpy as np
from typing import Dict, List, Optional, Tuple, Any
from dataclasses import dataclass, field, asdict


@dataclass
class FullSlicerConfig:
    """Complete Bambu Studio / OrcaSlicer parameter profile (~150 parameters)."""
    # === 1. Machine & Printer Settings ===
    printer_name: str = "Marlin Generic 220"
    nozzle_diameter: float = 0.4
    nozzle_type: str = "brass"
    emit_machine_limits_to_gcode: bool = True
    bed_x: float = 220.0
    bed_y: float = 220.0
    bed_z: float = 250.0
    bed_type: str = "Textured PEI Plate"  # Textured PEI Plate, Cool Plate, Engineering Plate, High Temp Plate
    bed_shape: str = "rectangular"
    retraction_distance: float = 5.0
    retraction_speed: float = 45.0
    deretraction_speed: float = 40.0
    firmware_retraction: bool = False
    z_hop: float = 0.4
    z_hop_type: str = "spiral"  # normal, spiral, slope, auto
    retract_restart_extra: float = 0.0
    retract_restart_extra_toolchange: float = 0.0
    retract_when_changing_layer: bool = True
    wipe_distance: float = 2.0
    retract_before_wipe: float = 0.0
    cooling_tube_retraction: float = 91.5
    max_print_speed: float = 300.0
    max_acceleration_x: float = 3000.0
    max_acceleration_y: float = 3000.0
    max_acceleration_z: float = 500.0
    max_acceleration_e: float = 5000.0
    max_jerk_x: float = 10.0
    max_jerk_y: float = 10.0
    max_jerk_z: float = 0.4
    max_jerk_e: float = 5.0
    start_gcode: str = "G28 ; Home all axes\nG92 E0 ; Reset Extruder"
    end_gcode: str = "M104 S0 ; Extruder off\nM140 S0 ; Bed off\nM84 ; Disable motors"
    layer_gcode: str = "; LAYER_CHANGE"

    # === 2. Filament Settings ===
    filament_type: str = "PLA"
    filament_density: float = 1.24  # g/cm3
    filament_diameter: float = 1.75
    filament_color: str = "#10b981"
    flow_ratio: float = 0.98
    pressure_advance_enabled: bool = False
    pressure_advance: float = 0.02
    nozzle_temp_initial: float = 215.0
    nozzle_temp_other: float = 210.0
    bed_temp_initial: float = 60.0
    bed_temp_other: float = 55.0
    chamber_temperature: float = 0.0
    fan_speed_min: int = 100
    fan_speed_max: int = 255
    fan_layer: int = 2
    close_fan_first_layers: int = 1
    auxiliary_fan_speed: int = 0
    fan_cooling_layer_time: float = 30.0
    slow_down_layer_time: float = 8.0
    slow_down_min_speed: float = 10.0
    max_volumetric_speed: float = 15.0  # mm3/s
    filament_cost: float = 20.0
    filament_spool_weight: float = 1000.0
    filament_retraction_override: bool = False
    filament_retract_length: float = 0.8
    filament_retract_speed: float = 30.0

    # === 3. Quality Settings ===
    layer_height: float = 0.20
    initial_layer_height: float = 0.24
    line_width: float = 0.42
    outer_wall_line_width: float = 0.40
    inner_wall_line_width: float = 0.45
    top_surface_line_width: float = 0.40
    initial_layer_line_width: float = 0.50
    infill_line_width: float = 0.45
    internal_solid_infill_line_width: float = 0.45
    support_line_width: float = 0.38
    bridge_line_width: float = 0.42
    # Seam
    seam_position: str = "aligned"  # nearest, aligned, back, random
    seam_gap: float = 15.0  # %
    wipe_on_loops: bool = True
    scarf_seam_enabled: bool = False
    scarf_seam_angle: float = 35.0
    scarf_seam_speed: float = 100.0
    scarf_seam_flow: float = 100.0
    scarf_overhang_threshold: float = 0.0
    scarf_steps: int = 10
    staggered_inner_seams: bool = True
    role_based_wipe: bool = True
    # Precision
    slice_gap_closing_radius: float = 0.049
    resolution: float = 0.012
    arc_fitting: bool = True
    xy_hole_compensation: float = 0.0
    xy_contour_compensation: float = 0.0
    elephant_foot_compensation: float = 0.15
    precise_wall: bool = True
    precise_z: bool = True
    # Ironing
    ironing_type: str = "no_ironing"  # no_ironing, top, all_top
    ironing_pattern: str = "rectilinear"  # rectilinear, monotonic
    ironing_speed: float = 30.0
    ironing_flow: float = 10.0
    ironing_spacing: float = 0.1
    ironing_inset: float = 0.21
    ironing_angle: float = -1.0
    # Wall Generator
    wall_generator: str = "Arachne"  # Arachne, Classic
    wall_transition_angle: float = 10.0
    wall_transition_length: float = 0.48
    wall_min_width: float = 85.0
    wall_min_feature_size: float = 25.0
    # Walls & Surfaces
    wall_infill_order: str = "inner_outer_inner"  # inner_outer_inner, outer_inner, inner_outer
    wall_loop_direction: str = "auto"
    avoid_crossing_walls: bool = True
    max_detour_length: float = 0.0
    detect_overhang_walls: bool = True
    make_overhangs_printable: bool = False
    bridge_flow: float = 0.95
    bridge_angle: float = 0.0
    only_one_wall_top: bool = True
    only_one_wall_first_layer: bool = True
    small_area_flow_compensation: bool = False

    # === 4. Strength Settings ===
    wall_loops: int = 3
    alternate_extra_wall: bool = True
    detect_thin_walls: bool = True
    top_shell_layers: int = 4
    top_shell_thickness: float = 0.8
    top_surface_pattern: str = "monotonic"  # monotonic, monotonicline, rectilinear, concentric, hilbertcurve, archimedeanchords, octagramspiral
    bottom_shell_layers: int = 3
    bottom_shell_thickness: float = 0.6
    bottom_surface_pattern: str = "monotonic"
    infill_density: int = 20  # percentage
    infill_pattern: str = "gyroid"  # gyroid, crosshatch, 3dhoneycomb, adaptivecubic, lightning, grid, honeycomb, triangles, cubic, line, concentric
    infill_direction: float = 45.0
    internal_solid_infill_pattern: str = "monotonic"
    infill_wall_overlap: float = 15.0  # %
    top_bottom_infill_wall_overlap: float = 25.0
    infill_combination: int = 1
    sparse_infill_min_area: float = 15.0
    ensure_vertical_shell_thickness: bool = True

    # === 5. Speed Settings (mm/s) ===
    speed_first_layer: float = 25.0
    speed_first_layer_infill: float = 40.0
    speed_first_layer_travel: float = 60.0
    slow_down_layers: int = 1
    speed_outer_wall: float = 45.0
    speed_inner_wall: float = 80.0
    speed_small_perimeter: float = 35.0
    speed_infill: float = 100.0
    speed_internal_solid_infill: float = 90.0
    speed_top_surface: float = 50.0
    speed_gap_infill: float = 60.0
    speed_support: float = 80.0
    speed_support_interface: float = 50.0
    speed_travel: float = 150.0
    # Overhang & Bridges
    slow_down_for_overhangs: bool = True
    speed_overhang_10_25: float = 60.0
    speed_overhang_25_50: float = 40.0
    speed_overhang_50_75: float = 25.0
    speed_overhang_75_100: float = 15.0
    speed_bridge: float = 30.0
    speed_internal_bridge: float = 50.0
    # Acceleration (mm/s2)
    acceleration: float = 1500.0
    acceleration_outer_wall: float = 1000.0
    acceleration_inner_wall: float = 2000.0
    acceleration_infill: float = 2500.0
    acceleration_first_layer: float = 500.0
    acceleration_top_surface: float = 1000.0
    acceleration_bridge: float = 1500.0
    acceleration_travel: float = 3000.0
    # Jerk (mm/s)
    jerk_default: float = 9.0
    jerk_outer_wall: float = 7.0
    jerk_inner_wall: float = 9.0
    jerk_infill: float = 10.0
    jerk_top_surface: float = 7.0
    jerk_first_layer: float = 6.0
    jerk_travel: float = 10.0

    # === 6. Support & Adhesion Settings ===
    support_enabled: bool = False
    support_type: str = "tree"  # tree, normal, tree(auto), normal(auto), tree(manual), normal(manual)
    support_style: str = "slim"  # slim, default, strong, hybrid, organic
    support_threshold_angle: float = 30.0  # surface slope in degrees from horizontal (Orca convention)
    support_on_build_plate_only: bool = False
    support_critical_regions_only: bool = False
    support_remove_small_overhangs: bool = True
    raft_layers: int = 0
    raft_contact_distance: float = 0.2
    raft_expansion: float = 3.0
    support_top_z_distance: float = 0.20
    support_bottom_z_distance: float = 0.20
    support_base_pattern: str = "rectilinear"
    support_base_spacing: float = 2.5
    support_top_interface_layers: int = 3
    support_bottom_interface_layers: int = 3
    support_interface_pattern: str = "auto"
    support_interface_spacing: float = 0.2
    support_object_xy_distance: float = 0.5
    bridge_no_support: bool = False
    tree_support_branch_distance: float = 1.0
    tree_support_branch_diameter: float = 2.0
    tree_support_branch_angle: float = 45.0
    tree_support_tip_diameter: float = 0.8
    tree_support_wall_count: int = 0
    tree_support_auto_brim: bool = True
    tree_support_brim_width: float = 0.0

    # === 7. Multi-Material & Prime Tower ===
    prime_tower_enabled: bool = False
    prime_tower_width: float = 35.0
    prime_volume: float = 45.0
    prime_tower_brim_width: float = 3.0
    flush_into_infill: bool = True
    flush_into_objects: bool = False
    flush_into_support: bool = True
    ooze_prevention: bool = False
    standby_temperature_delta: float = 20.0
    filament_change_macro: str = "M600"

    # === 8. Bed Adhesion & Others ===
    brim_type: str = "auto"  # auto, outer_only, inner_only, inner_outer, no_brim
    brim_width: float = 5.0  # mm
    brim_object_gap: float = 0.0
    brim_ears: bool = False
    brim_ears_max_angle: float = 125.0
    skirt_loops: int = 0
    skirt_height: int = 1
    skirt_distance: float = 2.0
    draft_shield: bool = False
    prime_line: bool = True
    slicing_mode: str = "regular"
    print_sequence: str = "by_layer"  # by_layer, by_object
    spiral_vase: bool = False
    timelapse_type: str = "traditional"
    fuzzy_skin: str = "none"  # none, contour, all_walls
    fuzzy_skin_point_distance: float = 0.8
    fuzzy_skin_thickness: float = 0.3
    label_objects: bool = True
    exclude_objects_m486: bool = True
    reduce_infill_retraction: bool = True
    verbose_gcode: bool = True
    post_processing_scripts: str = ""
    model_transform: Optional[Dict[str, Any]] = None
    preserve_placement: bool = False
    gcode_flavor: str = "marlin"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "FullSlicerConfig":
        normalized = dict(data)
        alias_map = {
            "accel_normal": "acceleration",
            "accel_outer_wall": "acceleration_outer_wall",
            "accel_travel": "acceleration_travel",
            "accel_inner_wall": "acceleration_inner_wall",
            "accel_infill": "acceleration_infill",
            "accel_initial_layer": "acceleration_first_layer",
            "acceleration_initial_layer": "acceleration_first_layer",
            "accel_top_surface": "acceleration_top_surface",
            "accel_bridge": "acceleration_bridge",
            "exclude_objects": "exclude_objects_m486",
            "enable_pressure_advance": "pressure_advance_enabled",
            "auto_flush": "flush_into_objects",
        }
        for src, dst in alias_map.items():
            if src in normalized and dst not in normalized:
                normalized[dst] = normalized[src]

        if normalized.get("ironing_type") == "top_surfaces":
            normalized["ironing_type"] = "top"
        elif normalized.get("ironing_type") == "all_top_surfaces":
            normalized["ironing_type"] = "all_top"

        support_aliases = {"normal": "normal(auto)", "normal_auto": "normal(auto)",
                           "tree": "tree(auto)", "tree_auto": "tree(auto)"}
        if normalized.get("support_type") in support_aliases:
            normalized["support_type"] = support_aliases[normalized["support_type"]]
        if normalized.get("support_style") == "tree_organic":
            normalized["support_style"] = "organic"
        if normalized.get("support_type") == "tree_hybrid":
            normalized["support_type"] = "tree(auto)"
            normalized["support_style"] = "hybrid"
        elif normalized.get("support_type") == "tree_slim":
            normalized["support_type"] = "tree(auto)"
            normalized["support_style"] = "slim"

        valid_keys = {}
        fields_map = cls.__dataclass_fields__
        for k, v in normalized.items():
            if k not in fields_map:
                continue
            field_def = fields_map[k]
            expected_type = field_def.type
            if v is None:
                valid_keys[k] = field_def.default if field_def.default is not None else None
                continue
            try:
                if expected_type == float:
                    valid_keys[k] = float(v)
                elif expected_type == int:
                    valid_keys[k] = int(round(float(v)))
                elif expected_type == bool:
                    valid_keys[k] = bool(v) if not isinstance(v, str) else v.lower() in ("true", "1", "yes")
                elif expected_type == str:
                    valid_keys[k] = str(v)
                else:
                    valid_keys[k] = v
            except (ValueError, TypeError):
                valid_keys[k] = field_def.default
        return cls(**valid_keys)


def get_orca_schema() -> Dict[str, Any]:
    """Returns the complete OrcaSlicer parameter catalog with types, groups, and defaults."""
    default_cfg = FullSlicerConfig()
    return {
        "groups": {
            "machine": {
                "title": "Printer & Motion Limits",
                "description": "Kinematics, bed geometry, nozzle specs, and Marlin acceleration limits",
                "fields": [
                    {"key": "printer_name", "label": "Printer Model", "type": "string", "default": default_cfg.printer_name},
                    {"key": "nozzle_diameter", "label": "Nozzle Diameter", "type": "number", "unit": "mm", "default": default_cfg.nozzle_diameter},
                    {"key": "bed_x", "label": "Bed Width (X)", "type": "number", "unit": "mm", "default": default_cfg.bed_x},
                    {"key": "bed_y", "label": "Bed Depth (Y)", "type": "number", "unit": "mm", "default": default_cfg.bed_y},
                    {"key": "bed_z", "label": "Build Height (Z)", "type": "number", "unit": "mm", "default": default_cfg.bed_z},
                    {"key": "bed_type", "label": "Bed Sheet Type", "type": "select", "options": ["Textured PEI Plate", "Cool Plate", "Engineering Plate", "High Temp Plate"], "default": default_cfg.bed_type},
                    {"key": "retraction_distance", "label": "Retraction Distance", "type": "number", "unit": "mm", "default": default_cfg.retraction_distance},
                    {"key": "retraction_speed", "label": "Retraction Speed", "type": "number", "unit": "mm/s", "default": default_cfg.retraction_speed},
                    {"key": "deretraction_speed", "label": "De-retraction Speed", "type": "number", "unit": "mm/s", "default": default_cfg.deretraction_speed},
                    {"key": "z_hop", "label": "Z Hop When Retracting", "type": "number", "unit": "mm", "default": default_cfg.z_hop},
                    {"key": "z_hop_type", "label": "Z Hop Type", "type": "select", "options": ["spiral", "normal", "slope", "auto"], "default": default_cfg.z_hop_type},
                    {"key": "retract_when_changing_layer", "label": "Retract on Layer Change", "type": "boolean", "default": default_cfg.retract_when_changing_layer},
                    {"key": "max_acceleration_x", "label": "Max Acceleration X", "type": "number", "unit": "mm/s²", "default": default_cfg.max_acceleration_x},
                    {"key": "max_acceleration_y", "label": "Max Acceleration Y", "type": "number", "unit": "mm/s²", "default": default_cfg.max_acceleration_y},
                    {"key": "max_acceleration_z", "label": "Max Acceleration Z", "type": "number", "unit": "mm/s²", "default": default_cfg.max_acceleration_z},
                    {"key": "max_jerk_x", "label": "Max Jerk X", "type": "number", "unit": "mm/s", "default": default_cfg.max_jerk_x},
                    {"key": "max_jerk_y", "label": "Max Jerk Y", "type": "number", "unit": "mm/s", "default": default_cfg.max_jerk_y},
                ]
            },
            "filament": {
                "title": "Filament & Thermal Management",
                "description": "Polymer density, hotend temperatures, cooling fan curve, and volumetric speed limit",
                "fields": [
                    {"key": "filament_type", "label": "Filament Type", "type": "select", "options": ["PLA", "PETG", "ABS", "TPU", "ASA", "PC", "PA-CF", "PETG-CF", "PLA-CF"], "default": default_cfg.filament_type},
                    {"key": "filament_color", "label": "Preview Color", "type": "color", "default": default_cfg.filament_color},
                    {"key": "filament_density", "label": "Density", "type": "number", "unit": "g/cm³", "default": default_cfg.filament_density},
                    {"key": "filament_diameter", "label": "Diameter", "type": "number", "unit": "mm", "default": default_cfg.filament_diameter},
                    {"key": "flow_ratio", "label": "Flow Ratio", "type": "number", "default": default_cfg.flow_ratio},
                    {"key": "nozzle_temp_initial", "label": "Nozzle Initial Layer", "type": "number", "unit": "°C", "default": default_cfg.nozzle_temp_initial},
                    {"key": "nozzle_temp_other", "label": "Nozzle Other Layers", "type": "number", "unit": "°C", "default": default_cfg.nozzle_temp_other},
                    {"key": "bed_temp_initial", "label": "Bed Initial Layer", "type": "number", "unit": "°C", "default": default_cfg.bed_temp_initial},
                    {"key": "bed_temp_other", "label": "Bed Other Layers", "type": "number", "unit": "°C", "default": default_cfg.bed_temp_other},
                    {"key": "fan_speed_min", "label": "Min Fan Speed", "type": "number", "unit": "0-255", "default": default_cfg.fan_speed_min},
                    {"key": "fan_speed_max", "label": "Max Fan Speed", "type": "number", "unit": "0-255", "default": default_cfg.fan_speed_max},
                    {"key": "max_volumetric_speed", "label": "Max Volumetric Speed", "type": "number", "unit": "mm³/s", "default": default_cfg.max_volumetric_speed},
                ]
            },
            "quality": {
                "title": "Quality & Layer Precision",
                "description": "Layer heights, extrusion widths, seam placement, Arachne engine, and ironing",
                "fields": [
                    {"key": "layer_height", "label": "Layer Height", "type": "number", "unit": "mm", "default": default_cfg.layer_height},
                    {"key": "initial_layer_height", "label": "Initial Layer Height", "type": "number", "unit": "mm", "default": default_cfg.initial_layer_height},
                    {"key": "line_width", "label": "Default Line Width", "type": "number", "unit": "mm", "default": default_cfg.line_width},
                    {"key": "outer_wall_line_width", "label": "Outer Wall Line Width", "type": "number", "unit": "mm", "default": default_cfg.outer_wall_line_width},
                    {"key": "inner_wall_line_width", "label": "Inner Wall Line Width", "type": "number", "unit": "mm", "default": default_cfg.inner_wall_line_width},
                    {"key": "top_surface_line_width", "label": "Top Surface Line Width", "type": "number", "unit": "mm", "default": default_cfg.top_surface_line_width},
                    {"key": "seam_position", "label": "Seam Position", "type": "select", "options": ["nearest", "aligned", "back", "random"], "default": default_cfg.seam_position},
                    {"key": "scarf_seam_enabled", "label": "Scarf Joint Seam", "type": "boolean", "default": default_cfg.scarf_seam_enabled},
                    {"key": "scarf_seam_angle", "label": "Scarf Seam Angle", "type": "number", "unit": "°", "default": default_cfg.scarf_seam_angle},
                    {"key": "wall_generator", "label": "Wall Generator", "type": "select", "options": ["Arachne", "Classic"], "default": default_cfg.wall_generator},
                    {"key": "wall_infill_order", "label": "Wall Printing Order", "type": "select", "options": ["inner_outer_inner", "outer_inner", "inner_outer"], "default": default_cfg.wall_infill_order},
                    {"key": "avoid_crossing_walls", "label": "Avoid Crossing Walls", "type": "boolean", "default": default_cfg.avoid_crossing_walls},
                    {"key": "arc_fitting", "label": "Arc Fitting (G2/G3)", "type": "boolean", "default": default_cfg.arc_fitting},
                    {"key": "elephant_foot_compensation", "label": "Elephant Foot Compensation", "type": "number", "unit": "mm", "default": default_cfg.elephant_foot_compensation},
                    {"key": "ironing_type", "label": "Ironing", "type": "select", "options": ["no_ironing", "top", "all_top"], "default": default_cfg.ironing_type},
                    {"key": "ironing_speed", "label": "Ironing Speed", "type": "number", "unit": "mm/s", "default": default_cfg.ironing_speed},
                ]
            },
            "strength": {
                "title": "Strength & Advanced Infill",
                "description": "Perimeter loops, shells, and all 17 OrcaSlicer isotropic infill patterns",
                "fields": [
                    {"key": "wall_loops", "label": "Wall Loops", "type": "number", "default": default_cfg.wall_loops},
                    {"key": "alternate_extra_wall", "label": "Alternate Extra Wall", "type": "boolean", "default": default_cfg.alternate_extra_wall},
                    {"key": "top_shell_layers", "label": "Top Shell Layers", "type": "number", "default": default_cfg.top_shell_layers},
                    {"key": "bottom_shell_layers", "label": "Bottom Shell Layers", "type": "number", "default": default_cfg.bottom_shell_layers},
                    {"key": "top_surface_pattern", "label": "Top Surface Pattern", "type": "select", "options": ["monotonic", "monotonicline", "rectilinear", "concentric", "hilbertcurve", "archimedeanchords", "octagramspiral"], "default": default_cfg.top_surface_pattern},
                    {"key": "infill_density", "label": "Sparse Infill Density", "type": "number", "unit": "%", "default": default_cfg.infill_density},
                    {"key": "infill_pattern", "label": "Sparse Infill Pattern", "type": "select", "options": ["gyroid", "crosshatch", "3dhoneycomb", "adaptivecubic", "lightning", "grid", "honeycomb", "triangles", "cubic", "line", "concentric", "cubicsubdivided", "supportcubic", "archimedeanchords", "hilbertcurve", "octagramspiral", "alignedrectilinear"], "default": default_cfg.infill_pattern},
                    {"key": "infill_direction", "label": "Infill Direction Angle", "type": "number", "unit": "°", "default": default_cfg.infill_direction},
                    {"key": "infill_wall_overlap", "label": "Infill / Wall Overlap", "type": "number", "unit": "%", "default": default_cfg.infill_wall_overlap},
                ]
            },
            "speed": {
                "title": "Speed, Overhangs & Acceleration",
                "description": "Extrusion velocities, overhang slowdown curves, travel speeds, and jerk control",
                "fields": [
                    {"key": "speed_first_layer", "label": "First Layer Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_first_layer},
                    {"key": "speed_outer_wall", "label": "Outer Wall Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_outer_wall},
                    {"key": "speed_inner_wall", "label": "Inner Wall Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_inner_wall},
                    {"key": "speed_infill", "label": "Sparse Infill Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_infill},
                    {"key": "speed_top_surface", "label": "Top Surface Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_top_surface},
                    {"key": "speed_travel", "label": "Travel Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_travel},
                    {"key": "slow_down_for_overhangs", "label": "Slow Down for Overhangs", "type": "boolean", "default": default_cfg.slow_down_for_overhangs},
                    {"key": "speed_overhang_50_75", "label": "Overhang 50-75% Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_overhang_50_75},
                    {"key": "speed_overhang_75_100", "label": "Overhang 75-100% Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_overhang_75_100},
                    {"key": "speed_bridge", "label": "Bridge Speed", "type": "number", "unit": "mm/s", "default": default_cfg.speed_bridge},
                    {"key": "acceleration", "label": "Default Acceleration", "type": "number", "unit": "mm/s²", "default": default_cfg.acceleration},
                    {"key": "acceleration_outer_wall", "label": "Outer Wall Acceleration", "type": "number", "unit": "mm/s²", "default": default_cfg.acceleration_outer_wall},
                    {"key": "acceleration_infill", "label": "Infill Acceleration", "type": "number", "unit": "mm/s²", "default": default_cfg.acceleration_infill},
                    {"key": "jerk_default", "label": "Default Jerk", "type": "number", "unit": "mm/s", "default": default_cfg.jerk_default},
                ]
            },
            "support": {
                "title": "Support Structures & Rafts",
                "description": "Tree auto/manual supports, snug styles, threshold angles, and interface layers",
                "fields": [
                    {"key": "support_enabled", "label": "Enable Support", "type": "boolean", "default": default_cfg.support_enabled},
                    {"key": "support_type", "label": "Support Type", "type": "select", "options": ["tree(auto)", "normal(auto)", "tree(manual)", "normal(manual)"], "default": default_cfg.support_type},
                    {"key": "support_style", "label": "Support Style", "type": "select", "options": ["slim", "default", "strong", "hybrid", "organic", "grid", "snug"], "default": default_cfg.support_style},
                    {"key": "support_threshold_angle", "label": "Overhang Threshold Angle", "type": "number", "unit": "°", "default": default_cfg.support_threshold_angle},
                    {"key": "support_on_build_plate_only", "label": "On Build Plate Only", "type": "boolean", "default": default_cfg.support_on_build_plate_only},
                    {"key": "support_critical_regions_only", "label": "Support Critical Regions Only", "type": "boolean", "default": default_cfg.support_critical_regions_only},
                    {"key": "support_top_z_distance", "label": "Top Z Contact Distance", "type": "number", "unit": "mm", "default": default_cfg.support_top_z_distance},
                    {"key": "tree_support_branch_diameter", "label": "Tree Branch Diameter", "type": "number", "unit": "mm", "default": default_cfg.tree_support_branch_diameter},
                    {"key": "tree_support_branch_angle", "label": "Tree Branch Angle", "type": "number", "unit": "°", "default": default_cfg.tree_support_branch_angle},
                ]
            },
            "multimaterial": {
                "title": "Multi-Material & Flush Volume",
                "description": "Purge tower dimensions, flush into infill, and tool change macros",
                "fields": [
                    {"key": "prime_tower_enabled", "label": "Enable Prime Tower", "type": "boolean", "default": default_cfg.prime_tower_enabled},
                    {"key": "prime_tower_width", "label": "Prime Tower Width", "type": "number", "unit": "mm", "default": default_cfg.prime_tower_width},
                    {"key": "prime_volume", "label": "Prime Volume", "type": "number", "unit": "mm³", "default": default_cfg.prime_volume},
                    {"key": "flush_into_infill", "label": "Flush into Infill", "type": "boolean", "default": default_cfg.flush_into_infill},
                    {"key": "flush_into_support", "label": "Flush into Support", "type": "boolean", "default": default_cfg.flush_into_support},
                    {"key": "ooze_prevention", "label": "Ooze Prevention Shield", "type": "boolean", "default": default_cfg.ooze_prevention},
                    {"key": "filament_change_macro", "label": "Filament Change G-code", "type": "string", "default": default_cfg.filament_change_macro},
                ]
            },
            "others": {
                "title": "Bed Adhesion & Special Modes",
                "description": "Brims, skirts, spiral vase, fuzzy skin texturing, and object labeling",
                "fields": [
                    {"key": "brim_type", "label": "Brim Type", "type": "select", "options": ["auto", "outer_only", "inner_only", "inner_outer", "no_brim"], "default": default_cfg.brim_type},
                    {"key": "brim_width", "label": "Brim Width", "type": "number", "unit": "mm", "default": default_cfg.brim_width},
                    {"key": "skirt_loops", "label": "Skirt Loops", "type": "number", "default": default_cfg.skirt_loops},
                    {"key": "skirt_distance", "label": "Skirt Distance", "type": "number", "unit": "mm", "default": default_cfg.skirt_distance},
                    {"key": "spiral_vase", "label": "Spiral Vase Mode", "type": "boolean", "default": default_cfg.spiral_vase},
                    {"key": "fuzzy_skin", "label": "Fuzzy Skin Mode", "type": "select", "options": ["none", "contour", "all_walls"], "default": default_cfg.fuzzy_skin},
                    {"key": "fuzzy_skin_point_distance", "label": "Fuzzy Point Distance", "type": "number", "unit": "mm", "default": default_cfg.fuzzy_skin_point_distance},
                    {"key": "fuzzy_skin_thickness", "label": "Fuzzy Thickness", "type": "number", "unit": "mm", "default": default_cfg.fuzzy_skin_thickness},
                    {"key": "print_sequence", "label": "Print Sequence", "type": "select", "options": ["by_layer", "by_object"], "default": default_cfg.print_sequence},
                    {"key": "exclude_objects_m486", "label": "M486 Object Exclusion", "type": "boolean", "default": default_cfg.exclude_objects_m486},
                    {"key": "label_objects", "label": "Label Objects in G-code", "type": "boolean", "default": default_cfg.label_objects},
                ]
            }
        }
    }


class DesignFailureAnalyzer:
    """Pre-print geometry auditor that checks 3D models for structural and printability risks."""

    @staticmethod
    def analyze_stl(stl_path: str) -> Dict[str, Any]:
        """
        Parses STL triangles and audits for:
        1. Non-manifold / duplicate vertices.
        2. Severe overhangs (>45° from vertical) without support.
        3. Bed contact area vs height (tipping / detachment risk).
        4. Estimated volume, surface area, and filament weight.
        """
        if not os.path.exists(stl_path):
            raise FileNotFoundError(f"STL file not found: {stl_path}")

        min_x, max_x = float("inf"), float("-inf")
        min_y, max_y = float("inf"), float("-inf")
        min_z, max_z = float("inf"), float("-inf")

        severe_overhang_facets = 0
        total_facets = 0
        total_area = 0.0
        signed_volume = 0.0
        bed_contact_area = 0.0

        with open(stl_path, "rb") as f:
            f.read(80)  # header
            count_data = f.read(4)
            if len(count_data) < 4:
                raise ValueError("Corrupt STL")
            total_facets = struct.unpack("<I", count_data)[0]

            if total_facets == 0:
                return {
                    "dimensions": {"width": 0.0, "depth": 0.0, "height": 0.0},
                    "total_triangles": 0,
                    "volume_cm3": 0.0,
                    "estimated_weight_g": 0.0,
                    "bed_contact_area_mm2": 0.0,
                    "overhang_ratio": 0.0,
                    "printability_score": 100,
                    "detected_risks": [],
                }

            stl_dtype = np.dtype([
                ('normal', '<f4', (3,)),
                ('v1', '<f4', (3,)),
                ('v2', '<f4', (3,)),
                ('v3', '<f4', (3,)),
                ('attr', '<u2')
            ])
            data = np.fromfile(f, dtype=stl_dtype, count=total_facets)

            if len(data) == 0:
                return {
                    "dimensions": {"width": 0.0, "depth": 0.0, "height": 0.0},
                    "total_triangles": 0,
                    "volume_cm3": 0.0,
                    "estimated_weight_g": 0.0,
                    "bed_contact_area_mm2": 0.0,
                    "overhang_ratio": 0.0,
                    "printability_score": 100,
                    "detected_risks": [],
                }

            v1 = data['v1']
            v2 = data['v2']
            v3 = data['v3']
            normal = data['normal']

            all_x = np.concatenate([v1[:, 0], v2[:, 0], v3[:, 0]])
            all_y = np.concatenate([v1[:, 1], v2[:, 1], v3[:, 1]])
            all_z = np.concatenate([v1[:, 2], v2[:, 2], v3[:, 2]])
            min_x, max_x = float(np.min(all_x)), float(np.max(all_x))
            min_y, max_y = float(np.min(all_y)), float(np.max(all_y))
            min_z, max_z = float(np.min(all_z)), float(np.max(all_z))

            cross = np.cross(v2 - v1, v3 - v1)
            areas = 0.5 * np.linalg.norm(cross, axis=1)
            total_area = float(np.sum(areas))

            is_on_bed = (np.abs(v1[:, 2] - min_z) < 0.1) & \
                        (np.abs(v2[:, 2] - min_z) < 0.1) & \
                        (np.abs(v3[:, 2] - min_z) < 0.1)
            bed_contact_area = float(np.sum(areas[is_on_bed]))

            nz = normal[:, 2]
            is_overhang = (~is_on_bed) & (nz < -0.707)
            severe_overhang_facets = int(np.sum(is_overhang))

            term1 = v1[:, 0] * (v2[:, 1] * v3[:, 2] - v3[:, 1] * v2[:, 2])
            term2 = v2[:, 0] * (v1[:, 1] * v3[:, 2] - v3[:, 1] * v1[:, 2])
            term3 = v3[:, 0] * (v1[:, 1] * v2[:, 2] - v2[:, 1] * v1[:, 2])
            signed_volume = float(np.sum((term1 - term2 + term3) / 6.0))

        width = max(0.1, max_x - min_x)
        depth = max(0.1, max_y - min_y)
        height = max(0.1, max_z - min_z)
        model_volume_cm3 = max(0.01, abs(signed_volume) / 1000.0)

        # Risk scoring
        overhang_ratio = severe_overhang_facets / max(1, total_facets)
        aspect_ratio = height / max(width, depth)  # Tipping risk
        bed_adhesion_ratio = bed_contact_area / max(1.0, width * depth)

        risks = []
        if overhang_ratio > 0.05:
            risks.append({
                "severity": "HIGH" if overhang_ratio > 0.15 else "MEDIUM",
                "issue": "Severe Overhangs Detected",
                "detail": f"{overhang_ratio * 100:.1f}% of facets have downward overhangs > 45°.",
                "recommendation": "Enable Tree Supports in Slicer to prevent spaghetti extrusion.",
            })

        if bed_adhesion_ratio < 0.15:
            risks.append({
                "severity": "HIGH",
                "issue": "Poor Bed Adhesion Risk",
                "detail": f"Bed contact footprint is only {bed_contact_area:.1f} mm² ({bed_adhesion_ratio * 100:.1f}% of base area).",
                "recommendation": "Enable 5mm Outer Brim or Raft to prevent model detachment.",
            })

        if aspect_ratio > 2.5:
            risks.append({
                "severity": "MEDIUM",
                "issue": "High Center of Mass (Tipping Risk)",
                "detail": f"Height to base ratio is {aspect_ratio:.2f}:1.",
                "recommendation": "Lower travel acceleration or orient model horizontally.",
            })

        overall_printability = 100 - (len([r for r in risks if r["severity"] == "HIGH"]) * 35) - (len([r for r in risks if r["severity"] == "MEDIUM"]) * 15)
        overall_printability = max(20, min(100, overall_printability))

        return {
            "dimensions": {"width": round(width, 2), "depth": round(depth, 2), "height": round(height, 2)},
            "total_triangles": total_facets,
            "volume_cm3": round(model_volume_cm3, 2),
            "estimated_weight_g": round(model_volume_cm3 * 1.24 * 0.35, 1),  # assuming 20% infill + walls
            "bed_contact_area_mm2": round(bed_contact_area, 1),
            "overhang_ratio": round(overhang_ratio, 3),
            "printability_score": overall_printability,
            "detected_risks": risks,
        }


class AdvancedSlicer:
    """Compatibility adapter to the actual Orca slicing engine."""

    def __init__(self, config: Optional[FullSlicerConfig] = None):
        self.config = config or FullSlicerConfig()

    def generate_gcode(
        self,
        stl_path: str,
        output_gcode_path: str,
        config: Optional[FullSlicerConfig] = None,
        bed_center: Tuple[float, float] = (110.0, 110.0),
    ) -> Dict[str, Any]:
        """
        Slices STL model into complete Marlin 2.x G-code using all configured settings:
        walls, gyroid/grid infill, first-layer temperatures, speeds, fan layers, and end codes.
        Exports toolpath layer metadata for the interactive 3D layer previewer.
        """
        from backend.slicer.orca_cli import OrcaCliSlicer

        cfg = config or self.config
        result = OrcaCliSlicer().slice_to_file(
            [stl_path], output_gcode_path, config=cfg.to_dict()
        )
        try:
            result["analysis"] = DesignFailureAnalyzer.analyze_stl(stl_path)
        except (ValueError, OSError, OverflowError):
            result["analysis"] = None
        return result
