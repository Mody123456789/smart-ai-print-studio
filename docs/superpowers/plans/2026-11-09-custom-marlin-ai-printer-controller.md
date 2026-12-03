# Custom Marlin AI 3D Printer Controller Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a unified, high-performance, standalone 3D printer controller for Marlin printers featuring stripped & optimized OctoPrint serial communication, an embedded in-memory Obico AI failure detector, an integrated OrcaSlicer CLI engine, and a modern React/Tailwind/Three.js desktop/web UI.

**Architecture:** 
1. **Core Backend (Python / FastAPI)**: Re-hosts OctoPrint's battle-tested Marlin serial driver (`comm.py`) with zero Jinja/Tornado bloat, exposing high-speed async WebSockets and REST endpoints.
2. **AI Failure Engine (ONNX Runtime)**: Local, zero-cloud Obico YOLO model analyzing camera frames in real time, calculating EMA smoothed risk, rendering a video HUD, and locking the printer via safe pause upon failure.
3. **Slicer Integration (OrcaSlicer Engine)**: Headless CLI runner converting STL/3MF directly to Marlin G-code using customizable quality/material profiles, plus native compatibility with OrcaSlicer's direct network upload API.
4. **Modern UI (React + Tailwind CSS + Three.js)**: Modern responsive interface with 3D model/toolpath visualizer, real-time telemetry curves, interactive jog controls, live AI camera radar, and embedded slicing controls.
5. **Unified Desktop Bundle (PyWebView)**: Self-contained native desktop app launcher managing the local backend, AI worker, and UI in a single process tree.

**Tech Stack:** Python 3.11, FastAPI, Uvicorn, ONNX Runtime, OpenCV, PySerial, OrcaSlicer CLI, React 18, TypeScript, Tailwind CSS, Three.js, PyWebView.

**Spec:** Marlin 3D Printer Controller with Embedded Obico AI & OrcaSlicer (`docs/superpowers/plans/2026-11-09-custom-marlin-ai-printer-controller.md`).

---

## Global Constraints

- **Marlin Compatibility:** Strict adherence to Marlin 2.x serial protocol (checksumming, line numbers, `ok` acknowledgments, `wait` timeouts, and `M112`/`M25` safety interrupts).
- **Zero Cloud Requirement:** Complete offline execution; AI inference and slicing must run 100% locally with zero external network calls.
- **Model Weight Preservation:** Existing 202 MB `model-weights.onnx` must be safely migrated to `assets/models/obico/` and never deleted.
- **Single Process Package:** Production deployment must package into a single executable or coordinated desktop runner.

---

## Review Focus

1. **Marlin Serial Buffer Stalls:** Verification that high-frequency gcode streams do not starve or overflow the Marlin serial ring buffer during complex curves.
2. **AI Latency & CPU Throttling:** Confirming ONNX inference runs on background threads with frame-skipping so camera processing never slows serial G-code transmission.
3. **Safety Pause Lockout:** Guaranteeing that 3 consecutive high-risk failure frames automatically trigger nozzle lift and park (`M25` / pause routine).
4. **OrcaSlicer CLI Exit Code & Profile Validation:** Handling headless slicing edge cases (unsupported geometry, out-of-bounds models, missing profiles).
5. **WebSocket Reconnection & UI Resiliency:** Ensuring real-time telemetry recovers instantly if the frontend reloads during an active print.

---

## Implementation Tasks

### Task 1: Environment Scrubbing, Asset Preservation & Project Scaffolding
- [x] Migrate `octoprint_smart_ai/ai_engine/model-weights.onnx` (202 MB) to `assets/models/obico/model-weights.onnx`.
- [x] Clean out legacy placeholder folders (`smartprint-ai-studio/`, `launcher/`, `octoprint_smart_ai/`, `test_assets/`, `release/`, `build/`).
- [x] Create canonical repository structure:
  - `backend/` (FastAPI server, Marlin serial driver, state manager, REST/WS routes)
  - `backend/comm/` (Marlin serial communication core extracted from OctoPrint)
  - `backend/ai/` (Obico ONNX detector, camera supervisor, EMA risk smoothing)
  - `backend/slicer/` (OrcaSlicer CLI integration and preset catalog)
  - `frontend/` (Modern React + TypeScript + Vite + Tailwind + Three.js app)
  - `launcher/` (PyWebView unified native window runner)
  - `tests/` (Unit and integration test suite)
- [x] Clone shallow upstream reference repositories into `.vendor/` (`OctoPrint`, `obico-octoprint`, `OrcaSlicer`).

### Task 2: Upstream Extraction & Marlin Serial Engine (`backend/comm/`)
- [x] Extract OctoPrint's core `comm.py` serial protocol engine, stripping legacy plugin hooks and Tornado dependencies.
- [x] Implement async Marlin Serial Manager with:
  - Auto-port and auto-baudrate handshake (115200 / 250000).
  - Checksum calculation (`*N`) and sequence line numbering (`N...`).
  - Resend request handling (`Resend: ...`).
  - Emergency pause (`M25` / park nozzle) and emergency kill (`M112`).
  - Real-time temperature parsing (`ok T:xxx /yyy B:xxx /yyy`).
  - Position queries (`M114`) and fan/flow state tracking.
