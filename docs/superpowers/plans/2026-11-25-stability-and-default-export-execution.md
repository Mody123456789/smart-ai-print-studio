# Conventional Stability and Default Export Execution Plan

**Goal:** Detect actionable stability and overhang issues in Prepare/Preview and make ordinary exports carry correct external-viewer metadata wherever the receiving program supports it.

**Architecture:** Analyze the actual baked Z-up plate mesh per object/component, then refine advisory findings from canonical toolpaths. A shared findings contract carries evidence and freshness. Ordinary UI export will request a verified portable representation; raw source and printing remain unchanged. Cross-viewer role semantics must be proved before promoting an adapter to the default.

**Tech Stack:** Existing Python/NumPy/OpenCV/FastAPI, React/TypeScript/Three.js, OrcaSlicer 2.5.2 and installed PrusaSlicer 2.9.4. No new AI model or automatic printer action.

**Spec:** User's November 25 requests for stability issues/overhang detection and the two external-viewer screenshots; prior `../specs/2026-11-25-slicing-and-stability.md` Tasks1–4 are now authorized for conventional warnings. Camera/AI policy changes remain proposed only.

## Acceptance and constraints

- Geometry is measured in physical millimetres at Z0, per component/object. A broad grounded object must not hide an upright thin component, as in the supplied glasses screenshot.
- Recompute normals and weight overhangs by area. Label raster contact/overlap estimates and limits honestly; no calibrated success probability or claim of guaranteed print failure/safety.
- Invalid, missing, stale or excessive analysis must be Unknown/Error, not a green success.
- Preserve exact emitted printer commands, source files, scene transforms, native fields and per-plate settings. No silent support/brim/orientation change or auto-pause.
- Distinguish brim, support/interface and anchored bridges from unsupported islands. Findings have severity, measured units, bounds/object, explanation/action and layer/source location when available.
- Existing unqualified/raw downloads and 3MF exports retain their established contracts. Normal UI export can change default format with explicit raw export retained.
- An external G-code file cannot force another program's UI, view preferences or preset-specific bed model/texture. Never fake a printer model or promise identical appearance in every application.

## Ownership and order

1. Backend analysis: `backend/slicer/print_stability.py` or dedicated `stability_*` helpers, focused tests/fixtures. Functions `analyze_plate_stability(stl_path, config=None, object_manifest=None, plate_id=None, scene_revision=None, parsed_gcode=None)` and `analyze_gcode_stability(parsed, config=None, plate_id=None, scene_revision=None)` return the shared report.
2. Frontend warnings: `PrintWarningsPanel`, shared types/utils, `SlicerWorkspace`, `PreviewWorkspace`, and a triangle manifest from `ThreeCanvas.exportPlates`. Explicit Check action, stale-response guard, per-plate/object/layer location and bounded panel layout.
3. Root integration: `server.py` adds `/api/slicer/stability` plus `stability` in real slice/import responses; App/Navbar ordinary export dispatch and explicit raw option after cross-viewer research settles a representation. Keep current source/printing raw.
4. Independent external-viewer audit verifies producer/config and feature dialects in both native Prusa and Orca. Do not assume two conflicting TYPE comments work in both.
5. Run focused red/green tests, complete frontend/backend regressions, real isolated browser fixtures, then build and exercise a fresh side-by-side EXE. Preserve all currently running user processes.

## Shared report

`{status: ready|unknown|error, plate_id, scene_revision, mesh_sha256, config_sha256, findings, reasons, coverage:{geometry,toolpath}, summary:{errors,warnings,infos}}`.

Each finding has `{id,code,source:geometry|toolpath,severity:error|warning|info,title,explanation,suggested_action,object_id,object_name,component_id,evidence:[{name,value,unit}],bounds?,affected_layers?:{start,end},source_line?}`. Layers are one-based. Triangle manifest entries `{id,name,triangle_start,triangle_count}` use zero-based contiguous emitted STL triangle order; no transform is reapplied.

## Review focus and tests

- [x] Grounded/raised cubes, two independently grounded components and one floating component.
- [x] Thin upright wall/glasses plus a broad or lying object; rotated/scaled/translated baked meshes.
- [x] Tessellation invariance, false stored normals, malformed/empty/non-finite STL, bounded large input.
- [x] Supported overhang, real overhang with supports disabled, anchored bridge vs an unsupported island; brim never counted as upper-layer support. Mixed model bead heights deliberately return Unknown; uniform-height controls cover support/bridge checks.
- [x] Move/material/config/plate changes invalidate analysis; an old HTTP response cannot replace a new scene's findings.
- [x] Prepare/Preview warning navigation at 1366×768 and 1920×1080; no duplicate global warnings across plates.
- [x] Ordinary cached and slice-then-export paths request portable output; explicit raw stays byte-identical; download response and native Save As filename agree.
- [x] Native viewer role and bed proof uses real source files and genuine support fixture; exact estimator/skin/palette limits are disclosed.
- [x] Final package has current analysis/helper/API/frontend, performs real offline slicing, displays findings and exports with unchanged commands. No physical print is performed.

Final verification: `.unlazy/stability-default-export/GATES.md` reports 8 met,
0 unmet and 0 abandoned. Current release, exact analysis limitations, source
comparison and evidence are recorded in `docs/verification/stability-default-export/README.md`.
