# Bed mesh and filament controls implementation plan

Goal: Display the real 4x4 G29 report and make manual extrusion and filament change accessible in Device.

Architecture: Collect the indexed bilinear report in the serial layer and publish only on a valid command acknowledgement. Use the existing websocket matrix and heatmap. Add a small Filament section to Axis Motion using the current font, colors and button classes; preserve the surrounding layout.

Constraints: Never open hardware during verification. Never run a physical probe, extrusion, heat or M600 command. Preserve the previous handshake repair. Manual filament actions require an idle connection; extrusion requires a measured hotend temperature of at least 170 C. Do not disable firmware cold-extrusion protection.

1. Add regression tests using the exact recorded 4x4 report, including signed values, telemetry interleaving, missing ACK, malformed rows and reconnect reset. Confirm a failure before implementing.
2. Add backend/comm/bed_mesh.py with a bounded report collector; feed it from MarlinCommunicator and commit the numeric matrix on a valid ACK. Keep the existing matrix if a new report is malformed or not acknowledged.
3. Expose Extrude 5 mm, Retract 5 mm and Change filament (M600) in Device -> Axis Motion. Manual E moves explicitly use 300 mm/min via the existing jog endpoint. Add server temperature checks and an idle-only filament/change route. Show firmware support and heating requirements in the interface.
4. Verify the backend tests and the actual production interface in an isolated browser with replayed serial output. Check exact mesh values, colored cells, command payloads and disabled controls. Review the screenshot.
5. Rebuild the Windows executable and verify its embedded collector with the same recorded report. Report source/package checks separately from physical hardware verification.

Review focus: partial reports must not overwrite a valid mesh; row and column indices must not become heights; repeated reports must replace rather than append; stale ACKs must not complete a report; filament buttons must not issue commands while cold or printing.
