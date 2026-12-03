# Orca-backed Marlin prototype repair

**Goal:** Preserve the SmartPrint UI and Marlin/AI edits, restore actual Orca slicing and provide the native Orca feature set.

**Architecture:** The bundled Orca executable is the slicing authority. Web scene geometry is baked into plate STL files before slicing. Native Orca supplies the complete editing and native preview workflow; the source checkout receives a small integration patch for the local SmartPrint device UI. No generated rectangle G-code, substitute models, or simulated tool results may be presented as completed operations.

**Tech stack:** Python/FastAPI, React/Three.js, bundled OrcaSlicer, upstream C++/wxWidgets.

**Spec:** User request of 2026-11-25: multiple imports, handled drag/drop, distinct plate/all slicing, correct preview surfaces, independent split objects on bed, real G-code parsing/export, original Orca features, existing UI/Marlin edits retained.

## Constraints and review focus

- Preserve uploads, weights, settings and existing edits. No account actions or printer motion during verification.
- Missing models and missing Orca fail explicitly. Never substitute Benchy or a cube.
- Export the displayed edited geometry with the same dimensions and placement; test transforms and multiple objects.
- G-code parsing tracks positioning, extrusion, arcs, roles, widths and support paths using upstream references.
- Native full feature coverage and web adapter behavior must be described accurately; source changes alone are not a compiled executable.
- Existing tests that assert fabricated output must assert real Orca results instead.

## Implementation

- [x] Backend: reproduce missing-file substitution and rectangle export; replace both legacy generators with Orca delegation; preserve plate placement; add regression tests.
- [x] Scene: batch import STL/OBJ/3MF, consume drops, maintain independent objects and plate membership, split connected shells, ground and select individual objects; export exact plate geometry.
- [x] Preview: correct parser command/state/arc behavior from upstream, preserve path order/dimensions/support, repair bead surfaces; regression tests plus real Benchy.
- [x] Integration: wire separate plate/all actions, import events, current-scene slicing and export/project actions; invalidate stale results after edits.
- [x] Native: retain actual native Orca prepare/preview/tools, integrate local Marlin device page, preserve source patch and reproducible build entry point; inspect available build toolchain.
- [x] Verify targeted tests, full backend suite, frontend build and real browser workflows. Build updated desktop bundle with Orca runtime included. Record measured results and limitations.

Verified result: docs/verification/orca-repair/RESULT.md. The runtime/plugin route is verified; the modified C++ source checkout is not a compiled runtime.