- [x] Implement `MockMarlinPrinter` test fixture for headless validation.
- [x] Write unit tests verifying serial handshake, gcode streaming, resend recovery, and temperature parsing.

### Task 3: Obico AI In-Memory Detection & Safety Hook (`backend/ai/`)
- [x] Implement `ObicoDetector` using `onnxruntime` loaded from `assets/models/obico/model-weights.onnx`.
- [x] Implement frame preprocessing (RGB normalize, letterbox resize to 640x640) and post-processing (NMS, confidence thresholding, bounding box scaling).
- [x] Implement `CameraWorker` with OpenCV capturing USB/v4l2/IP camera streams, applying inference every $N$ frames.
- [x] Implement Exponential Moving Average (EMA) smoothed risk scoring.
- [x] Implement automatic Safety Interlock: if risk exceeds safety threshold for 3 consecutive cycles while printing, call `comm.pause_print()` and dispatch alert.
- [x] Expose live MJPEG / WebRTC video stream with HUD bounding boxes and confidence overlay.
- [x] Write integration test verifying synthetic failure image detection and pause trigger.

### Task 4: OrcaSlicer CLI Integration & Profile Management (`backend/slicer/`)
- [x] Implement `OrcaSlicerRunner`:
  - Locate or bundle OrcaSlicer CLI binary.
  - Slicing execution wrapper with progress parsing (`--slice`, `--output`, `--load-settings`).
  - Error capture (unprintable geometry, non-manifold meshes).
- [x] Provide standardized Marlin printer/filament profiles (PLA, PETG, ABS, TPU; 0.12mm, 0.20mm, 0.28mm layer heights).
- [x] Implement direct OctoPrint API emulation endpoints (`POST /api/files/local`, `POST /api/job`) allowing external OrcaSlicer GUI desktop users to hit "Print" directly to our server.
- [x] Write unit test for slice execution, G-code output generation, and profile validation.

### Task 5: Backend API & Real-Time Event Bus (`backend/api/`)
- [x] Create FastAPI application with async endpoints:
  - Printer state (`/api/printer` - status, temperatures, position, job progress).
  - Printer control (`/api/printer/command`, `/api/printer/jog`, `/api/printer/temperature`, `/api/printer/pause`, `/api/printer/resume`, `/api/printer/stop`).
  - Slicing API (`/api/slicer/slice`, `/api/slicer/profiles`).
  - AI status & camera settings (`/api/ai/status`, `/api/ai/toggle`, `/api/ai/stream`).
  - File management (`/api/files` - upload, list, delete, metadata analysis).
- [x] Real-time WebSocket channel (`/ws`) streaming telemetry at 10 Hz (temperatures, layer progress, buffer state, AI risk score).
- [x] Write API integration test suite covering all REST endpoints and WebSocket events.

### Task 6: Modern Unified UI (`frontend/`)
- [x] Initialize clean React + Vite + Tailwind CSS + Lucide Icons workspace in `frontend/`.
- [x] Implement Core Dashboard:
  - Status Banner: Connection state, printer model, current file, print progress.
  - Interactive Jog Controls: X/Y/Z motion steps (0.1, 1, 10, 100mm), homing, extruder feed/retract.
  - Thermal Monitor: Temperature dials and interactive historical graph (Hotend & Bed target vs actual).
  - G-Code Terminal: Real-time scrolling console with command input, command history, and filter toggles.
- [x] Implement AI Vision & Radar Panel:
  - Live low-latency video feed with toggleable AI bounding boxes.
  - Real-time risk meter with warning thresholds.
  - Sensitivity slider & auto-pause configuration.
- [x] Implement 3D Visualizer & Slicer Studio:
  - Three.js 3D print bed viewport.
  - STL/3MF drag-and-drop model preview.
  - Slicing parameters modal (Profile, Infill, Supports, Brim).
  - 1-Click "Slice & Start Print" action button.
- [x] Build production static bundle to `backend/static/` for standalone serving.

### Task 7: Desktop Packaging & Single Launcher (`launcher/`)
- [x] Implement Python desktop launcher (`launcher/app.py`):
  - Starts FastAPI backend as a managed daemon process on a local port.
  - Boots native `pywebview` window pointing directly to the UI.
  - Handles clean SIGINT/SIGTERM shutdown of all child processes (FastAPI, OpenCV camera worker, serial thread).
- [x] Create automated build script (`scripts/build_desktop.py`) producing a single standalone Windows executable using PyInstaller.

### Task 8: End-to-End System Integration & Acceptance Gates Verification
- [x] Run full automated verification suite via `GATES.md`.
- [x] Verify complete workflow: Model upload $\to$ OrcaSlicer CLI slicing $\to$ Marlin serial streaming $\to$ Obico AI camera inference $\to$ simulated failure detection $\to$ emergency pause.
