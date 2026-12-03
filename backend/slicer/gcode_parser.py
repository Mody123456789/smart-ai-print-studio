"""
Orca/Prusa G-code preview adapter.

Parses the G-code produced by the real OrcaSlicer CLI into the per-layer
toolpath structure used by the Preview workspace.  This is not a synthetic
generator: every segment comes from an actual Orca extrusion move, grouped by
Orca's own `;TYPE:` feature annotations and `;LAYER_CHANGE` / `;Z:` markers.

Positioning and arc calculations follow Orca's AGPL-3.0 GCodeProcessor.cpp
and Geometry/ArcWelder.hpp (vendored in .vendor/OrcaSlicer). This Python
adapter is not the native processor. Segment format remains [x1,y1,x2,y2];
parallel path_metadata entries are
[width,height,z1,z2,sequence,source_line,feedrate_mm_min,deposited_mm].
Unknown roles append their original TYPE label as an optional ninth item.
Source lines are 1-based positions in the original, unmodified file.
"""
from __future__ import annotations

import hashlib
import math
import os
import re
from typing import Any, Dict, List, Optional

_ROLE_MAP = {
    "external perimeter": "outer",
    "overhang perimeter": "overhang",
    "perimeter": "inner",
    "internal infill": "infill",
    "top solid infill": "top",
    "bottom solid infill": "bottom",
    "bridge infill": "bridge",
    "internal bridge infill": "internalBridge",
    "gap fill": "gap",
    "skirt/brim": "brim",
    "support material": "support",
    "support material interface": "supportInterface",
    "outer wall": "outer",
    "overhang wall": "overhang",
    "inner wall": "inner",
    "sparse infill": "infill",
    "gap infill": "gap",
    "internal solid infill": "solid",
    "solid infill": "solid",
    "top surface": "top",
    "bottom surface": "bottom",
    "bridge": "bridge",
    "internal bridge": "internalBridge",
    "ironing": "ironing",
    "skirt": "brim",
    "brim": "brim",
    "support": "support",
    "support interface": "supportInterface",
    "support transition": "supportInterface",
    "custom": None,
}

# Keep the original six keys available while storing each extrusion only once.
_FEATURE_KEYS = (
    "outer", "inner", "infill", "solid", "brim", "support", "overhang",
    "bridge", "internalBridge", "supportInterface", "gap", "top", "bottom", "ironing", "other",
)
_EMPTY_PATHS = lambda: {role: [] for role in _FEATURE_KEYS}

_TIME_RE = re.compile(r"(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?", re.IGNORECASE)
_COMMAND_RE = re.compile(r"^(?:N\d+\s*)?([GMT]\d+(?:\.\d+)?)", re.IGNORECASE)
_PARAM_RE = re.compile(r"([A-Z])\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))", re.IGNORECASE)
_ARC_TOLERANCE = 0.0125  # GCodeProcessor / ArcWelder drawing deviation, mm.
_MODEL_ROLES = set(_FEATURE_KEYS) - {"brim", "support", "supportInterface"}
_SOLID_ROLES = {"solid", "top", "bottom", "bridge", "internalBridge", "ironing"}
_CONFIG_RE = re.compile(r"^;\s*([a-z][a-z0-9_]*)\s*=\s*(.*?)\s*$", re.IGNORECASE)
_HEADER_RE = re.compile(r"^;\s*([a-z][a-z0-9_]*)\s*:\s*(.*?)\s*$", re.IGNORECASE)


