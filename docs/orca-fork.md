# Smart AI Print Studio and the Orca engine

Smart AI Print Studio is the desktop application: its existing React/Three.js interface runs in its PyWebView window, with preparation, preview, Marlin controls, serial diagnostics, and AI supervision in the same app. Starting `dist/SmartPrintStudio/SmartPrintStudio.exe` opens this interface. No native Orca window or plugin page replaces it. `launcher/app.py` is the desktop bootstrap; the application lives in the frontend and backend modules.

The slicing backend invokes the genuine bundled OrcaSlicer CLI with the actual transformed scene geometry and process settings. Orca generates walls, infill, automatic normal/tree supports, start/end commands, and G-code. The interface displays parsed generated toolpaths and exports the actual generated file. Project export also uses Orca's CLI. It does not synthesize placeholder boxes or substitute a Benchy for missing input.

Upstream source: https://github.com/OrcaSlicer/OrcaSlicer . The preserved checkout is `.vendor/OrcaSlicer` at `af931e65fc539bd449d8158d89877920b0a09792` (2.6.0-dev). Preserve upstream AGPL licensing and attribution. The packaged engine is the official Windows portable **2.5.2** runtime; archive provenance and SHA-256 are recorded in `orca_runtime_v2.5.2/SMARTPRINT_PROVENANCE.json`. It is not represented as a compiled build of the modified checkout.

## Launch and build

- Desktop: `.venv/Scripts/python.exe launcher/app.py`, or the packaged executable above.
- Controller for development: add `--server`. `--web-ui` remains a harmless alias for the normal own-UI launch.
- Build: `.venv/Scripts/python.exe scripts/build_desktop.py`. The bundled Orca engine is included; an installed Orca application is not required.
- Verification: `scripts/verify_marlin_workflow.py` checks the source app in an isolated browser; `scripts/verify_smartprint_desktop.py` checks the actual packaged default window and bundled engine.

The former automatic native-GUI default and external editing handoffs have been removed. The legacy native-launch API returns 410. Historical source patches and experiments under `patches/` and the native launcher modules are retained for reference; they are not the product's UI or launch path. The C++ dependency build cache is retained, and the modified C++ checkout has not been compiled.

## Present feature boundaries

Import, transforms, grounding, split-to-objects, object selection, arrangement, automatic supports, plate/all-plate slicing, toolpath preview, G-code/project export, Marlin USB controls, and AI supervision remain inside Smart AI Print Studio. Connection and hardware controls use actual transport status; simulation is explicitly selected and labelled.

This adapter does not yet implement every Orca editor. Cut, linked Split to Parts, variable layer height, support/seam/color painting, printable text, assembly mating, custom brim ears, mesh Boolean, per-object process overrides, and three arrangement options are disabled with specific explanations. They must not appear to succeed or launch another GUI as a substitute. Engine availability alone is not proof that an editor's annotations have been exported.

USB testing uses explicit simulation and strict scripted serial transports; a real printer must still be connected and tested before claiming physical printing success. The app's serial monitor exports its visible diagnostic records, and desktop runs persist bounded wire logs under `%LOCALAPPDATA%/SmartPrintAI/serial.log`.
