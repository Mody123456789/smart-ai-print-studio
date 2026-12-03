# Slicing latency and print stability proposal

Date: 2026-11-25. Status: proposal; performance optimizations and stability/AI changes are not implemented by this document.

## User goals

- Explain slow slicing using measurements from the actual workflow.
- Explain unexpected build-plate material without confusing brim, support and raft.
- Warn about unstable placements before printing, then monitor genuine failures during a print.
- Keep model scale, plate placement, effective settings and exported printer commands authoritative.

The separately authorized edit lock, extrusion-role viewer and explicit Prusa viewer export are implementation work. They are not evidence that latency or AI accuracy has been improved.

## Evidence on the supplied file

Source SHA-256: `6b4de6e03141d2b5657978f6f838eec6472adec68dddddd3ae05ee15eb40342a`.

- The cyan footprint is `TYPE:Brim`. Embedded settings say `enable_support = 0`, `raft_layers = 0`, `brim_type = auto_brim`, `brim_width = 5`. Do not silently remove adhesion assistance from all projects.
- STL dimensions are 200 × 18 × 28 mm. Its world placement is X25–225, Y96–114, Z0–28. The G-code model bounds agree after accounting for bead width. The front purge line is a separate startup command.
- Native Orca metadata already contains the 250 × 210 mm rectangular bed. PrusaSlicer 2.9.4 does not recognize Orca as a metadata producer, so it falls back to a bed built from toolpath bounds. Its Tool coloring gives a single extruder one color. Feature type coloring needs recognized role comments.
- The explicit compatibility export adds comments and genuine mapped metadata, retaining the original Orca header and every executable command. Prusa independently recomputes print-time estimates; this is not exact estimator parity or a new Prusa slicing engine.

Measured latency evidence lives in `docs/verification/slice-performance/audit-baseline.json`. Parser median was 3.90 s; actual FastAPI response conversion 2.91 s plus JSON encoding 0.64 s; first CPU-only Node preview construction 7.76 s, warm 3.08–3.48 s. The response was 10.42 MB and preview attributes approximately 125.4 MiB. These are separate stage measurements, not an end-to-end click duration. Original engine, transfer and WebView2/GPU first-frame time remain unmeasured.

## Global constraints

- Preserve exact printer commands, physical millimetres, object transforms and per-plate effective settings.
- No automatic printer connection, heating, movement, printing or emergency action during verification.
- Default new AI policy to monitor-only; auto-pause requires explicit per-policy opt-in and an active print job.
- Missing, stale, invalid or unavailable evidence means Unknown, never a claim of safe or 100% printable.
- Existing heuristic scores are not calibrated failure probabilities; do not display them as such.
- Analyze the actual transformed plate export and retain object IDs, including separate components. The UI already bakes transforms; do not apply them twice.
- Keep original exports available. No feature may reduce G-code precision or alter extrusion to make a preview faster.
- Keep geometry preflight, post-slice evidence and camera inference separately attributable.

## Proposed delivery order

1. Measure click-to-preview, then optimize only dominant measured stages. See `../plans/2026-11-25-slice-latency.md`.
2. Add conventional preflight and post-slice warning evidence with clear units and actionable locations.
3. Add healthy/stale/unavailable AI monitoring, job-scoped state and opt-in pause policy. See `../plans/2026-11-25-print-stability-alerts.md`.
4. Consider a learned pre-print risk model only after collecting labeled print outcomes across machines, materials and orientations. No invented AI confidence before that dataset exists.

## Acceptance model

Warnings identify plate/object/layer, rule/model version, source, measured evidence, severity, explanation and suggested action. Moving an object or changing relevant settings invalidates old findings. Two independently grounded components are valid; a truly floating component must be located. A bridge with anchors is distinguished from unsupported extrusion. Pausing host streaming is described accurately: firmware may still execute buffered moves.

For camera evaluation split data by complete print job and machine, not adjacent frames. Report precision, recall, false alarms per hour, detection delay, runtime and unavailable-evidence coverage. Promotion from monitoring to automatic pause requires a separately reviewed validation result; a raw model score alone is insufficient.
