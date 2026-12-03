# Slicing Latency Implementation Plan

> **For agentic workers:** Execute task-by-task using the project's systematic debugging and verification workflows. This is a proposal, not authorization to claim or deploy unmeasured performance gains.

**Goal:** Reduce measured click-to-preview latency and UI blocking without changing printer commands or model accuracy.

**Architecture:** First trace the complete path with one request ID. Optimize serialization and preview construction independently, preserving a tested data contract and exact native export. Introduce caching only with complete invalidation keys.

**Tech Stack:** Python/FastAPI, OrcaSlicer CLI, React/TypeScript, Three.js, Web Workers, Windows WebView2.

**Spec:** `../specs/2026-11-25-slicing-and-stability.md`.

## Global Constraints

All global constraints in the spec apply. No engine setting is changed merely to shorten a benchmark. Measurements must name hardware/runtime, cold/warm state, fixture hash and sample count. Do not add independent stage timings and call the sum a measured user journey.

## Review Focus

- Old results completing after a new scene/configuration must be discarded.
- Cancellation, HTTP errors and worker failures must unlock editing and release memory.
- Imported G-code and generated G-code must render identical canonical segments.
- Feature filters and layer changes must reuse valid geometry without stale colors or lost roles.
- Large multi-plate jobs must have bounded concurrency and peak memory.

## Task 1: Instrument the actual workflow

**Files:** Modify `frontend/src/components/SlicerWorkspace.tsx`, `frontend/src/components/PreviewWorkspace.tsx`, `backend/api/server.py`, `backend/slicer/orca_cli.py`. Create `frontend/src/utils/sliceTrace.ts`, `backend/slicer/slice_trace.py`, `tests/test_slice_trace.py`, `scripts/benchmark_slice_latency.py`.

**Interfaces:** `SliceTrace = {request_id: string, stages: {name: string, duration_ms: number}[], fixture_sha256: string}`; Python `SliceTrace.record(stage: str, elapsed_ms: float) -> None`. Browser durations use `performance.now`; server durations use `perf_counter`. Correlate clocks by ID, never subtract server timestamps from browser clocks.

- [ ] Write tests proving missing/failed stages are explicit, durations nonnegative, and two simultaneous request IDs cannot mix.
- [ ] Run `.venv\Scripts\python.exe -m pytest tests/test_slice_trace.py -q` and the new `frontend/tests/sliceTrace.test.ts`; confirm the initial contract tests fail before implementation.
- [ ] Record plate export, upload, profile generation, engine subprocess, output copy, parsing, analysis, response conversion/encoding, transfer, geometry build, GPU upload and first meaningful frame. Include Slice All queue time separately.
- [ ] Capture five cold and five warm runs for the supplied 140-layer file, a small cube, an arc-heavy file and a three-plate project. Save raw traces and median/p95; compare native G-code hashes and canonical segment counts.
- [ ] Exercise a failed engine request, worker cancellation and a superseded result in a real WebView. The edit lock must release in every terminal state.

## Task 2: Remove proven response overhead

**Files:** Modify `backend/api/server.py`; create `backend/slicer/preview_response.py`, `tests/test_preview_response.py`.

**Interfaces:** `encode_preview_response(payload: dict) -> Response` emits the existing public JSON schema. The existing API remains compatible; non-finite numbers must be rejected or explicitly normalized according to the existing schema, never emitted as nonstandard JSON.

- [ ] Add equivalence tests for Orca, Prusa, unknown feature labels, Unicode filenames, empty results and malformed numbers. Compare decoded payloads including segment/source metadata, not only total bytes.
- [ ] Run `.venv\Scripts\python.exe -m pytest tests/test_preview_response.py -q` and confirm the new function tests initially fail.
- [ ] Bypass recursive re-encoding only for validated primitive parser output, with bounded error handling. Evaluate compression as a separate measured experiment; do not assume smaller wire size makes loopback faster.
- [ ] Re-run all backend tests and Task 1 traces. Accept only a measured improvement with schema and command identity preserved.

## Task 3: Keep preview construction off the UI thread

**Files:** Modify `frontend/src/components/PreviewWorkspace.tsx`, `frontend/src/utils/gcodeGeometry.ts`; create `frontend/src/workers/gcodeGeometry.worker.ts`, `frontend/src/utils/previewGeometryCache.ts`, `frontend/tests/previewGeometryCache.test.ts`, `scripts/verify_preview_latency.py`.

**Interfaces:** worker input `{jobId, layerRange, segments}`; output `{jobId, layerRange, buffers: {positions, normals, colors, indices}, error?}` uses transferable ArrayBuffers. Cache keys include G-code hash, parser version, geometry version, layer and display mode. Late `jobId` results are ignored.

- [ ] Test worker/synchronous geometry equality, cancellation during import, worker error recovery, feature toggles without rebuilding untouched layers, and cache disposal on a new file.
- [ ] Run frontend tests to confirm missing worker/cache behavior fails before implementation.
- [ ] Render a useful initial layer/range progressively, then fill remaining layers. Reuse per-role buffers for visibility toggles. Keep exact G-code and full canonical segments; any optional visual LOD must be explicit and must not affect printing.
- [ ] Measure long tasks, first meaningful frame and peak memory in WebView2. Run three import/dispose cycles and assert memory is bounded after geometry disposal. Validate source-line/layer scrubbers and the user-requested role palette.

## Task 4: Cache genuine slice results without stale reuse

**Files:** Create `backend/slicer/slice_cache.py`, `tests/test_slice_cache.py`; modify `backend/api/server.py` and `frontend/src/components/SlicerWorkspace.tsx` only at the cache/result boundary.

**Interfaces:** `SliceCacheKey = hash(transformed_mesh_bytes + canonical_effective_config + filament_profile + engine_binary_version + parser_version)`. `lookup(key) -> result | None`; `store(key, result) -> None` writes atomically. No cache reuse across different baked positions/orientations, plates or startup G-code.

- [ ] Add tests that hit on exact repeated input and miss independently for position, scale, rotation, per-plate support/brim, material, engine and parser changes. Corrupt/incomplete cache entries must miss safely.
- [ ] Confirm those tests fail, implement a bounded disk/memory cache, then run the full suite.
- [ ] Benchmark repeated single-plate and three-plate workflows. Keep Orca concurrency at one until measured memory headroom supports a separately bounded increase.

## Decision gate

Report before/after traces, command hashes, source/segment equivalence, peak memory and WebView responsiveness. The present audit identifies bottlenecks; it does not yet satisfy this implementation plan. No Git commit step is prescribed because the workspace currently has no Git repository.
