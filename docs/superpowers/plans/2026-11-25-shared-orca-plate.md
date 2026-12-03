# Shared Orca Plate Implementation Plan

> **For agentic workers:** Execute the scoped asset and drawing changes with focused regression tests.

**Goal:** Reuse footprint-compatible genuine Orca bed assets, preserve their authored millimetre geometry, and replace known manufacturer lettering with SmartPrint branding.

**Architecture:** A backend resolver uses actual machine presets and their declared model assets rather than brand substring guesses. A frontend helper owns shared drawing, asset loading, cancellation and cleanup; Prepare passes its existing bed refs, while Preview can request helper-created plate meshes.

**Tech Stack:** Python, ElementTree, Three.js, TypeScript, pytest, Node test runner.

**Spec:** Current user request and the parent agent's exact file ownership boundaries.

## Global Constraints

- Do not edit original bundled Orca assets, user models, API routes, or unrelated ThreeCanvas blocks.
- Do not scale a real bed mesh to fit its decorative bounding box.
- Use custom exact-mm plate geometry when the printer or active footprint does not match an official preset.
- Preserve non-branding SVG artwork on supported, inspected texture variants.
- Share the presentation helper with Preview; do not edit PreviewWorkspace directly.

## Review Focus

- An unknown Prusa/Creality name must never select another model's plate.
- A custom build area must not stretch the official model.
- Native STL projections must preserve vertex count and metric dimensions.
- Logo replacement must preserve the SVG viewBox and non-branding border.
- Async profile changes must not install stale assets or dispose meshes owned by callers.

### Task 1: Asset resolver and shared helper

- [x] Add focused failing profile, alignment, grid and branding tests (new module imports failed before implementation).
- [x] Implement `resolve_bed_assets` and `rebranded_bed_texture` in `backend/slicer/bed_assets.py`.
- [x] Implement `alignOrcaBedGeometry`, `drawBuildPlateTexture`, `fetchBuildPlateAssets`, and `loadBuildPlatePresentation` in `frontend/src/utils/buildPlate.ts`.

### Task 2: Prepare integration and verification

- [x] Replace only the old Prusa resolver, procedural drawing function and asset-loading effect in ThreeCanvas with shared helper calls; add the necessary shared import.
- [x] Run scoped backend/frontend tests and type-check integration (fresh final gates in `.unlazy/build-plate/GATES.md`; `npx tsc --noEmit` exited 0).
- [x] Send final helper/API contract and verification evidence to the parent and Preview agent.
