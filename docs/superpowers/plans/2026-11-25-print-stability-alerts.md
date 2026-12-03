# Print Stability Alerts Implementation Plan

> **For agentic workers:** Execute task-by-task using systematic debugging and verification. This plan is proposed for user review; do not implement automatic printer actions while preparing the proposal.

**Goal:** Provide explainable pre-print stability warnings and reliable, job-scoped camera monitoring during printing.

**Architecture:** A shared finding contract carries independent geometry, toolpath and camera evidence. Conventional rules ship first. Extend the existing AI supervisor with health, freshness and explicit policy instead of adding a competing camera loop.

**Tech Stack:** Python/NumPy, existing Orca parser, FastAPI, React/TypeScript, OpenCV and existing CPU ONNX inference.

**Spec:** `../specs/2026-11-25-slicing-and-stability.md`.

## Global Constraints

All global constraints in the spec apply. Default new AI policy to monitor-only. Invalid mesh/camera/model evidence is Unknown. Do not call a geometric aspect ratio a measured center of mass, and do not present a handcrafted score as a calibrated print-success probability.

## Review Focus

- A raised object can look grounded if contact is measured at its own minimum Z rather than bed Z0.
- A broad object on the same plate must not hide a separate thin unstable object.
- Stale transforms, model output or frozen frames must not remain a current safety result.
- Idle-camera detections and rejected pause requests must never latch an active-print halt.
- New jobs, reconnects and camera switches must reset scoped inference state without hiding health errors.

## Task 1: Establish explicit findings and evidence validity

**Files:** Create `backend/slicer/print_findings.py`, `tests/test_print_findings.py`, `frontend/src/types/printFindings.ts`, `frontend/tests/printFindings.test.ts`; modify `backend/api/server.py`.

**Interfaces:** `PrintFinding = {code, source: geometry|toolpath|camera, severity: info|warning|error, plate_id, object_id?, affected_layers?, evidence: [{name,value,unit}], explanation, suggested_action, rule_version}`. `FindingReport = {status: ready|unknown|stale|error, scene_revision, mesh_sha256, config_sha256, findings, reasons}`. Endpoint receives the actual baked plate mesh plus object/component manifest and effective settings.

- [ ] Add contract tests rejecting a missing scene/hash version and proving a geometry change makes a prior report stale. Valid empty findings are distinct from unavailable analysis.
- [ ] Run new backend/frontend tests and confirm missing validity handling fails.
- [ ] Implement typed validation and a shared freshness check; retain old API fields temporarily for callers but stop labeling invalid inputs 100% printable.

## Task 2: Implement conventional preflight rules

**Files:** Create `backend/slicer/geometry_stability.py`, `tests/test_geometry_stability.py`; modify `backend/slicer/advanced_slicer.py` and the analyze/slice routes in `backend/api/server.py`.

**Interfaces:** `analyze_plate_geometry(mesh_path, object_manifest, effective_config, scene_revision) -> FindingReport`. Manifest identifies world-space components; the UI already bakes transforms. Recompute normals from vertices, validate counts/finite coordinates and use area-weighted measures.

- [ ] Write paired tests: grounded/raised cube; same surface with coarse/fine tessellation; 100 × 1 × 80 mm thin wall alone/with a broad second object; two grounded components/one genuinely floating component; empty/truncated/non-finite mesh.
- [ ] Confirm the current analyzer fails the raised/contact, invalid-input and tessellation expectations before replacing its relevant rules.
- [ ] Measure bed contact against physical Z0 with an explicit tolerance tied to first-layer height. Estimate connected footprint union and narrow-axis slenderness per component. Handle holes/overlapping faces without blindly summing area. Report overhang area and support-aware recommendations as risk evidence, not certain failure.
- [ ] Add rotated/scaled/translated multi-object and multi-plate tests. Applying the same transform twice must fail a fixture; equivalent baked geometry must give equivalent findings.
- [ ] Run `.venv\Scripts\python.exe -m pytest tests/test_geometry_stability.py tests/test_print_findings.py -q` and all slicer regression tests.

## Task 3: Refine warnings with actual post-slice deposition

**Files:** Create `backend/slicer/toolpath_stability.py`, `tests/test_toolpath_stability.py`; consume `backend/slicer/gcode_parser.py` canonical segments and per-role metadata without rewriting G-code.

**Interfaces:** `analyze_toolpath_stability(parsed_gcode, effective_config, object_manifest) -> FindingReport`. Use bead width, height, source ordering, roles and layer Z. Associate findings with actual layer/source ranges.

