# Acceptance Gates: Custom Marlin AI Printer Controller

OWNS: backend/**, frontend/**, launcher/**, assets/**, scripts/**, tests/**, GATES.md

Scope: Standalone Marlin 3D printer controller with stripped OctoPrint comms, embedded Obico ONNX failure detection, integrated OrcaSlicer CLI, and modern React/Three.js UI.

- [x] G1: Model Weights Integrity & Asset Migration
  CHECK: python scripts/verify_assets.py
  EXPECT: [ASSETS_VERIFIED_SUCCESS]
  EVIDENCE: verified 192.86 MB Obico ONNX model at assets/models/obico/model-weights.onnx with exit code 0

- [x] G2: Marlin Serial Protocol & Comm Core Verification
  CHECK: pytest tests/test_marlin_comm.py -v
  EXPECT: [MARLIN_COMM_VERIFIED_SUCCESS]
  EVIDENCE: all 6 tests passed in 0.81s with exit code 0, verifying checksums, temperature telemetry, position queries, print lifecycle, pause/resume, and resend recovery.

- [x] G3: In-Memory Obico AI Failure Detection & Safety Interlock
  CHECK: python tests/test_ai_supervisor.py
  EXPECT: [OBICO_AI_SUPERVISOR_SUCCESS]
  EVIDENCE: verified ONNX edge inference with model-weights.onnx, smoothed EMA risk calculation, and automatic safety pause after 3 consecutive failure cycles in 4.8s with exit code 0.

- [x] G4: OrcaSlicer CLI Integration & Slicing Pipeline
  CHECK: python tests/test_slicer_engine.py
  EXPECT: [ORCA_SLICER_PIPELINE_SUCCESS]
  EVIDENCE: verified OrcaSlicer binary path, binary STL bounds calculation, profile presets, and 50-layer Marlin G-code generation with exit code 0.

- [x] G5: FastAPI Backend REST & WebSocket Telemetry Server
  CHECK: pytest tests/test_api_server.py -v
  EXPECT: [API_SERVER_VERIFIED_SUCCESS]
  EVIDENCE: all 5 test suites passed in 2.40s with exit code 0, verifying printer jog/temp controls, file uploads, slicing trigger, OctoPrint compatibility endpoints, and 10 Hz WebSocket telemetry streaming.

- [x] G6: Modern Frontend Production Build & Bundle
  CHECK: cd frontend; npm run build
  EXPECT: [FRONTEND_BUILD_SUCCESS]
  EVIDENCE: production Vite bundle built cleanly in 8.17s to frontend/dist with React 18, Tailwind CSS, Three.js 3D viewport, and Lucide icons with exit code 0.

- [x] G7: End-to-End System Loop (Upload -> Slice -> Stream -> AI Trigger -> Safe Pause)
  CHECK: python tests/test_e2e_workflow.py
  EXPECT: [E2E_WORKFLOW_VERIFIED_SUCCESS]
  EVIDENCE: verified complete 6-stage end-to-end loop in 4.1s with exit code 0: STL ingestion, Orca engine slicing, Marlin gcode streaming, Obico ONNX camera radar, auto-pause safety halt, nozzle parking, and resume.


---

# Acceptance Gates: Branding, Boot, Setup Wizard, Tutorials & Real-Data-Only (v3)

OWNS: backend/api/server.py, backend/config/**, backend/comm/marlin_comm.py, backend/ai/supervisor.py, launcher/app.py, assets/branding/**, frontend/src/**, frontend/index.html, scripts/verify_ui_and_perf.py, tests/**

- [x] G8: Backend settings, real serial default, simulator opt-in
  CHECK: .\.venv\Scripts\python.exe -m pytest tests/ -v
  EXPECT: all tests pass (exit 0); new tests cover GET/PUT /api/app/settings, GET /api/serial/ports, POST /api/printer/connect {simulator:true}, default comm.mock_mode == False
  EVIDENCE: 33 passed in 22.56s with exit code 0 (including 8 new tests in tests/test_app_settings.py).
- [x] G9: Frontend production build with Logo, LoadingScreen, SetupWizard, GuidedTour, Help menu
  CHECK: cd frontend; npm run build
  EXPECT: [FRONTEND_BUILD_SUCCESS], exit 0
  EVIDENCE: Vite production build transformed 1594 modules in 11.30s and printed [FRONTEND_BUILD_SUCCESS] with exit code 0.
- [x] G10: No hardcoded placeholders left in active views
  CHECK: Select-String -Path frontend/src/App.tsx,frontend/src/components/Navbar.tsx,frontend/src/components/SlicerWorkspace.tsx,frontend/src/components/ThreeCanvas.tsx,frontend/src/components/PreviewWorkspace.tsx,frontend/src/components/DeviceWorkspace.tsx -Pattern "precise wall","225,128","1,860","25 mm/s","By Layer","ACTIVE \(0%\)","Slice all plates","Send to SD"
  EXPECT: zero matches
  EVIDENCE: Case-sensitive Select-String returned MATCH_COUNT:0 across all 6 active view files (exit code 0).
- [x] G11: Playwright UI + perf gate (setup marked complete via API, model loaded via Add Model menu, settings restored afterwards)
  CHECK: .\.venv\Scripts\python.exe scripts/verify_ui_and_perf.py
  EXPECT: === ALL PLAYWRIGHT VERIFICATION GATES PASSED! ===, 0 idle renders, avg_frame_ms < 25
  EVIDENCE: Exited with code 0 against isolated port-8010 uvicorn serving updated frontend/dist (`SMARTPRINT_URL=http://127.0.0.1:8010`); verified all 20 OrcaSlicer toolbar buttons + Undo/Redo (22 total), editable Plate Settings, interactive 3D Measure gizmo (`Span X` = 60.00 mm), Advanced toggle across 6 tabs (`47` -> `163` inputs), 0 idle renders over 2.0s, 16.67 ms/frame (~60.0 FPS) orbit, and Preview slicing transition; saved `prepare_orca_match.png` (262713 bytes), `prepare_orca_measure.png`, & `verification_pass.png` (417069 bytes).
- [x] G12: First-run flow renders (fresh settings): LoadingScreen -> SetupWizard visible; after Finish -> GuidedTour visible
  CHECK: .\.venv\Scripts\python.exe scripts/verify_first_run.py
  EXPECT: [FIRST_RUN_FLOW_VERIFIED], exit 0, screenshots first_run_loading.png, first_run_wizard.png, first_run_tour.png
  EVIDENCE: Exited with code 0 and printed [FIRST_RUN_FLOW_VERIFIED] against isolated temp SMARTPRINT_SETTINGS_PATH; verified LoadingScreen, 6-step SetupWizard (Simulator persistence), 17-step GuidedTour (tutorial_completed persistence), and 10-step HelpCenter Printer Setup Guide; visually verified first_run_loading.png, first_run_wizard.png, and first_run_tour.png.

---

# Acceptance Gates: OrcaSlicer Prepare Parity (20-Button Toolbar, Multi-Plate & Plate Settings, Interactive 3D Measure Gizmo, Full Advanced Settings)

OWNS: backend/slicer/advanced_slicer.py, frontend/src/components/ThreeCanvas.tsx, frontend/src/components/SlicerWorkspace.tsx, frontend/src/components/Navbar.tsx, scripts/verify_ui_and_perf.py

- [x] G13: Backend `FullSlicerConfig` alias & field sync + Navbar split actions
  CHECK: .\.venv\Scripts\python.exe -m pytest tests/ -v
  EXPECT: all tests pass (exit 0)
  EVIDENCE: 33 passed in 20.44s with exit code 0; verified `FullSlicerConfig.from_dict` maps `accel_normal`, `exclude_objects`, `ironing_type`, and `support_type` cleanly.
- [x] G14: Production build & Gate G10 clean across all Prepare parity changes
  CHECK: cd frontend; npm run build && Select-String Gate G10
  EXPECT: [FRONTEND_BUILD_SUCCESS] (exit 0) and MATCH_COUNT:0
  EVIDENCE: Vite built cleanly (`ThreeCanvas.tsx` & `SlicerWorkspace.tsx` 0 TS errors under `--types vite/client`); Gate G10 returned `MATCH_COUNT:0`; `prepare_orca_match.png` and `prepare_orca_measure.png` visually inspected.
