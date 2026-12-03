"""
Marlin Serial Protocol Parser & Command Formatter
Implements the core Marlin 2.x communication protocol, checksumming,
resend requests, and telemetry extraction.
"""
import re
from typing import Dict, Optional, Tuple


class MarlinProtocol:
    """Protocol helper for Marlin 3D printer serial communications."""

    # Regex patterns for telemetry
    # Example: "ok T:205.2 /210.0 B:60.1 /60.0 @:64 B@:127"
    NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)"
    TEMP_PATTERN = re.compile(
        rf"(?<!\w)(?P<heater>T0?|B):(?P<actual>{NUMBER})(?:\s*/\s*(?P<target>{NUMBER}))?(?=\s|$)"
    )

    # Example: "X:100.00 Y:50.00 Z:12.40 E:15.20 Count X:8000 Y:4000 Z:4960"
    POS_PATTERN = re.compile(
        rf"X:(?P<x>{NUMBER})\s+Y:(?P<y>{NUMBER})\s+Z:(?P<z>{NUMBER})\s+E:(?P<e>{NUMBER})(?=\s|$)"
    )

    # Example: "Resend: 14" or "rs 14"
    RESEND_PATTERN = re.compile(r"^\s*(?:Resend\s*:?|rs\s*:?)\s*N?\s*(?P<line>\d+)\b", re.IGNORECASE)

    @staticmethod
    def compute_checksum(command: str) -> int:
        """
        Compute standard RepRap / Marlin XOR checksum.
        Calculates XOR over every character before any '*' or newline.
        """
        # Strip trailing comments or line endings
        cmd = command.split("*")[0].split(";")[0].strip()
        cs = 0
        for char in cmd:
            cs ^= ord(char)
        return cs & 0xFF

    @classmethod
    def format_command(cls, line_number: int, command: str) -> str:
        """
        Format command with Marlin line number and checksum.
        Example: "G28" -> "N1 G28*42\n"
        """
        clean_cmd = command.split(";")[0].strip()
        base = f"N{line_number} {clean_cmd}"
        cs = cls.compute_checksum(base)
        return f"{base}*{cs}\n"

    @classmethod
    def parse_temperature(cls, line: str) -> Optional[Dict[str, float]]:
        """
        Extract hotend and bed temperatures from Marlin response line.
        Return only observed heater fields; absent sensors must not become zero.
        """
        result = {}
        for match in cls.TEMP_PATTERN.finditer(line):
            heater = "bed" if match.group("heater") == "B" else "tool0"
            result[f"{heater}_actual"] = float(match.group("actual"))
            if match.group("target") is not None:
                result[f"{heater}_target"] = float(match.group("target"))
        return result or None

    @classmethod
    def parse_position(cls, line: str) -> Optional[Dict[str, float]]:
        """
        Extract X, Y, Z, E positions from Marlin M114 response.
        """
        match = cls.POS_PATTERN.search(line)
        if not match:
            return None
        return {
            "x": float(match.group("x")),
            "y": float(match.group("y")),
            "z": float(match.group("z")),
            "e": float(match.group("e")),
        }

    @classmethod
    def parse_resend(cls, line: str) -> Optional[int]:
        """Check if line is a resend request from printer."""
        match = cls.RESEND_PATTERN.search(line)
        if match:
            return int(match.group("line"))
        return None

    @staticmethod
    def is_ok(line: str) -> bool:
        """Only a leading complete 'ok' token acknowledges a serial command."""
        return re.match(r"^ok(?:\s|$)", line.strip(), re.IGNORECASE) is not None

    @staticmethod
    def is_busy(line: str) -> bool:
        """Return True if printer reports busy (e.g. heating or long move)."""
        return "echo:busy: processing" in line or "busy:" in line.lower()

    @classmethod
    def parse_error(cls, line: str) -> Optional[Dict[str, str]]:
        """
        Inspect a Marlin response line for firmware errors or warnings.
        Returns {"level": "error"|"warning", "code": <CODE>, "message": <line>} or None.
        """
        stripped = line.strip()
        if not stripped:
            return None
        lower = stripped.lower()

        rules = [
            ("thermal runaway", "error", "THERMAL_RUNAWAY"),
            ("mintemp", "error", "MINTEMP"),
            ("maxtemp", "error", "MAXTEMP"),
            ("heating failed", "error", "HEATING_FAILED"),
            ("checksum mismatch", "error", "CHECKSUM_MISMATCH"),
            ("no checksum with line number", "error", "CHECKSUM_MISMATCH"),
            ("line number is not last line number", "error", "LINE_NUMBER_MISMATCH"),
        ]
        for needle, level, code in rules:
            if needle in lower:
                return {"level": level, "code": code, "message": stripped}

        if (
            re.search(r"\bm112\b", lower) and lower.startswith("error:")
            or "emergency stop" in lower
            or "printer halted" in lower
            or "kill()" in lower
            or stripped.startswith("!!")
        ):
            return {"level": "error", "code": "EMERGENCY_STOP", "message": stripped}

        if "unknown command" in lower:
            return {"level": "warning", "code": "UNKNOWN_COMMAND", "message": stripped}

        if lower.startswith("error:") or " error:" in lower:
            return {"level": "error", "code": "FIRMWARE_ERROR", "message": stripped}

        return None

    @classmethod
    def extract_line_and_gcode(cls, line: str) -> Tuple[Optional[int], str]:
        """Extract Marlin line number and bare G-code command from a raw transmitted line."""
        stripped = line.strip()
        m = re.match(r"^N(\d+)\s+(.*?)(?:\*\d+)?$", stripped)
        if m:
            return int(m.group(1)), m.group(2).strip()
        return None, stripped