def _arc_points(start, end, params, clockwise, scale):
    """Port of ArcWelder::arc_center and arc_discretization_steps (XY plane)."""
    x, y, z = start
    nx, ny, nz = end
    if "R" in params:
        radius = params["R"] * scale
        dx, dy = nx - x, ny - y
        q2 = dx * dx + dy * dy
        if not q2 or not radius or q2 > 4 * radius * radius + 1e-8:
            raise ValueError("arc radius cannot reach its endpoint")
        t = math.sqrt(max(0.0, radius * radius / q2 - 0.25))
        sign = 1.0 if (radius > 0) == (not clockwise) else -1.0
        cx, cy = (x + nx) / 2 - sign * dy * t, (y + ny) / 2 + sign * dx * t
    elif "I" in params or "J" in params:
        cx, cy = x + params.get("I", 0) * scale, y + params.get("J", 0) * scale
    else:
        raise ValueError("arc has no I/J center offset or R radius")
    ax, ay, bx, by = x - cx, y - cy, nx - cx, ny - cy
    radius = math.hypot(ax, ay)
    if radius < 1e-9:
        raise ValueError("arc radius is zero")
    if abs(math.hypot(bx, by) - radius) > max(0.05, radius * 0.001):
        raise ValueError("arc endpoint is inconsistent with its center")
    if math.hypot(nx - x, ny - y) < 1e-6:
        angle = -math.tau if clockwise else math.tau
    else:
        angle = math.atan2(ax * by - ay * bx, ax * bx + ay * by)
        if angle < 0:
            angle += math.tau
        if clockwise:
            angle -= math.tau
    deviation_radius = radius - _ARC_TOLERANCE
    if deviation_radius < 1e-6:
        steps = 1 if abs(angle) < math.pi or radius * (1 + math.cos(math.pi - abs(angle) / 2)) < _ARC_TOLERANCE else 2
    else:
        step_angle = 2 * math.acos(max(-1.0, min(1.0, deviation_radius / radius)))
        if not step_angle:
            raise ValueError("arc radius exceeds preview precision")
        steps = max(1, math.ceil(abs(angle) / step_angle))
    if steps > 100000:
        raise ValueError("arc requires more than 100000 preview segments")
    points = []
    for i in range(1, steps):
        theta = angle * i / steps
        points.append((cx + ax * math.cos(theta) - ay * math.sin(theta),
                       cy + ax * math.sin(theta) + ay * math.cos(theta),
                       z + (nz - z) * i / steps))
    points.append(end)  # Exact endpoint, as in the native processor.
    return points


def _as_float(value: str, default: float = 0.0) -> float:
    try:
        result = float(value)
        return result if math.isfinite(result) else default
    except (TypeError, ValueError):
        return default


def _parse_time(text: str) -> Optional[int]:
    text = (text or "").strip()
    if not text:
        return None
    m = _TIME_RE.search(text)
    if not m:
        return None
    h, mi, s = (int(x) if x else 0 for x in m.groups())
    return h * 3600 + mi * 60 + s


def _human_time(seconds: Optional[float]) -> str:
    if not seconds or seconds <= 0:
        return "—"
    total = int(round(seconds))
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    if h:
        return f"{h}h {m}m {s}s"
    if m:
        return f"{m}m {s}s"
    return f"{s}s"


def _round(v: float, nd: int = 3) -> float:
    return round(v, nd)


def _dimensions(bounds) -> Dict[str, float]:
    """Format [min_x,min_y,min_z,max_x,max_y,max_z] without non-finite values."""
    if not all(math.isfinite(v) for v in bounds):
        bounds = [0.0] * 6
    return {
        "min_x": _round(bounds[0], 2), "max_x": _round(bounds[3], 2),
        "min_y": _round(bounds[1], 2), "max_y": _round(bounds[4], 2),
        "min_z": _round(bounds[2], 2), "max_z": _round(bounds[5], 2),
        "width": _round(max(0.0, bounds[3] - bounds[0]), 2),
        "depth": _round(max(0.0, bounds[4] - bounds[1]), 2),
        "height": _round(max(0.0, bounds[5] - bounds[2]), 2),
    }


