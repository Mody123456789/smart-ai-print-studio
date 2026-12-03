"""Bounded, explainable geometry and deposition checks; never a print-success score.

Meshes already use physical millimetres in the exported, baked Z-up coordinates.
Footprint/contact and toolpath overlap are explicitly labelled raster estimates.
Limits fail to Unknown rather than silently sampling away a small component.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import re
import struct
from typing import Any, Mapping

import cv2
import numpy as np

RULE_VERSION = "stability-1"
MAX_MESH_BYTES = 64 * 1024 * 1024
MAX_TRIANGLES = 500_000
MAX_COMPONENTS = 512
MAX_SEGMENTS = 500_000
MAX_LAYERS = 10_000
MAX_FINDINGS = 120
MAX_RASTER_SIDE = 2048
MAX_RASTER_CELLS = 2_000_000
MAX_RASTER_WORK = 200_000_000
MAX_SUPPORT_HISTORY_CELLS = 16_000_000
_BRIDGE = {"bridge", "internalBridge"}
_SUPPORT = {"support", "supportInterface"}
_MODEL = {"outer", "inner", "infill", "solid", "overhang", "gap", "top", "bottom", "ironing"}


class _Unavailable(ValueError):
    pass


def _cfg(config):
    if config is None:
        return {}
    if hasattr(config, "to_dict"):
        config = config.to_dict()
    if not isinstance(config, Mapping):
        raise ValueError("Effective configuration must be an object")
    return dict(config)


def _hash_config(config):
    # Hash the exact effective input, including settings not used by these rules.
    return hashlib.sha256(json.dumps(_cfg(config), sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


def _report(config=None, plate_id=None, scene_revision=None):
    return {"status": "ready", "plate_id": plate_id, "scene_revision": scene_revision,
            "mesh_sha256": None, "config_sha256": _hash_config(config),
            "findings": [], "reasons": [], "coverage": {"geometry": False, "toolpath": False},
            "summary": {"errors": 0, "warnings": 0, "infos": 0}}


def _finish(report):
    if len(report["findings"]) > MAX_FINDINGS:
        report["findings"] = report["findings"][:MAX_FINDINGS]
        report["status"] = "unknown"
        report["reasons"].append(f"Finding limit ({MAX_FINDINGS}) reached; additional locations are not shown.")
    report["summary"] = {"errors": 0, "warnings": 0, "infos": 0}
    for finding in report["findings"]:
        report["summary"][{"error": "errors", "warning": "warnings", "info": "infos"}[finding["severity"]]] += 1
    report["reasons"] = list(dict.fromkeys(report["reasons"]))
    return report


def unavailable_report(reason, config=None, plate_id=None, scene_revision=None):
    """An unavailable analysis is explicitly Unknown, with no implied clean result."""
    report = _report(config, plate_id, scene_revision)
    report.update(status="unknown", reasons=[str(reason)])
    return report


def _number(cfg, names, default, minimum=0.0, maximum=1_000_000.0):
    for name in names:
        if name not in cfg:
            continue
        value = cfg[name]
        if isinstance(value, (list, tuple)):
            value = value[0] if value else None
        try:
            value = float(value)
        except (ValueError, TypeError):
            raise ValueError(f"Invalid finite numeric setting: {name}") from None
        if not math.isfinite(value) or not minimum <= value <= maximum:
            raise ValueError(f"Setting {name} is outside the analysis range")
        return value
    return default


def _e(name, value, unit):
    return {"name": name, "value": round(float(value), 6) if isinstance(value, (float, np.floating)) else value,
            "unit": unit}


def _bounds(points):
    points = np.asarray(points).reshape(-1, 3)
    lo, hi = points.min(axis=0), points.max(axis=0)
    return {f"{side}_{axis}": round(float(values[i]), 5)
            for side, values in (("min", lo), ("max", hi)) for i, axis in enumerate("xyz")}


def _finding(code, source, severity, title, explanation, action, evidence, *, owner=None,
             component=None, bounds=None, layer=None, source_line=None):
    owner = owner or {}
    identity = f"{RULE_VERSION}:{source}:{code}:{owner.get('id')}:{component}:{layer}:{source_line}"
    result = {"id": hashlib.sha256(identity.encode()).hexdigest()[:20], "code": code, "source": source,
              "severity": severity, "title": title, "explanation": explanation, "suggested_action": action,
              "object_id": owner.get("id"), "object_name": owner.get("name"), "component_id": component,
              "evidence": evidence}
    if bounds is not None:
        result["bounds"] = bounds
    if layer is not None:
        result["affected_layers"] = {"start": layer, "end": layer}
    if source_line is not None:
        result["source_line"] = source_line
    return result


def _read_mesh(path):
    path = Path(path)
    size = path.stat().st_size
    if size > MAX_MESH_BYTES:
        raise _Unavailable(f"Mesh exceeds the {MAX_MESH_BYTES // (1024*1024)} MiB analysis limit; no triangles were sampled.")
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else None
    if count is not None and len(data) == 84 + count * 50:
        if not count:
            raise ValueError("Mesh contains no triangles")
        if count > MAX_TRIANGLES:
            raise _Unavailable(f"Mesh exceeds the {MAX_TRIANGLES} triangle analysis limit; no triangles were sampled.")
        dtype = np.dtype([("normal", "<f4", (3,)), ("vertices", "<f4", (3, 3)), ("attribute", "<u2")])
        records = np.frombuffer(data, dtype=dtype, count=count, offset=84)
        if not np.isfinite(records["normal"]).all():
            raise ValueError("Mesh contains non-finite stored normals")
        vertices = records["vertices"].astype(np.float64)
    else:
        if not data.lstrip().lower().startswith(b"solid"):
            if count is not None and count > MAX_TRIANGLES:
                raise _Unavailable(f"Declared triangle count exceeds the {MAX_TRIANGLES} triangle analysis limit.")
            raise ValueError("Malformed or truncated binary STL (triangle count and byte length disagree)")
        try:
            lines = data.decode("ascii").splitlines()
        except UnicodeDecodeError:
            raise ValueError("STL is neither valid binary nor ASCII") from None
        lines = [line.strip() for line in lines if line.strip()]
        if len(lines) < 2 or not re.match(r"^solid(?:\s|$)", lines[0], re.I) or not re.match(r"^endsolid(?:\s|$)", lines[-1], re.I):
            raise ValueError("ASCII STL requires solid and endsolid records")
        facets = lines[1:-1]
        if not facets or len(facets) % 7:
            raise ValueError("ASCII STL contains empty or malformed facet records")
        if len(facets) // 7 > MAX_TRIANGLES:
            raise _Unavailable(f"Mesh exceeds the {MAX_TRIANGLES} triangle analysis limit.")
        vertices = np.empty((len(facets)//7,3,3), dtype=np.float64)
        for i in range(0, len(facets), 7):
            record = [s.split() for s in facets[i:i+7]]
            if (len(record[0]) != 5 or [s.lower() for s in record[0][:2]] != ["facet", "normal"]
                    or [s.lower() for s in record[1]] != ["outer", "loop"]
                    or [s.lower() for s in record[5]] != ["endloop"]
                    or [s.lower() for s in record[6]] != ["endfacet"]
                    or any(len(r) != 4 or r[0].lower() != "vertex" for r in record[2:5])):
                raise ValueError("Malformed ASCII STL facet")
            if not all(math.isfinite(float(s)) for s in record[0][2:]):
                raise ValueError("Mesh contains non-finite stored normals")
            vertices[i//7] = [[float(s) for s in r[1:]] for r in record[2:5]]
    if not np.isfinite(vertices).all():
        raise ValueError("Mesh contains non-finite vertex coordinates")
    if np.max(np.abs(vertices)) > 1_000_000:
        raise _Unavailable("Mesh coordinates exceed the physical analysis range of +/-1,000,000 mm.")
    cross = np.cross(vertices[:, 1] - vertices[:, 0], vertices[:, 2] - vertices[:, 0])
    lengths = np.linalg.norm(cross, axis=1)
    if not np.any(lengths > 1e-12):
        raise ValueError("Mesh contains only degenerate, zero-area triangles")
    normals = np.divide(cross, lengths[:, None], out=np.zeros_like(cross), where=lengths[:,None] > 1e-12)
    return vertices, normals, lengths * .5, digest


def _owners(manifest, count):
    if not manifest:
        return [(0, count, {})]
    if not isinstance(manifest, list) or len(manifest) > MAX_COMPONENTS:
        raise ValueError("Invalid or excessive object manifest")
    entries = []
    for entry in manifest:
        if not isinstance(entry, dict):
            raise ValueError("Each manifest entry must be an object")
        start, size = entry.get("triangle_start"), entry.get("triangle_count")
        if not isinstance(start, int) or not isinstance(size, int) or start < 0 or size <= 0 or start + size > count:
            raise ValueError("Object manifest has an invalid triangle range")
        entries.append((start, start + size, {"id": str(entry["id"]) if entry.get("id") is not None else None,
                                             "name": str(entry["name"]) if entry.get("name") is not None else None}))
    entries.sort(key=lambda e: e[0])
    cursor = 0
    for start, end, _ in entries:
        if start != cursor:
            raise ValueError("Object manifest overlaps or does not cover every emitted triangle")
        cursor = end
    if cursor != count:
        raise ValueError("Object manifest does not cover every emitted triangle")
    return entries


def _components(triangles, topology=None):
    # Weld only coincident emitted vertices (10 nanometres in millimetre units).
    # No rotation, scale, translation, or inferred object bounding box is applied.
    _, inverse = np.unique(np.round(triangles.reshape(-1, 3), 5), axis=0, return_inverse=True)
    indices = inverse.reshape(-1, 3)
    if topology is not None:
        edges = np.sort(np.concatenate((indices[:,[0,1]], indices[:,[1,2]], indices[:,[2,0]])), axis=1)
        _, counts = np.unique(edges, axis=0, return_counts=True)
        topology["boundary_edges"] = int(np.count_nonzero(counts == 1))
        topology["nonmanifold_edges"] = int(np.count_nonzero(counts > 2))
    parent = list(range(len(triangles)))
    first = {}

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, vertices in enumerate(indices):
        for vertex in vertices:
            key = int(vertex)
            if key in first:
                a, b = root(i), root(first[key])
                if a != b:
                    parent[max(a, b)] = min(a, b)
            else:
                first[key] = i
    roots = np.fromiter((root(i) for i in range(len(triangles))), dtype=np.int64)
    unique = np.unique(roots)
    if len(unique) > MAX_COMPONENTS:
        raise _Unavailable(f"Mesh exceeds the {MAX_COMPONENTS} connected-component analysis limit.")
    order = np.argsort(roots, kind="stable")
    cuts = np.flatnonzero(np.diff(roots[order])) + 1
    return np.split(order, cuts)


def _clip_z(polygon, z, above):
    result = []
    previous = polygon[-1]
    previous_inside = previous[2] >= z if above else previous[2] <= z
    for point in polygon:
        inside = point[2] >= z if above else point[2] <= z
        if inside != previous_inside:
            t = (z - previous[2]) / (point[2] - previous[2])
            result.append(previous + t * (point - previous))
        if inside:
            result.append(point)
        previous, previous_inside = point, inside
    return np.asarray(result)


def _grid(lo, hi, minimum=.1):
    span = np.maximum(np.asarray(hi) - np.asarray(lo), minimum)
    resolution = max(minimum, float(span.max()) / (MAX_RASTER_SIDE - 4),
                     math.sqrt(float(np.prod(span)) / (MAX_RASTER_CELLS - 4 * MAX_RASTER_SIDE)))
    shape = tuple((np.ceil(span / resolution).astype(int) + 4)[::-1])
    return np.asarray(lo) - resolution, resolution, shape


def _polygon(mask, polygon, origin, resolution):
    points = np.asarray(polygon)[:, :2]
    if len(points) < 3:
        return 0
    # Pixel centres represent physical area; fixed-point coordinates avoid rounding
    # each small triangle to a full pixel before the union is constructed.
    mapped = np.rint(((points - origin) / resolution - .5) * 256).astype(np.int32)
    extent = np.ptp(mapped, axis=0) / 256 + 1
    work = int(np.prod(extent))
    cv2.fillConvexPoly(mask, mapped, 1, shift=8)
    return work


def _extent(mask, resolution):
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return 0.0, 0.0
    xy = np.column_stack((xs, ys)).astype(float)
    centered = xy - xy.mean(axis=0)
    cov = centered.T @ centered / max(1, len(xy))
    _, vectors = np.linalg.eigh(cov)
    projected = centered @ vectors
    spans = np.ptp(projected, axis=0) + np.abs(vectors).sum(axis=0)
    return float(spans.min() * resolution), len(xs) * resolution * resolution


def _geometry_component(triangles, normals, areas, cfg, owner, component, budget=None):
    points = triangles.reshape(-1, 3)
    lo, hi = points.min(axis=0), points.max(axis=0)
    height = float(hi[2] - lo[2])
    first_height = _number(cfg, ("initial_layer_height", "first_layer_height", "initial_layer_print_height"), .2, .001, 10)
    tolerance = min(.1, max(.01, first_height * .25))
    origin, resolution, shape = _grid(lo[:2], hi[:2])
    projection = np.zeros(shape, np.uint8)
    contact = np.zeros(shape, np.uint8)
    work = 0
    for triangle in triangles:
        work += _polygon(projection, triangle, origin, resolution)
        if triangle[:, 2].min() <= tolerance and triangle[:, 2].max() >= -tolerance:
            clipped = _clip_z(triangle, -tolerance, True)
            if len(clipped) >= 3:
                clipped = _clip_z(clipped, tolerance, False)
                work += _polygon(contact, clipped, origin, resolution)
        if work > MAX_RASTER_WORK:
            raise _Unavailable("Geometry raster work limit reached; complex projected faces were not sampled.")
    if budget is not None:
        budget[0] += work
        if budget[0] > MAX_RASTER_WORK:
            raise _Unavailable("Plate geometry raster work limit reached; additional components were not sampled.")
    narrow, projected_area = _extent(projection, resolution)
    contact_narrow, contact_area = _extent(contact, resolution)
    b = _bounds(points)
    evidence = [_e("height", height, "mm"), _e("contact_area_estimate", contact_area, "mm2"),
                _e("projected_area_estimate", projected_area, "mm2"),
                _e("narrow_contact_extent", contact_narrow, "mm"),
                _e("narrow_projected_extent", narrow, "mm"),
                _e("raster_resolution", resolution, "mm/pixel"), _e("bed_contact_tolerance", tolerance, "mm"),
                _e("method", "XY raster union; PCA principal extents; not a centre-of-mass calculation", "")]
    result = []

    def add(code, severity, title, explanation, action, extra=()):
        result.append(_finding(code, "geometry", severity, title, explanation, action, evidence + list(extra),
                               owner=owner, component=component, bounds=b))

    if lo[2] < -tolerance:
        add("BELOW_BED_COMPONENT", "error", "Component extends below the build plate",
            f"The baked component reaches Z{lo[2]:.3f} mm below physical Z0; clipping can change its first layer.",
            "Inspect this component's physical Z placement and re-slice after correcting it.", [_e("minimum_z", float(lo[2]), "mm")])
    if lo[2] > tolerance or contact_area <= 0:
        add("FLOATING_COMPONENT", "warning", "Component has no model contact at Z0",
            f"This component starts at Z{lo[2]:.3f} mm and has no contact within the stated Z0 tolerance. "
            "A support setting alone is not evidence of a deposited support structure.",
            "Place the component on the bed, change orientation, or inspect actual support/raft paths in Preview.",
            [_e("minimum_z", float(lo[2]), "mm")])
    else:
        ratio = contact_area / max(projected_area, resolution * resolution)
        if height >= 10 and (ratio < .12 or contact_area < 4):
            add("POOR_BED_CONTACT", "warning", "Small contact footprint",
                "The estimated contact union is small relative to this component's XY projection. "
                "Holes and overlapping faces are unioned rather than counted repeatedly; adhesion still depends on material and machine.",
                "Review this component's orientation and first layer; consider a brim or wider contact after inspection.",
                [_e("contact_to_projection_ratio", ratio, "ratio")])
        support_width = min(v for v in (contact_narrow, narrow) if v > 0) if narrow > 0 else contact_narrow
        slenderness = height / max(support_width, resolution)
        if height >= 20 and support_width > 0 and slenderness >= 8:
            add("SLENDER_COMPONENT", "warning", "Tall component on a narrow footprint",
                "This connected component is tall compared with its narrow principal contact/projection extent. "
                "A broad separate object on the same plate does not improve this footprint. This ratio is a stability heuristic, not a failure probability.",
                "Inspect this component; consider lying it down, a wider base/brim, or reducing lateral forces before printing.",
                [_e("height_to_narrow_extent", slenderness, "ratio")])
    # Orca SupportMaterial.cpp: lower-layer expansion = layer_height / tan(threshold).
    # This is the surface slope from horizontal, not from vertical. Zero is an
    # overlap-based native mode, so our fallback is labelled rather than claiming parity.
    configured_angle = _number(cfg, ("support_threshold_angle", "support_material_threshold"), 30, 0, 90)
    threshold = configured_angle if configured_angle > 0 else 30
    # Recompute normals from vertices; correct a uniformly inverted closed shell.
    relative = triangles - lo
    signed_volume = float(np.sum(np.einsum("ij,ij->i", relative[:, 0], np.cross(relative[:, 1], relative[:, 2]))) / 6)
    if signed_volume < -1e-9:
        normals = -normals
    slopes = np.degrees(np.arccos(np.clip(-normals[:, 2], -1, 1)))
    selected = (normals[:, 2] < -1e-6) & (slopes < threshold + 1e-7) & (triangles[:, :, 2].max(axis=1) > tolerance)
    overhang_area = 0.0
    for triangle in triangles[selected]:
        clipped = _clip_z(triangle, tolerance, True)
        for i in range(1, len(clipped)-1):
            overhang_area += float(np.linalg.norm(np.cross(clipped[i]-clipped[0], clipped[i+1]-clipped[0])) * .5)
    if overhang_area >= .5:
        enabled = cfg.get("support_enabled", cfg.get("enable_support", False))
        enabled = str(enabled).lower() in ("1", "true", "yes")
        extra = [_e("downward_overhang_area", overhang_area, "mm2"),
                 _e("overhang_threshold_from_horizontal", threshold, "degree"),
                 _e("support_requested", "yes" if enabled else "no", "")]
        if configured_angle == 0:
            extra.append(_e("angle_mode", "30 degree advisory fallback; native zero uses overlap/type-specific rules", ""))
        add("GEOMETRIC_OVERHANG", "warning", "Downward overhang surfaces",
            "Area-weighted, recomputed face normals identify downward surfaces above Z0. Geometry alone cannot establish bridge anchors or support coverage. "
            + ("Support is requested; verify the actual support/interface deposition in Preview." if enabled else "Support is not requested in these settings."),
            "Inspect the overhang in Preview; verify bridge anchors or support below it, or revise orientation/settings and re-slice.", extra)
    return result


def analyze_plate_stability(stl_path, config=None, object_manifest=None, plate_id=None,
                            scene_revision=None, parsed_gcode=None):
    """Analyze every actual connected component of a baked plate STL, read-only."""
    report = _report(config, plate_id, scene_revision)
    try:
        cfg = _cfg(config)
        triangles, normals, areas, digest = _read_mesh(stl_path)
        report["mesh_sha256"] = digest
        owners = _owners(object_manifest, len(triangles))
        degenerate_count = int(np.count_nonzero(areas <= 5e-13))
        if degenerate_count:
            report["status"] = "unknown"
            report["reasons"].append(f"Mesh contains {degenerate_count} zero-area triangles; only nondegenerate evidence was analyzed. "
                                     "Original emitted triangle indices were preserved; repair/verify the mesh before relying on full geometry coverage.")
        component_count = 0
        budget = [0]
        topology_uncertain = False
        for start, end, owner in owners:
            valid = np.flatnonzero(areas[start:end] > 5e-13)
            if not len(valid):
                continue
            topology = {}
            components = _components(triangles[start:end][valid], topology)
            if topology["boundary_edges"] or topology["nonmanifold_edges"]:
                topology_uncertain = True
                report["status"] = "unknown"
                report["reasons"].append(f"Mesh topology is not a closed manifold: {topology['boundary_edges']} boundary edges and "
                                         f"{topology['nonmanifold_edges']} nonmanifold edges in object {owner.get('name') or owner.get('id') or 'unassigned'}. "
                                         "Measured component evidence remains advisory; repair/verify the mesh.")
            for local_indices in components:
                component_count += 1
                if component_count > MAX_COMPONENTS:
                    raise _Unavailable(f"Plate exceeds the {MAX_COMPONENTS} connected-component analysis limit.")
                indices = valid[local_indices] + start
                # The first original emitted triangle makes component identity deterministic.
                component = f"component-{int(indices.min())}"
                report["findings"].extend(_geometry_component(triangles[indices], normals[indices], areas[indices],
                                                                cfg, owner, component, budget))
        report["coverage"]["geometry"] = not (bool(degenerate_count) or topology_uncertain)
    except _Unavailable as exc:
        report.update(status="unknown")
        report["reasons"].append(str(exc))
    except (OSError, ValueError, TypeError, MemoryError, cv2.error) as exc:
        report.update(status="error")
        report["reasons"].append(f"Geometry analysis unavailable: {exc}")
    if parsed_gcode is not None:
        toolpath = analyze_gcode_stability(parsed_gcode, config, plate_id, scene_revision)
        # A valid baked mesh provides actual 3-D components and their object IDs;
        # its footprint warning supersedes the explicitly weaker XY-path fallback.
        report["findings"].extend(f for f in toolpath["findings"]
                                  if not (report["coverage"]["geometry"] and f["code"] == "SLENDER_TOOLPATH"))
        report["reasons"].extend(toolpath["reasons"])
        report["coverage"]["toolpath"] = toolpath["coverage"]["toolpath"]
        if toolpath["status"] != "ready" and report["status"] == "ready":
            report["status"] = toolpath["status"]
    return _finish(report)


def _deposition_layers(parsed):
    if not isinstance(parsed, Mapping):
        raise ValueError("Parsed G-code must be an object")
    layers = parsed.get("layers_metadata")
    if not isinstance(layers, list) or not layers:
        raise _Unavailable("No canonical deposition layers are available.")
    if len(layers) > MAX_LAYERS:
        raise _Unavailable(f"Toolpath exceeds the {MAX_LAYERS} layer analysis limit.")
    result, count = [], 0
    last_z = -math.inf
    for ordinal, layer in enumerate(layers, 1):
        if not isinstance(layer, Mapping) or not isinstance(layer.get("paths"), Mapping):
            raise ValueError("Malformed canonical toolpath layer")
        z = float(layer.get("z", layer.get("z_height", float("nan"))))
        if not math.isfinite(z) or z < last_z - .001:
            raise _Unavailable("Toolpath does not have finite ascending planar layer Z evidence.")
        last_z = z
        segments = []
        metadata = layer.get("path_metadata", {})
        for role, paths in layer["paths"].items():
            if not isinstance(paths, list):
                raise ValueError("Malformed canonical deposition segment collection")
            values = metadata.get(role, []) if isinstance(metadata, Mapping) else []
            if paths and len(paths) != len(values):
                raise _Unavailable("Canonical bead width/height/source metadata is missing or misaligned.")
            for path, meta in zip(paths, values):
                count += 1
                if count > MAX_SEGMENTS:
                    raise _Unavailable(f"Toolpath exceeds the {MAX_SEGMENTS} deposition-segment analysis limit.")
                if not isinstance(path, (list, tuple)) or len(path) != 4 or not isinstance(meta, (list, tuple)) or len(meta) < 8:
                    raise ValueError("Malformed canonical deposition segment metadata")
                a = np.asarray(path, dtype=float)
                m = np.asarray(meta[:8], dtype=float)
                if not np.isfinite(a).all() or not np.isfinite(m).all() or not (0 < m[0] <= 20 and 0 < m[1] <= 10):
                    raise ValueError("Non-finite or out-of-range deposition coordinates/bead dimensions")
                if np.max(np.abs(a)) > 1_000_000:
                    raise _Unavailable("Toolpath exceeds physical coordinate limits.")
                if abs(m[2]-m[3]) > .01 or abs(m[3]-z) > .02:
                    raise _Unavailable("Non-planar deposition cannot be evaluated by the adjacent-layer raster method.")
                if m[7] <= 0 or np.linalg.norm(a[2:]-a[:2]) < 1e-7:
                    continue
                if m[5] < 1 or m[5] != int(m[5]):
                    raise _Unavailable("Canonical 1-based source-line evidence is missing.")
                if m[4] < 0 or m[4] != int(m[4]):
                    raise _Unavailable("Canonical chronological deposition sequence is invalid.")
                if role not in _MODEL | _BRIDGE | _SUPPORT | {"brim"}:
                    raise _Unavailable(f"Unknown deposition role {role!r}; support/model ownership cannot be inferred.")
                segments.append({"xy": a, "width": float(m[0]), "height": float(m[1]), "z": z,
                                 "sequence": int(m[4]), "line": int(m[5]), "role": role})
        result.append((ordinal, z, sorted(segments, key=lambda s: s["sequence"])))
    if not count:
        raise _Unavailable("No depositing toolpath segments are available.")
    return result


def _line(mask, segment, origin, resolution):
    xy = segment["xy"].reshape(2, 2)
    points = np.rint(((xy - origin) / resolution - .5) * 256).astype(np.int32)
    thickness = max(1, int(math.ceil(segment["width"] / resolution)))
    cv2.line(mask, tuple(points[0]), tuple(points[1]), 1, thickness, shift=8)


def _sample_coverage(segment, mask, origin, resolution):
    xy = segment["xy"]
    length = float(np.linalg.norm(xy[2:] - xy[:2]))
    n = min(10000, max(2, math.ceil(length / resolution) + 1))
    points = np.linspace(xy[:2], xy[2:], n)
    pixels = np.floor((points-origin) / resolution).astype(int)
    pixels[:, 0] = np.clip(pixels[:, 0], 0, mask.shape[1]-1)
    pixels[:, 1] = np.clip(pixels[:, 1], 0, mask.shape[0]-1)
    supported = mask[pixels[:, 1], pixels[:, 0]] > 0
    return float(supported.mean()), bool(supported[0]), bool(supported[-1]), length


def _bridge_groups(segments):
    """Preserve the two ends of a bridge split into straight/arc preview segments."""
    parent = list(range(len(segments)))
    owners = {}
    ends = []

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, segment in enumerate(segments):
        pair = [tuple(np.round(p, 4)) for p in segment["xy"].reshape(2,2)]
        ends.append(pair)
        for point in pair:
            if point in owners:
                a, b = root(i), root(owners[point])
                parent[max(a,b)] = min(a,b)
            else:
                owners[point] = i
    groups = {}
    for i, segment in enumerate(segments):
        group = groups.setdefault(root(i), {"segments": [], "degree": {}})
        group["segments"].append(segment)
        for point in ends[i]:
            group["degree"][point] = group["degree"].get(point, 0) + 1
    return list(groups.values())


def _toolpath_slender(layers, projection, contact, origin, resolution):
    """Imported-path fallback: projected regions, explicitly not true 3-D shells."""
    n, labels, stats, _ = cv2.connectedComponentsWithStats(projection, connectivity=8)
    if n > MAX_COMPONENTS + 1:
        raise _Unavailable(f"Toolpath exceeds the {MAX_COMPONENTS} projected-region analysis limit.")
    regions = {}
    for number, z, segments in layers:
        for segment in segments:
            if segment["role"] not in _MODEL | _BRIDGE:
                continue
            middle = (segment["xy"][:2]+segment["xy"][2:])*.5
            pixel = np.floor((middle-origin)/resolution).astype(int)
            label = int(labels[pixel[1],pixel[0]])
            if label == 0:
                continue
            entry = regions.setdefault(label, {"min_z": z-segment["height"], "max_z": z,
                "start": number, "end": number, "line": segment["line"]})
            entry["min_z"] = min(entry["min_z"], z-segment["height"])
            entry["max_z"] = max(entry["max_z"], z)
            entry["end"] = number
    findings = []
    for label, entry in regions.items():
        height = entry["max_z"] - entry["min_z"]
        if height < 20:
            continue
        x, y, w, h, _ = stats[label]
        region = (labels[y:y+h,x:x+w] == label).astype(np.uint8)
        bed = cv2.bitwise_and(region, contact[y:y+h,x:x+w])
        narrow, area = _extent(region, resolution)
        contact_narrow, contact_area = _extent(bed, resolution)
        width = min(narrow, contact_narrow) if contact_narrow > 0 else narrow
        ratio = height / max(width, resolution)
        if ratio < 8:
            continue
        b = {"min_x": float(origin[0]+x*resolution), "max_x": float(origin[0]+(x+w)*resolution),
             "min_y": float(origin[1]+y*resolution), "max_y": float(origin[1]+(y+h)*resolution),
             "min_z": entry["min_z"], "max_z": entry["max_z"]}
        finding = _finding("SLENDER_TOOLPATH", "toolpath", "warning", "Tall deposition on a narrow footprint",
            "The actual model beads form a tall, narrow XY projected region. Brim/support were excluded from the model footprint. "
            "This imported-toolpath estimate can merge objects whose XY projections touch and is not a true 3-D component or centre-of-mass calculation.",
            "Inspect the located layers and first-layer model contact; consider orientation or adhesion changes and re-slice after review.",
            [_e("height",height,"mm"), _e("narrow_contact_extent",contact_narrow,"mm"),
             _e("narrow_projected_extent",narrow,"mm"), _e("height_to_narrow_extent",ratio,"ratio"),
             _e("contact_area_estimate",contact_area,"mm2"),_e("projected_area_estimate",area,"mm2"),
             _e("raster_resolution",resolution,"mm/pixel")], bounds=b, layer=entry["start"], source_line=entry["line"])
        finding["affected_layers"]["end"] = entry["end"]
        findings.append(finding)
    return findings


def analyze_gcode_stability(parsed, config=None, plate_id=None, scene_revision=None):
    """Refine warnings from actual role-labelled deposition, without mutating it.

    Brim is adhesion evidence only. Support is only counted within the actual Z
    contact gap. A bridge role must also have previous-deposition endpoint anchors.
    Imported canonical paths have no object ownership: these findings leave it null.
    """
    report = _report(config, plate_id, scene_revision)
    try:
        cfg = _cfg(config)
        # Imported source settings describe actual deposition more accurately than
        # an unrelated previously selected profile. Widths/heights still come from paths.
        actual = {**cfg, **(parsed.get("slicer_config", {}) if isinstance(parsed, Mapping) else {})}
        layers = _deposition_layers(parsed)
        all_segments = [segment for _, _, segments in layers for segment in segments]
        if not all_segments:
            raise _Unavailable("No nonzero deposition paths are available.")
        endpoints = np.array([s["xy"].reshape(2, 2) for s in all_segments]).reshape(-1, 2)
        max_width = max(s["width"] for s in all_segments)
        min_width = min(s["width"] for s in all_segments)
        origin, resolution, shape = _grid(endpoints.min(axis=0)-max_width, endpoints.max(axis=0)+max_width)
        if resolution > min_width / 2:
            raise _Unavailable("Toolpath extent exceeds bounded raster resolution: fewer than two pixels per narrowest bead.")
        if len(layers) * shape[0] * shape[1] > MAX_RASTER_WORK * 4:
            raise _Unavailable("Toolpath layer raster work limit reached; paths were not sampled.")
        support_gap = _number(actual, ("support_top_z_distance", "support_material_contact_distance"), .2, 0, 10)
        previous_model = np.zeros(shape, np.uint8)
        model_projection = np.zeros(shape, np.uint8)
        bed_contact = np.zeros(shape, np.uint8)
        previous_z = None
        recent_support = []
        layer_findings = []
        for layer_number, z, segments in layers:
            if not segments:
                continue
            regular = [s for s in segments if s["role"] in _MODEL]
            bridges = [s for s in segments if s["role"] in _BRIDGE]
            model_segments = regular + bridges
            if model_segments:
                model_heights = [s["height"] for s in model_segments]
                if max(model_heights)-min(model_heights) > .00001:
                    raise _Unavailable(f"Layer {layer_number} contains mixed model bead heights; the shared planar "
                                       "bed-contact/adjacency method cannot establish complete support coverage.")
                # Support/brim may use independent layer heights. Their remote
                # footprints must not grant model paths contact with Z0 or reach
                # across a larger model-to-model deposition gap.
                h = model_heights[0]
            else:
                h = max(s["height"] for s in segments)
            current_model = np.zeros(shape, np.uint8)
            current_support = np.zeros(shape, np.uint8)
            support_below = np.zeros(shape, np.uint8)
            model_below = previous_model if previous_z is not None and 0 < z-previous_z <= h+.02 else np.zeros(shape, np.uint8)
            recent_support = [(sz, mask) for sz, mask in recent_support if z-sz <= h+support_gap+.02]
            for sz, mask in recent_support:
                if .001 < z-sz <= h+support_gap+.02:
                    cv2.bitwise_or(support_below, mask, dst=support_below)
            below = cv2.bitwise_or(model_below, support_below)
            # Raster bead edge contact is approximate; allow at most half a bead
            # for overlap, not an arbitrary multi-mm bridge reach.
            anchor_mask = cv2.dilate(below, np.ones((3,3), np.uint8))
            for segment in segments:
                if segment["role"] in _SUPPORT:
                    _line(current_support, segment, origin, resolution)
                elif segment["role"] in _MODEL | _BRIDGE:
                    _line(current_model, segment, origin, resolution)
            first_layer_contact = z-h <= max(.01, h*.25) and z-h >= -max(.01, h*.25)
            cv2.bitwise_or(model_projection, current_model, dst=model_projection)
            if first_layer_contact:
                cv2.bitwise_or(bed_contact, current_model, dst=bed_contact)
            base_evidence = [_e("raster_resolution", resolution, "mm/pixel"),
                             _e("layer_z", z, "mm"), _e("support_contact_gap_limit", support_gap, "mm"),
                             _e("method", "Adjacent-layer deposited bead raster overlap; not full mechanics or exact slicer support parity", "")]

            def add(code, severity, title, explanation, action, selected, extra=()):
                if not selected:
                    return
                xyz = []
                for s in selected:
                    for x, y in s["xy"].reshape(2, 2):
                        xyz.append((x, y, z))
                layer_findings.append(_finding(code, "toolpath", severity, title, explanation, action,
                    base_evidence + list(extra), layer=layer_number, source_line=min(s["line"] for s in selected), bounds=_bounds(xyz)))

            if not first_layer_contact:
                # Connected model strokes are tested as a union so infill/walls in
                # the same component do not become false unsupported islands.
                regular_mask = np.zeros(shape, np.uint8)
                for segment in regular:
                    _line(regular_mask, segment, origin, resolution)
                labels_count, labels = cv2.connectedComponents(regular_mask, connectivity=8)
                if labels_count - 1 > MAX_COMPONENTS:
                    raise _Unavailable(f"Layer {layer_number} exceeds the {MAX_COMPONENTS} per-layer "
                                       "connected-component analysis limit.")
                # One raster pass finds all labels with anchors. Never allocate
                # and scan a full-size mask for every disconnected component.
                supported_ids = set(np.unique(labels[anchor_mask > 0]).tolist())
                unsupported_ids = set(range(1, labels_count)) - supported_ids
                unsupported = []
                for segment in regular:
                    middle = (segment["xy"][:2]+segment["xy"][2:])*.5
                    pixel = np.floor((middle-origin)/resolution).astype(int)
                    if labels[pixel[1], pixel[0]] in unsupported_ids:
                        unsupported.append(segment)
                if unsupported:
                    length = sum(float(np.linalg.norm(s["xy"][2:]-s["xy"][:2])) for s in unsupported)
                    add("UNSUPPORTED_ISLAND", "warning", "Model deposition has no support below",
                        "A connected model deposition island has no overlapping model/support bead within the adjacent-layer Z/contact-gap limits. "
                        "Brim paths were excluded from upper-layer support. Unknown imported object ownership remains unassigned.",
                        "Locate this layer and source path; verify orientation, support or missing lower geometry before printing.",
                        unsupported, [_e("unsupported_model_length", length, "mm"), _e("island_count", len(unsupported_ids), "count")])
                supported_by_support = [s for s in regular+bridges if _sample_coverage(s, support_below, origin, resolution)[0] >= .5]
                if supported_by_support:
                    add("SUPPORT_CONTACT_VERIFIED", "info", "Deposited support below model paths",
                        "Actual support/interface beads overlap these model paths within the stated Z gap. This verifies deposition evidence, not adhesion or print success.",
                        "Inspect support interfaces, gaps and removal requirements in Preview.", supported_by_support,
                        [_e("paths_with_support_overlap", len(supported_by_support), "count")])
                unsupported_overhangs = []
                unsupported_objects = {id(s) for s in unsupported}
                for segment in regular:
                    if segment["role"] != "overhang" or id(segment) in unsupported_objects:
                        continue
                    fraction, _, _, length = _sample_coverage(segment, anchor_mask, origin, resolution)
                    if (1-fraction)*length >= max(1.0, segment["width"]*2) and fraction < .5:
                        unsupported_overhangs.append(segment)
                if unsupported_overhangs:
                    add("UNSUPPORTED_OVERHANG", "warning", "Overhang paths extend beyond deposition below",
                        "Overhang-labelled model paths have a substantial unsupported run despite being attached to a connected lower region. "
                        "No two-ended bridge classification or actual support covers this run.",
                        "Inspect this layer's overhang reach and support/bridge geometry before printing.", unsupported_overhangs)
                anchored, unanchored = [], []
                for group in _bridge_groups(bridges):
                    total = supported_length = 0.0
                    for segment in group["segments"]:
                        fraction, _, _, length = _sample_coverage(segment, anchor_mask, origin, resolution)
                        total += length
                        supported_length += fraction*length
                    if supported_length >= total*.95:
                        continue
                    terminals = [p for p, degree in group["degree"].items() if degree == 1]
                    anchors = []
                    for point in terminals:
                        px,py = np.floor((np.asarray(point)-origin)/resolution).astype(int)
                        anchors.append(bool(anchor_mask[py,px]))
                    verified = len(terminals) >= 2 and all(anchors)
                    (anchored if verified else unanchored).extend(group["segments"])
                if anchored:
                    add("ANCHORED_BRIDGE", "info", "Bridge endpoints have deposition anchors",
                        "Bridge-labelled paths have actual deposited model/support at both endpoints with an unsupported span between them. Bridge length/material/cooling still require review.",
                        "Inspect bridge span, cooling and bridge speed for this layer.", anchored,
                        [_e("maximum_bridge_path_length", max(float(np.linalg.norm(s['xy'][2:]-s['xy'][:2])) for s in anchored), "mm")])
                if unanchored:
                    add("UNANCHORED_BRIDGE", "warning", "Bridge path lacks two verified anchors",
                        "A bridge role annotation alone is insufficient: at least one endpoint lacks adjacent deposited model/support within the raster/contact-gap limits.",
                        "Locate this bridge and inspect both endpoint anchors or add suitable support after review.", unanchored)
            # Orca can interleave independent support-only Z levels between model
            # levels. Preserve the last actual model deposition across those levels.
            if np.any(current_model):
                previous_model = current_model
                previous_z = z
            if np.any(current_support):
                if (len(recent_support)+1)*shape[0]*shape[1] > MAX_SUPPORT_HISTORY_CELLS:
                    raise _Unavailable("Support contact history exceeds the bounded raster memory limit.")
                recent_support.append((z, current_support))
        report["findings"].extend(_toolpath_slender(layers, model_projection, bed_contact, origin, resolution))
        # Compact consecutive locations of the same rule without hiding their layer range.
        for finding in layer_findings:
            earlier = next((f for f in reversed(report["findings"]) if f["code"] == finding["code"]), None)
            if earlier and earlier["affected_layers"]["end"] == finding["affected_layers"]["start"] - 1:
                earlier["affected_layers"]["end"] = finding["affected_layers"]["end"]
                for axis in "xyz":
                    earlier["bounds"][f"min_{axis}"] = min(earlier["bounds"][f"min_{axis}"], finding["bounds"][f"min_{axis}"])
                    earlier["bounds"][f"max_{axis}"] = max(earlier["bounds"][f"max_{axis}"], finding["bounds"][f"max_{axis}"])
                if not any(e["name"] == "evidence_scope" for e in earlier["evidence"]):
                    earlier["evidence"].append(_e("evidence_scope", "Measurements describe first affected layer; bounds/layer range include merged consecutive locations", ""))
            else:
                report["findings"].append(finding)
        report["coverage"]["toolpath"] = True
        if parsed.get("warnings"):
            report["status"] = "unknown"
            report["reasons"].append("The canonical parser reported warnings; toolpath coverage may be incomplete. Inspect parser warnings before relying on the analysis.")
    except _Unavailable as exc:
        report.update(status="unknown")
        report["reasons"].append(str(exc))
    except (ValueError, TypeError, KeyError, IndexError, MemoryError, cv2.error) as exc:
        report.update(status="error")
        report["reasons"].append(f"Toolpath analysis unavailable: {exc}")
    return _finish(report)
