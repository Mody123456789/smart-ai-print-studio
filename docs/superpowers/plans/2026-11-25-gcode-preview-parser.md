# G-code Preview Parser Implementation Plan

> **For agentic workers:** Execute the scoped backend tasks with focused tests before and after changes.

**Goal:** Preserve original G-code bytes while exposing truthful preview geometry, model bounds, configuration, and source provenance.

**Architecture:** Extend the existing parser result without changing the first five path-metadata fields or the legacy centerline dimensions. Derive imported preview settings from embedded Orca/Prusa settings and separate body bead bounds from brim/support bounds. The API and frontend are owned by other agents.

**Tech Stack:** Python, pytest, existing real Orca CLI pipeline.

**Spec:** The current user request and backend ownership contract supplied by the parent agent.

## Global Constraints

- Do not modify user-uploaded G-code or STL files.
- Do not connect a printer or issue hardware commands.
- Keep source line positions 1-based and inclusive.
- Preserve path metadata fields 0–4; append source line, feed rate, and deposited filament.
- Do not edit backend/api/server.py.

## Review Focus

- Retraction recovery must not generate phantom printed paths or inflate geometry bounds.
- Helical endpoints must contribute their actual Z extents rather than annotation-only height.
- Layer ranges and generated arc segments must map to exact original source lines.
- Embedded printer/material settings must be available when no slicing request config exists.
- Unsupported or invalid arc geometry must produce an explicit warning instead of a misleading chord.

### Task 1: Pin parser defects and metadata contract

**Files:** Modify `tests/test_gcode_parser.py`.

- [x] Add fixtures for recovery-only and partially depositing moves, helical bounds, source positions, embedded settings, and invalid/unsupported arcs.
- [x] Run `python -m pytest tests/test_gcode_parser.py -q` and confirm the new cases fail for the intended reasons (9 failed, 10 passed before implementation).

### Task 2: Implement bounded parser extensions

**Files:** Modify `backend/slicer/gcode_parser.py`.

**Interfaces:** Keep `parse_gcode(path, config=None)` and existing fields. Add `source_line_count`, `gcode_metadata`, `slicer_config`, `preview_config`, `bed_dimensions`, `model_dimensions`, `deposition_dimensions`, `temperature_commands`, `warnings`; append metadata fields 5–7 and inclusive layer source ranges.

- [x] Track source positions and modal feed rate, preserve embedded config, and derive import settings.
- [x] Exclude retraction recovery from deposited geometry, use actual 3D segment extents, and report invalid/unsupported arcs.
- [x] Run the focused parser suite and review compatibility with existing consumers (19 passed before the final additional invalid-center case).

### Task 3: Verify genuine pipeline and original artifact

**Files:** Existing `tests/test_orca_pipeline.py`, `tests/test_slicer_engine.py`; read-only original upload.

- [x] Run parser, slicer-engine and real Orca pipeline tests (final re-verification recorded in `.unlazy/gcode-parser/GATES.md`).
- [x] Reparse the actual uploaded export; compare SHA-256, statistics, source-layer count, and model bounds against its STL.
- [x] Report evidence and exact API contract to the parent agent.