def _preview_settings(source: Dict[str, str], header: Dict[str, str], cfg: Dict[str, Any]):
    """Recover display settings from the file, rather than a previous slicing request."""
    values = {**header, **source}
    preview: Dict[str, Any] = {}
    numeric = {
        "nozzle_diameter": ("nozzle_diameter",), "layer_height": ("layer_height",),
        "initial_layer_height": ("initial_layer_print_height", "first_layer_height"),
        "filament_diameter": ("filament_diameter",), "filament_density": ("filament_density",),
        "line_width": ("line_width", "extrusion_width"),
        "nozzle_temp_initial": ("nozzle_temperature_initial_layer", "first_layer_temperature"),
        "nozzle_temp_other": ("nozzle_temperature", "temperature"),
        "bed_temp_initial": ("first_layer_bed_temperature", "hot_plate_temp_initial_layer"),
        "bed_temp_other": ("bed_temperature", "hot_plate_temp"),
        "speed_outer_wall": ("outer_wall_speed", "external_perimeter_speed"),
        "speed_inner_wall": ("inner_wall_speed", "perimeter_speed"),
        "speed_infill": ("sparse_infill_speed", "infill_speed"),
        "speed_travel": ("travel_speed",),
    }
    for target, keys in numeric.items():
        for key in keys:
            raw = str(values.get(key, "")).strip().split(";")[0].split(",")[0].strip('"')
            number = _as_float(raw, -1.0)
            if number >= 0 and raw:
                preview[target] = number
                break
        if target not in preview and target in cfg:
            preview[target] = cfg[target]
    for target, keys in {
        "printer_name": ("printer_settings_id", "printer_model"),
        "filament_type": ("filament_type",),
        "filament_color": ("filament_colour", "filament_color"),
        "gcode_flavor": ("gcode_flavor",),
    }.items():
        raw = next((str(values[key]).strip().split(";")[0].strip('"') for key in keys if values.get(key)), None)
        if raw:
            preview[target] = raw
        elif target in cfg:
            preview[target] = cfg[target]

    shape = values.get("printable_area") or values.get("bed_shape") or ""
    polygon = [(float(x), float(y)) for x, y in re.findall(
        r"([-+]?(?:\d+(?:\.\d*)?|\.\d+))x([-+]?(?:\d+(?:\.\d*)?|\.\d+))", str(shape))]
    bed: Optional[Dict[str, float]] = None
    if (len(polygon) >= 3 and all(math.isfinite(v) for point in polygon for v in point)
            and max(p[0] for p in polygon) > min(p[0] for p in polygon)
            and max(p[1] for p in polygon) > min(p[1] for p in polygon)):
        xs, ys = zip(*polygon)
        bed = {"x": max(xs) - min(xs), "y": max(ys) - min(ys),
               "min_x": min(xs), "max_x": max(xs), "min_y": min(ys), "max_y": max(ys)}
        preview.update(bed_x=bed["x"], bed_y=bed["y"])
    elif cfg.get("bed_x") and cfg.get("bed_y"):
        bed = {"x": _as_float(cfg["bed_x"]), "y": _as_float(cfg["bed_y"]), "min_x": 0.0, "min_y": 0.0,
               "max_x": _as_float(cfg["bed_x"]), "max_y": _as_float(cfg["bed_y"])}
        preview.update(bed_x=bed["x"], bed_y=bed["y"])
    bed_z = _as_float(values.get("printable_height", cfg.get("bed_z")), 0.0)
    if bed_z > 0:
        preview["bed_z"] = bed_z
        if bed is not None:
            bed["z"] = bed_z
    return preview, bed


