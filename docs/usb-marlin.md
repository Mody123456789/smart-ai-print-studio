# USB Marlin workflow in Smart AI Print Studio

Start `dist/SmartPrintStudio/SmartPrintStudio.exe`. This opens Smart AI Print Studio's own interface. The bundled Orca engine runs in the background for slicing and project generation.

1. Connect the printer's USB-B socket to the computer with a data-capable cable and power the printer as its manufacturer requires. Close any other program using that printer's serial port.
2. Click **Connect**, refresh ports, and select the printer's actual COM port by its description. No port is preselected. Choose the baud rate configured in that printer's firmware; the dialog includes 115200 and 250000. A simulator connection is a separate, explicitly labelled choice in setup.
3. Wait for the app to finish its firmware handshake. **OPERATIONAL** requires an acknowledged line-number reset and firmware identification. Port open alone is not a successful connection. A failure stays visible in the dialog and serial diagnostics.

Saved automatic serial connection is attempted only when that saved port is currently enumerated as USB. A stale PCI, Bluetooth, or absent port is skipped and logged, while manual port selection remains available. This prevents the legacy COM3 setting from automatically opening the Intel management port observed during review.

4. Open **Serial**, send the information command `M115`, and inspect the TX, firmware reply and ACK entries. The monitor shows timestamps, line numbers, errors, response timing and export. Export diagnostics before clearing the visible log when troubleshooting.
5. In **Prepare**, import your own models, select the correct machine dimensions/nozzle and filament temperatures, arrange and ground objects, and enable normal or tree supports as needed. **Slice plate** uses the active plate; **Slice all** processes every populated plate.
6. Review the generated toolpaths in **Preview**. The selected preview plate determines its G-code download. **Export G-code file** saves the actual Orca-generated file through the desktop download dialog. Printing requires a connected, idle printer and a valid generated or uploaded G-code file.
7. **Print to Marlin Device** streams numbered/checksummed commands. Progress advances on acknowledgements. Completion waits for the final `M400` acknowledgement. A lost ACK or transport failure stops the job and reports an error; it does not skip an uncertain movement.

Pause stops the host stream; already accepted firmware moves may finish. Resume continues that stream. Cancel queues quick-stop, heater/fan shutdown, and a final completion fence and remains **CANCELLING** until those commands are acknowledged. Blocking firmware commands may delay normal cancellation. **M112** is the separate emergency-stop action and requires firmware reset/reconnection afterward. The app does not claim that pausing parks the nozzle.

Desktop diagnostic files are under `%LOCALAPPDATA%/SmartPrintAI/`: `smartprint.log` contains application events, while `serial.log` contains JSON wire records. Wire logs rotate at 8 MiB with three backups. Clearing the monitor does not erase the persisted wire history.

## Evidence and current hardware boundary

On November 25, 2026, read-only port enumeration showed COM3 as Intel Active Management Technology SOL and COM5/COM6 as Bluetooth serial ports. None was identified as the USB printer. Do not select COM3 merely because it exists. Refresh after connecting the printer; the available ports may change.

The historical application log from November 23 contained repeated `ClearCommError failed (OSError(22, 'Incorrect function.', None, 1))` read errors. The repaired transport closes a failed port, stops its workers and retains one latched error rather than retrying indefinitely. Regression tests reproduce this failure through a scripted serial transport.

Automated evidence covers actual Orca slicing and exports, the actual packaged desktop UI, strict scripted USB serial exchanges, and explicitly labelled simulation. It does not certify a real printer, cable, driver, firmware baud rate, heating, movement, extrusion or physical print. No physical serial port is opened by the verification scripts.
