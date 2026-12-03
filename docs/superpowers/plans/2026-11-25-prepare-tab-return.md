# Prepare Tab Return Implementation Plan

> **For agentic workers:** Implement the bounded reproduction, minimal repair, and verification tasks in this session. Root owns application changes; the verification agent owns the regression script.

**Goal:** Preserve the visible bed, imported models, camera, and interaction when returning to Prepare after slicing.

**Architecture:** Keep the existing mounted Three.js workspaces and investigate renderer/camera state across hidden tabs. Repair the demonstrated lifecycle defect without resetting projects or redesigning the UI.

**Tech Stack:** React, TypeScript, Three.js, FastAPI, Python Playwright, packaged PyWebView.

**Spec:** User screenshot and report on November 25, 2026: slicing then returning to Prepare leaves a blank viewport with plate controls still visible.

**Amendments:** Review and improve multiple plates; verify the actual exported G-code and all displayed metadata; add opening and inspecting G-code files; preserve true millimetre scale and enforce build-volume limits; reuse genuine Orca build-plate assets where applicable with SmartPrint branding.

## Global Constraints

- Preserve user models, transforms, plate selection, and current interface.
- Verification must isolate app settings/uploads and never open physical serial ports.
- Update the packaged frontend after validating the source repair.

## Review Focus

- Repeat Prepare/Preview switching without resizing the window.
- A hidden tab must not corrupt the camera or renderer dimensions.
- Existing models and transforms must survive tab switches.
- Resize while Prepare is hidden and restore the correct viewport.
- Preserve on-demand rendering rather than rendering continuously at idle.

### Task 1: Reproduce and pin the defect

**Files:** Create `scripts/verify_prepare_tab_return.py`; inspect `frontend/src/components/ThreeCanvas.tsx`, `frontend/src/components/PreviewWorkspace.tsx`, and `frontend/src/App.tsx`.

- [x] Run an isolated browser workflow with real import and Orca slicing, then return to Prepare.
- [x] Capture renderer/camera evidence and assert visible bed/model pixels, unchanged scene identity/transforms, and repeated tab/resize restoration.
- [x] Demonstrate a failing assertion against the unchanged implementation.

### Task 2: Repair and verify

**Files:** Modify only the identified viewport lifecycle code; update built frontend assets in `frontend/dist` and `dist/SmartPrintStudio/_internal/frontend/dist`.

- [x] Implement the smallest change addressing the reproduced root cause.
- [x] Run the regression and inspect before/after screenshots.
- [x] Run frontend type checking, existing frontend tests, and production build.
- [x] Verify the packaged desktop with the updated frontend and record evidence.

No commit step applies: this workspace has no Git repository.

### Task 3: Multiple plates

- [x] Pin and repair independent plate settings, stable IDs, safe removal/draft saving, and model transfer.
- [x] Carry each plate's settings through slicing and project export.
- [x] Verify single/all plate slicing and matching preview/download selection.

### Task 4: G-code fidelity and file viewer

- [x] Audit the user's actual Orca export against its header, coordinates, layers, extrusion, and source bytes.
- [x] Test parser fixes and expose exact source-line mapping and real metadata.
- [x] Add read-only G-code preview/source endpoints and in-app file opening with a bounded source pane.
- [x] Verify uploaded G-code, source navigation, correct 3D geometry, and byte-identical download.

### Task 5: Build plate and scale

- [x] Preserve millimetre model scale and match the active printable area.
- [x] Use original Orca plate assets when applicable, with SmartPrint branding and a truthful custom-machine fallback.
- [x] Detect invalid/out-of-bounds printable objects and prevent misleading slicing/export.
- [x] Run integrated browser, frontend/backend regression, and packaged-desktop checks.

## Final verification

Completed 2026-11-25. All eight acceptance gates passed in `.unlazy/prepare-gcode/GATES.md`; seven runnable gates re-executed against the final source. See `docs/verification/prepare-gcode/README.md` for exact evidence and the distinction between controlled GPU fault injection, the source launcher, the packaged EXE, and untested physical printing.