def parse_gcode(
    gcode_path: str,
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Parse a real G-code file into preview layers and print statistics."""
    cfg = dict(config or {})
    header: Dict[str, str] = {}
    slicer_config: Dict[str, str] = {}
    source_line_count = 0
    annotated_layers = False
    # This pass reads metadata even when Orca places CONFIG_BLOCK at the end.
    with open(gcode_path, "r", encoding="utf-8-sig") as f:
        for raw in f:
            source_line_count += 1
            line = raw.strip()
            annotated_layers |= line.startswith((";LAYER_CHANGE", ";LAYER:", ";Z:"))
            setting = _CONFIG_RE.match(line)
            if setting:
                slicer_config[setting.group(1).lower()] = setting.group(2)
            value = _HEADER_RE.match(line)
            if value and value.group(1).lower() in {"filament_density", "filament_diameter", "max_z_height", "filament"}:
                header[value.group(1).lower()] = value.group(2)
    preview_config, bed_dimensions = _preview_settings(slicer_config, header, cfg)
    density = _as_float(preview_config.get("filament_density"), 1.24) or 1.24
    default_layer_height = _as_float(preview_config.get("layer_height"), 0.2) or 0.2
    digest = hashlib.sha256()
    with open(gcode_path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    layers: List[Dict[str, Any]] = []
    warnings: List[Dict[str, Any]] = []
    temperature_commands: List[Dict[str, Any]] = []
    source_line = 0
    feedrate = 0.0
    arc_plane = "G17"
    relative_arc_centers = True
    motion_command_count = extrusion_move_count = arc_count = 0

    cur: Optional[Dict[str, Any]] = None
    abs_e = True
    abs_xyz = True
    scale = 1.0
    origin = [0.0, 0.0, 0.0]
    z_known = False
    e_pos = 0.0
    retract_debt = 0.0
    sequence = 0
    extruded_total = 0.0
    x = y = z = 0.0
    # Unannotated Marlin keeps its historical generic-solid interpretation.
    current_type = "Solid infill"
    current_width = 0.0
    layer_height = default_layer_height

    center_bounds = [float("inf")] * 3 + [float("-inf")] * 3
    deposition_bounds = list(center_bounds)
    model_bounds = list(center_bounds)

    def warn(message: str) -> None:
        warnings.append({"source_line": source_line, "message": message})

    def start_layer(at_z: Optional[float] = None) -> Dict[str, Any]:
        if layers:
            layers[-1]["source_line_end"] = max(layers[-1]["source_line_start"], source_line - 1)
        layer = {
            "layer": len(layers) + 1,
            "layer_number": len(layers) + 1,
            "z": at_z,
            "z_height": at_z,
            "e_total": 0.0,
            "is_solid": False,
            "type_breakdown": [],
            "contours": [],
            "paths": _EMPTY_PATHS(),
            "path_metadata": _EMPTY_PATHS(),
            "bbox": None,
            "line_width": current_width or _as_float(preview_config.get("line_width"), 0.45) or 0.45,
            "layer_height": layer_height,
            "wall_loops": 0,
            "infill_pattern": cfg.get("infill_pattern", ""),
            "infill_density": cfg.get("infill_density", 0),
            "support_enabled": False,
            "has_brim": False,
            "source_line_start": source_line,
            "source_line_end": source_line_count,
        }
        layers.append(layer)
        return layer

    def add_segment(start, end, role: str, deposited: float) -> None:
        nonlocal sequence
        x0, y0, z0 = start
        x1, y1, z1 = end
        if math.dist(start, end) < 1e-6:
            return
        seg = [_round(x0), _round(y0), _round(x1), _round(y1)]
        buckets = cur["paths"]  # type: ignore[index]
        buckets[role].append(seg)
        width = current_width or cur["line_width"]
        metadata = [_round(width, 5),
            _round(layer_height, 5), _round(z0, 5), _round(z1, 5), sequence,
            source_line, _round(feedrate, 5), _round(deposited, 8)]
        if role == "other":
            metadata.append(current_type)
        cur["path_metadata"][role].append(metadata)
        sequence += 1
        for idx, (a, b) in enumerate(zip(start, end)):
            lo, hi = min(a, b), max(a, b)
            # Z coordinates are the top of the deposited layer; XY are bead centers.
            center_lo = lo - layer_height if idx == 2 else lo
            center_bounds[idx] = min(center_bounds[idx], center_lo)
            center_bounds[idx + 3] = max(center_bounds[idx + 3], hi)
            bead_lo = center_lo if idx == 2 else lo - width / 2
            bead_hi = hi if idx == 2 else hi + width / 2
            deposition_bounds[idx] = min(deposition_bounds[idx], bead_lo)
            deposition_bounds[idx + 3] = max(deposition_bounds[idx + 3], bead_hi)
            if role in _MODEL_ROLES:
                model_bounds[idx] = min(model_bounds[idx], bead_lo)
                model_bounds[idx + 3] = max(model_bounds[idx + 3], bead_hi)

    with open(gcode_path, "r", encoding="utf-8-sig") as f:
        # Orca/Prusa comments are authoritative when present. Plain Marlin files
        # have none, so infer a layer only from an actual depositing move at Z.
        for source_line, raw in enumerate(f, 1):
            line = raw.strip()
            if not line:
                continue

            if line.startswith(";"):
                # --- metadata / annotations -------------------------------
                if line.startswith(";LAYER_CHANGE") or line.startswith(";LAYER:"):
                    cur = start_layer(None)
                    continue
                if line.startswith(";Z:"):
                    val = _as_float(line[3:].strip(), z)
                    if cur is None or (cur["z"] is not None and abs(val - cur["z"]) > 1e-5 and any(cur["paths"].values())):
                        cur = start_layer(val)
                    cur["z"] = _round(val)
                    cur["z_height"] = _round(val)
                    if not z_known:
                        z = val
                    continue
                if line.startswith(";HEIGHT:"):
                    layer_height = _as_float(line[8:].strip(), layer_height)
                    if cur is not None:
                        cur["layer_height"] = _round(layer_height)
                    continue
                if line.startswith(";WIDTH:"):
                    current_width = _as_float(line[7:].strip(), current_width)
                    continue
                if line.startswith(";TYPE:"):
                    current_type = line[6:].strip()
                    continue
                if line.startswith("; total layer number:"):
                    header["total_layer_number"] = line.split(":", 1)[1].strip()
                    continue
                if line.startswith("; filament used [mm]"):
                    header["filament_mm"] = line.split("=", 1)[-1].strip()
                    continue
                if line.startswith("; filament used [cm3]"):
                    header["filament_cm3"] = line.split("=", 1)[-1].strip()
                    continue
                if line.startswith("; total filament used [g]"):
                    header["filament_g"] = line.split("=", 1)[-1].strip()
                    continue
                if line.startswith("; estimated printing time"):
                    header["estimated_time"] = line.split("=", 1)[-1].strip()
                    continue
                if line.startswith("; generated by"):
                    header["generator"] = line.lstrip("; ").strip()
                    continue
                continue

            # --- G-code commands ------------------------------------------
            code = re.sub(r"\([^)]*\)", "", line.split(";", 1)[0]).split("*", 1)[0].strip()
            match = _COMMAND_RE.match(code)
            if not match:
                continue
            command = match.group(1).upper()
            params = {key.upper(): float(value) for key, value in _PARAM_RE.findall(code[match.end():])}
            if not all(math.isfinite(value) for value in params.values()):
                warn("Command contains a non-finite numeric parameter and was not rendered")
                continue
            if command in ("M104", "M109", "M140", "M190"):
                target = params.get("S", params.get("R"))
                if target is not None:
                    temperature_commands.append({
                        "source_line": source_line, "command": command,
                        "heater": "bed" if command in ("M140", "M190") else f"tool{int(params.get('T', 0))}",
                        "target": target, "wait": command in ("M109", "M190"),
                    })
                continue
            if command in ("G17", "G18", "G19"):
                arc_plane = command
                continue
            if command in ("G90.1", "G91.1"):
                relative_arc_centers = command == "G91.1"
                continue
            if command in ("G5", "G5.1"):
                warn(f"{command} spline motion is not rendered by this preview")
                continue
            if command == "M82":
                abs_e = True
                continue
            if command == "M83":
                abs_e = False
                continue
            if command in ("G90", "G91"):
                abs_xyz = command == "G90"
                continue
            if command in ("G20", "G21"):
                scale = 25.4 if command == "G20" else 1.0
                continue
            if command == "G92":
                for idx, key in enumerate("XYZ"):
                    if key in params:
                        origin[idx] = (x, y, z)[idx] - params[key] * scale
                if "E" in params:
                    e_pos = params["E"] * scale
                elif not params:
                    origin = [x, y, z]
                continue
            if command == "G28":
                axes = [key for key in "XYZ" if key in code[match.end():].upper()] or list("XYZ")
                if "X" in axes:
                    x = 0.0
                if "Y" in axes:
                    y = 0.0
                if "Z" in axes:
                    z = 0.0
                    z_known = True
                continue
            if command not in ("G0", "G00", "G1", "G01", "G2", "G02", "G3", "G03"):
                continue
            motion_command_count += 1
            if "F" in params:
                feedrate = params["F"] * scale
            old = (x, y, z)
            target = list(old)
            for idx, key in enumerate("XYZ"):
                if key in params:
                    target[idx] = params[key] * scale + (origin[idx] if abs_xyz else old[idx])
            nx, ny, nz = target
            if "Z" in params:
                z_known = True
            delta_e = 0.0
            if "E" in params:
                # Orca extract_absolute_position_on_axis: global-relative OR E-relative.
                new_e = params["E"] * scale + (e_pos if not abs_xyz or not abs_e else 0)
                delta_e = new_e - e_pos
                e_pos = new_e
            debt_before = retract_debt
            if delta_e < 0:
                retract_debt -= delta_e
            deposited = max(0.0, delta_e - retract_debt)
            if delta_e > 0:
                retract_debt = max(0.0, retract_debt - delta_e)
            is_arc = command in ("G2", "G02", "G3", "G03")
            points = [(nx, ny, nz)]
            if is_arc:
                arc_count += 1
                try:
                    if arc_plane != "G17":
                        raise ValueError(f"{arc_plane} arcs are not supported; only G17 XY arcs are rendered")
                    if not relative_arc_centers:
                        raise ValueError("G90.1 absolute arc centers are not supported")
                    points = _arc_points(old, (nx, ny, nz), params, command in ("G2", "G02"), scale)
                except (ValueError, OverflowError) as exc:
                    warn(str(exc))
                    points = []
            moved = bool(points) and (len(points) > 1 or math.dist(old, points[0]) > 1e-6)
            if deposited > 1e-6:
                extruded_total += deposited
            if moved and deposited > 1e-6:
                extrusion_move_count += 1
            if moved and deposited > 1e-6 and not annotated_layers and current_type.lower() != "custom":
                if cur is None or abs(nz - cur["z"]) > 1e-5:
                    cur = start_layer(_round(nz))
            if moved and deposited > 1e-6 and cur is not None:
                role = _ROLE_MAP.get(current_type.lower())
                if role is None and current_type.lower() != "custom":
                    role = "other"
                if role:
                    prev = old
                    lengths = []
                    for point in points:
                        lengths.append(math.dist(prev, point))
                        prev = point
                    total_length = sum(lengths)
                    recovery_length = total_length * min(1.0, debt_before / delta_e)
                    prev = old
                    for point, length in zip(points, lengths):
                        if length > 1e-9 and recovery_length < length:
                            start = tuple(a + (b - a) * recovery_length / length for a, b in zip(prev, point))
                            amount = delta_e * (length - recovery_length) / total_length
                            add_segment(start, point, role, amount)
                        recovery_length = max(0.0, recovery_length - length)
                        prev = point
                    cur["e_total"] += deposited
            x, y, z = nx, ny, nz

    # Finalise layers: bbox, roles, contours, solid flags
    total_layers = len(layers)
    for layer in layers:
        paths = layer["paths"]
        roles = [role for role, segs in paths.items() if segs]
        layer["type_breakdown"] = roles
        layer["is_solid"] = any(paths[role] for role in _SOLID_ROLES)
        layer["support_enabled"] = bool(paths["support"] or paths["supportInterface"])
        layer["has_brim"] = bool(paths["brim"])
        layer["contours"] = list(paths["outer"]) + list(paths["inner"]) + list(paths["overhang"])
        if layer["z"] is None:
            idx = max(0, layer["layer_number"] - 1)
            layer["z"] = _round((idx + 1) * (layer["layer_height"] or default_layer_height))
            layer["z_height"] = layer["z"]

        xs: List[float] = []
        ys: List[float] = []
        all_segs = []
        for segs in paths.values():
            all_segs.extend(segs)
        for seg in all_segs:
            xs.append(seg[0])
            xs.append(seg[2])
            ys.append(seg[1])
            ys.append(seg[3])
        if xs:
            layer["bbox"] = {
                "x_min": _round(min(xs)),
                "x_max": _round(max(xs)),
                "y_min": _round(min(ys)),
                "y_max": _round(max(ys)),
            }

    # --- stats ------------------------------------------------------------
    filament_mm = _as_float(header.get("filament_mm"), 0.0) or extruded_total
    filament_cm3 = _as_float(header.get("filament_cm3"), 0.0)
    if filament_cm3 <= 0 and filament_mm > 0:
        diameter = _as_float(preview_config.get("filament_diameter"), 1.75) or 1.75
        filament_cm3 = (math.pi * (diameter / 2.0) ** 2 * filament_mm) / 1000.0
    weight_g = _as_float(header.get("filament_g"), 0.0)
    if weight_g <= 0 and filament_cm3 > 0:
        weight_g = filament_cm3 * density

    est_seconds = _parse_time(header.get("estimated_time", ""))

    dimensions = _dimensions(center_bounds)
    declared_layers = int(_as_float(header.get("total_layer_number")))
    if declared_layers and declared_layers != total_layers:
        warnings.append({"source_line": None, "message": f"File declares {declared_layers} layers but {total_layers} were parsed"})

    return {
        "total_layers": total_layers,
        "layers_metadata": layers,
        "filament_mm": _round(filament_mm, 2),
        "filament_cm3": _round(filament_cm3, 2),
        "filament_weight_g": _round(weight_g, 2),
        "estimated_time_seconds": est_seconds,
        "estimated_time_human": _human_time(est_seconds),
        "dimensions": dimensions,
        "dimensions_kind": "toolpath_centerline",
        "model_dimensions": _dimensions(model_bounds),
        "deposition_dimensions": _dimensions(deposition_bounds),
        "gcode_header": header,
        "source_line_count": source_line_count,
        "slicer_config": slicer_config,
        "preview_config": preview_config,
        "bed_dimensions": bed_dimensions,
        "temperature_commands": temperature_commands,
        "warnings": warnings,
        "gcode_metadata": {
            "generator": header.get("generator"), "line_count": source_line_count,
            "size_bytes": os.path.getsize(gcode_path), "sha256": digest.hexdigest(),
            "motion_command_count": motion_command_count, "extrusion_move_count": extrusion_move_count,
            "arc_count": arc_count, "segment_count": sequence,
            "declared_layer_count": declared_layers or None,
        },
        "extruded_mm_parsed": _round(extruded_total, 2),
    }