- [ ] Add fixtures for a first layer with/without brim; support reaching an overhang; unsupported islands; a bridge anchored at both ends; a floating component; separate raft/support/interface roles; and an imported file without object IDs.
- [ ] Confirm tests fail before implementing bead-footprint/layer-overlap evidence. Unknown object ownership must stay explicit; do not attach a plate-wide warning to an arbitrary object.
- [ ] Distinguish unsupported extrusion from intentional bridges, and adhesion aid from support. Compare changed settings/placements to invalidate old findings.
- [ ] Verify that analysis neither mutates canonical segments nor changes native/compatible G-code executable commands.

## Task 4: Make warnings actionable in Prepare and Preview

**Files:** Create `frontend/src/components/PrintWarningsPanel.tsx`, `frontend/tests/printWarnings.test.ts`, `scripts/verify_print_warnings.py`; modify `SlicerWorkspace.tsx` and `PreviewWorkspace.tsx`.

**Interfaces:** panel receives `FindingReport` and `onLocate({plateId,objectId?,layer?})`. The UI shows source, severity, units, reason and action, and has an explicit stale/unknown state.

- [ ] Test warning selection across plates, affected-layer navigation, readable long explanations, keyboard dismissal and a stale report after object movement.
- [ ] Implement an unobtrusive count/list near existing workflow controls. Clicking a finding locates its object or layer. Suggested orientation/brim/support changes require user action and trigger re-analysis; do not silently change a project.
- [ ] Verify grounded/floating/thin-wall fixtures in an isolated browser and actual WebView at 1366 × 768 and 1920 × 1080. Confirm model scale and native export remain unchanged.

## Task 5: Correct AI monitoring health and job scope

**Files:** Modify `backend/ai/supervisor.py`, `backend/ai/detector.py`, `backend/api/server.py`, `frontend/src/components/AiVisionPanel.tsx`, `frontend/src/components/DeviceWorkspace.tsx`; create `tests/test_ai_monitoring_policy.py` and `frontend/tests/aiHealth.test.ts`.

**Interfaces:** `AIHealth = {camera: ready|lost|frozen|unknown, model: ready|unavailable|error, last_frame_age_ms, last_inference_age_ms, active_job_id, policy: monitor_only|auto_pause}`. `AIEvidence = {source: onnx|heuristic, label, raw_score?, timestamp, job_id, persistence_ms}`. These are evidence scores, not calibrated probabilities.

- [ ] Test lost/frozen/occluded camera, model-load/inference error, disabled monitoring, idle detections, new-job reset, camera switch, and stale frames. All unavailable states must be visible and must not become zero-risk/safe.
- [ ] Inspect and document the loaded ONNX classes. The current model has a single output class for spaghetti; blob/peeling/delamination heuristics must retain heuristic provenance. Remove arbitrary confidence boosts from any user-facing probability claim.
- [ ] Require persistence in elapsed time and fresh frames from the same active job. Deduplicate alerts, reset truly consecutive evidence when it clears, and bound inference queues.
- [ ] Test that monitor-only never invokes `pause_print`, that idle/disabled/stale evidence never pauses, and that a rejected pause leaves the UI unconfirmed. Set `pause_confirmed` only after the communication layer accepts it; retain a pending/failed state otherwise.
- [ ] Expose health/policy/status in the existing AI API and Device panel. Never describe host-feed pause as an immediate physical emergency stop; firmware buffers can continue.

## Task 6: Evaluate before enabling automatic intervention

**Files:** Create `scripts/evaluate_print_monitoring.py`, `docs/verification/ai-monitoring/README.md`, and a versioned labeled-clip manifest without private images in source control.

**Interfaces:** evaluator reads complete labeled print jobs and outputs per-class precision/recall, false alarms/hour, detection delay, inference runtime and unknown-evidence coverage. Split by job and hold out machines; adjacent frames must not leak between train and evaluation.

- [ ] Create tests for job-disjoint splits and correct false-alarm/hour denominators including normal-print hours.
- [ ] Review real monitoring-only recordings under different lighting, backgrounds, materials and camera positions. Include nozzle occlusion, camera movement and normal travel as negative controls.
- [ ] Set operating thresholds only from those results, document misses/false alarms, then separately review opt-in automatic pause. If evidence is insufficient, ship monitoring/warnings with the limitation visible.

## Suggested first milestone

Tasks 1–4 form the first useful stability release: deterministic preflight plus toolpath warnings, no new automatic printer actions. Tasks 5–6 are a separate camera-monitoring release. A learned pre-print AI model is deferred until labeled outcome data exists. No production stability/AI change has been made by writing this plan, and no Git commit step is prescribed for this non-Git workspace.
