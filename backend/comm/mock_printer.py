"""
Mock Marlin 3D Printer Simulator
Provides a high-fidelity software simulation of a Marlin 2.x firmware board
for testing serial communications, checksum enforcement, temperature curves,
and emergency pause handling without physical hardware.
"""
import time
import re
from typing import List, Optional, Tuple
from backend.comm.protocol import MarlinProtocol


class MockMarlinPrinter:
    """Simulates a Marlin 2.0 controller board."""

    def __init__(self, simulate_deliberate_resend: bool = False):
        self.connected = True
        self.tool0_target = 0.0
        self.tool0_actual = 23.5
        self.bed_target = 0.0
        self.bed_actual = 22.0
        self.x = 0.0
        self.y = 0.0
        self.z = 0.0
        self.e = 0.0
        self.feedrate = 3000.0
        self.relative_positioning = False
        self.relative_extrusion = False
        self.paused = False
        self.emergency_stopped = False
        self.last_line_number = 0
        self.simulate_deliberate_resend = simulate_deliberate_resend
        self.resend_triggered = False
        self.speed_factor = 100
        self.flow_factor = 100
        self.z_offset = 0.0
        self.fan_speed = 0
        self.bed_mesh = [
            [-0.02, 0.01, 0.03, -0.01, -0.04],
            [0.01, 0.04, 0.05, 0.02, -0.02],
            [0.02, 0.06, 0.07, 0.03, -0.01],
            [-0.01, 0.03, 0.04, 0.01, -0.03],
            [-0.05, -0.02, 0.00, -0.03, -0.06]
        ]
        self.command_history: List[str] = []
        self._last_tick = time.time()

    def tick_physics(self):
        """Simulate realistic thermal rise towards targets."""
        now = time.time()
        dt = min(1.0, max(0.01, now - self._last_tick))
        self._last_tick = now

        # Heat up hotend at ~5°C / sec
        if self.tool0_actual < self.tool0_target:
            self.tool0_actual = min(self.tool0_target, self.tool0_actual + 5.0 * dt)
        elif self.tool0_actual > self.tool0_target:
            self.tool0_actual = max(self.tool0_target, self.tool0_actual - 1.5 * dt)

        # Heat up bed at ~2°C / sec
        if self.bed_actual < self.bed_target:
            self.bed_actual = min(self.bed_target, self.bed_actual + 2.0 * dt)
        elif self.bed_actual > self.bed_target:
            self.bed_actual = max(self.bed_target, self.bed_actual - 0.8 * dt)

    def process_raw_line(self, raw_line: str) -> List[str]:
        """
        Process a raw command string received from host.
        Returns list of response lines emitted by Marlin.
        """
        self.tick_physics()
        line = raw_line.strip()
        if not line:
            return []

        # Handle Line numbers and Checksums
        expected_line = self.last_line_number + 1
        line_num: Optional[int] = None

        if line.startswith("N"):
            match = re.match(r"^N(\d+)\s+(.*?)(?:\*(\d+))?$", line)
            if match:
                line_num = int(match.group(1))
                gcode_payload = match.group(2)
                provided_cs = int(match.group(3)) if match.group(3) else None

                if provided_cs is None:
                    return ["Error:No Checksum with line number", f"Resend: {expected_line}", "ok"]
                base_part = f"N{line_num} {gcode_payload}"
                expected_cs = MarlinProtocol.compute_checksum(base_part)
                if provided_cs != expected_cs:
                    return [f"Error:checksum mismatch, Expected Checksum {expected_cs}", f"Resend: {expected_line}", "ok"]
                if line_num != expected_line and not re.match(r"^M110(?:\s|$)", gcode_payload, re.IGNORECASE):
                    return [f"Error:Line Number is not Last Line Number+1, Last Line: {self.last_line_number}",
                            f"Resend: {expected_line}", "ok"]

                # Simulate a one-time test resend if requested
                if self.simulate_deliberate_resend and not self.resend_triggered and line_num == 3:
                    self.resend_triggered = True
                    return [f"Resend: {line_num}", "ok"]

                self.last_line_number = line_num
                line = gcode_payload

        self.command_history.append(line)
        return self._dispatch_gcode(line)

    def _dispatch_gcode(self, gcode: str) -> List[str]:
        """Dispatch G-code logic."""
        upper = gcode.upper().strip()

        # Emergency stop
        if upper.startswith("M112"):
            self.emergency_stopped = True
            return ["Error: Emergency Stop triggered by M112!", "ok"]

        if self.emergency_stopped:
            return ["Error:Printer halted. kill() called!"]

        if re.match(r"^M110(?:\s|$)", upper):
            number = re.search(r"\bN(\d+)", upper)
            self.last_line_number = int(number.group(1)) if number else 0
            return ["ok"]

        # M25 controls SD playback. It does not implicitly park host-streamed jobs.
        if upper.startswith("M25") or upper.startswith("M125"):
            self.paused = True
            return ["// action:pause", "ok"]

        # Resume print
        if upper.startswith("M24"):
            self.paused = False
            return ["// action:resume", "ok"]

        # Report temperatures
        if upper.startswith("M105"):
            return [
                f"ok T:{self.tool0_actual:.1f} /{self.tool0_target:.1f} B:{self.bed_actual:.1f} /{self.bed_target:.1f} @:127 B@:127"
            ]

        # Set hotend temp
        if upper.startswith("M104") or upper.startswith("M109"):
            match = re.search(r"S([\d\.]+)", upper)
            if match:
                self.tool0_target = float(match.group(1))
            return ["ok"]

        # Set bed temp
        if upper.startswith("M140") or upper.startswith("M190"):
            match = re.search(r"S([\d\.]+)", upper)
            if match:
                self.bed_target = float(match.group(1))
            return ["ok"]

        # Report position
        if upper.startswith("M114"):
            return [
                f"X:{self.x:.2f} Y:{self.y:.2f} Z:{self.z:.2f} E:{self.e:.2f} Count X:8000 Y:8000 Z:4000",
                "ok",
            ]

        # Firmware capabilities report
        if upper.startswith("M115"):
            return [
                "FIRMWARE_NAME:Marlin 2.1.2 (SmartPrint Simulator) SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:SmartPrint AI",
                "ok",
            ]

        # Endstop status report
        if upper.startswith("M119"):
            return [
                "Reporting endstop status",
                "x_min: open",
                "y_min: open",
                "z_min: TRIGGERED",
                "ok",
            ]

        # Home axes
        if upper.startswith("G28"):
            if "X" in upper or ("Y" not in upper and "Z" not in upper):
                self.x = 0.0
            if "Y" in upper or ("X" not in upper and "Z" not in upper):
                self.y = 0.0
            if "Z" in upper or ("X" not in upper and "Y" not in upper):
                self.z = 0.0
            return ["ok"]

        # Move commands
        if upper == "G90":
            self.relative_positioning = False
            return ["ok"]
        if upper == "G91":
            self.relative_positioning = True
            return ["ok"]
        if upper == "M82":
            self.relative_extrusion = False
            return ["ok"]
        if upper == "M83":
            self.relative_extrusion = True
            return ["ok"]
        if upper.startswith("G0") or upper.startswith("G1"):
            for axis, attr in [("X", "x"), ("Y", "y"), ("Z", "z"), ("E", "e")]:
                m = re.search(rf"{axis}([\d\.\-]+)", upper)
                if m:
                    value = float(m.group(1))
                    relative = self.relative_positioning or (axis == "E" and self.relative_extrusion)
                    setattr(self, attr, getattr(self, attr) + value if relative else value)
            return ["ok"]

        # Speed Factor (M220 S...)
        if upper.startswith("M220"):
            m = re.search(r"S([\d\.]+)", upper)
            if m:
                self.speed_factor = int(float(m.group(1)))
            return ["ok"]

        # Flow Factor (M221 S...)
        if upper.startswith("M221"):
            m = re.search(r"S([\d\.]+)", upper)
            if m:
                self.flow_factor = int(float(m.group(1)))
            return ["ok"]

        # Babystep Z (M290 Z...)
        if upper.startswith("M290"):
            m = re.search(r"Z([\d\.\-]+)", upper)
            if m:
                self.z_offset += float(m.group(1))
            return ["ok"]

        # Fan speed (M106 / M107)
        if upper.startswith("M106"):
            m = re.search(r"S([\d\.]+)", upper)
            self.fan_speed = int(float(m.group(1))) if m else 255
            return ["ok"]
        if upper.startswith("M107"):
            self.fan_speed = 0
            return ["ok"]

        # Bed Leveling Mesh (G29)
        if upper.startswith("G29"):
            lines = ["Bilinear Leveling Grid:"]
            lines.append("   " + "  ".join(str(i) for i in range(len(self.bed_mesh[0]))))
            for index, row in enumerate(self.bed_mesh):
                lines.append(f"{index}  " + "  ".join(f"{v:+.3f}" for v in row))
            lines.append("ok")
            return lines

        # EEPROM Save (M500) & Load (M501) & Report (M503)
        if upper.startswith("M500"):
            return ["echo:Settings Stored (M500)", "ok"]
        if upper.startswith("M501"):
            return ["echo:Settings Loaded (M501)", "ok"]
        if upper.startswith("M503"):
            return [
                "echo:  G21    ; Units in mm",
                "echo:  M92 X80.00 Y80.00 Z400.00 E93.00",
                "echo:  M203 X500.00 Y500.00 Z10.00 E50.00",
                "echo:  M204 P1000.00 R1500.00 T1000.00",
                "echo:  M301 P22.20 I1.08 D114.00",
                "ok"
            ]

        # PID Autotune (M303)
        if upper.startswith("M303"):
            return [
                "bias: 127 d: 127 min: 208.5 max: 211.2",
                "Kp: 22.20 Ki: 1.08 Kd: 114.00",
                "PID Autotune finished! Put values into EEPROM using M301 and M500",
                "ok"
            ]

        # Default fallback acknowledgment
        return ["ok"]
