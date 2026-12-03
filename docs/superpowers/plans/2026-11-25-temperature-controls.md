# Temperature controls implementation plan

Goal: Make Set buttons communicate pending versus accepted requests reliably without changing the firmware ACK protocol.

Evidence: Five M140 S60 requests were transmitted immediately after a long G29 completed. Current forms use step=1, treat blank as zero, never await acceptance, and leave drafts unchanged after presets.

1. Test invalid, blank, fractional, preset and delayed requests in an isolated browser. Never contact the user's running app or physical printer.
2. Extract a shared TemperatureControl component retaining existing heater styles. Use explicit finite/range validation, step=any, per-heater duplicate protection and preset draft updates. Preserve user typing across telemetry updates.
3. Return boolean request acceptance from App and bound only temperature HTTP requests to 10 seconds. Show Sending, Queued (including current busy command), and Accepted only after the matching serial ACK. Do not represent queue acceptance as physical heating completion.
4. Keep the serial command queue unchanged. Enforce the existing UI maxima (hotend 300 C and bed 130 C) on the API too. Run backend and browser regression checks, then inspect the screenshot.
5. Build to dist/temperature-controls-update so the open previous package is untouched. Inspect the embedded frontend and retain the bed-mesh and firmware timestamp regressions.
