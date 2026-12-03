# SmartPrint USB workflow repair plan

Goal: restore the user's own desktop UI and verify preparation, supports, slicing, preview, export and USB Marlin printing without presenting simulation as hardware proof.

Architecture: SmartPrint React/Three.js in its original PyWebView desktop shell, headless Orca CLI for real slicing, existing FastAPI and Marlin serial driver for USB. Remove automatic external GUI handoffs. Preserve the current design and earlier geometry/parser repairs.

Spec: user requests of 2026-11-25, including the correction that SmartPrint must remain the app and Orca's GUI must not replace it. Detailed inventory and ownership: .unlazy/marlin-workflow/PLAN.md.

- [x] Restore default SmartPrint desktop launch and test it.
- [x] Review serial logs and fix USB handshake, ACK/resend, errors and job lifecycle.
- [x] Verify connection selection, serial monitor and visible API errors in SmartPrint.
- [x] Remove external GUI handoffs, verify actual supports and current-geometry slice/export.
- [x] Exercise browser workflow with simulated serial transport, rebuild package and inspect the actual SmartPrint window.
- [x] Reconcile tests, logs, hardware limitations and concise USB connection instructions.

Software and packaged-desktop gates passed on November 25, 2026, including a real-Orca source catalogue run. The browser workflow test now waits for the UI's slicing disabled-to-enabled transition and captures failed HTTP responses, avoiding its prior completion-timing race. Physical USB printing remains unverified because no USB printer was available; see `docs/usb-marlin.md`.
