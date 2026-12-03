"""
Marlin Serial Communicator & Job Supervisor
High-performance asynchronous serial driver for Marlin 3D printers,
extracted and modernized from OctoPrint's comm layer without legacy bloat.
"""
import re
import math
import json
import time
import threading
import logging
from datetime import datetime
from enum import Enum
from typing import Dict, List, Optional, Callable, Any
from collections import deque

from backend.comm.protocol import MarlinProtocol
from backend.comm.bed_mesh import BedMeshReport
from backend.comm.mock_printer import MockMarlinPrinter

logger = logging.getLogger("marlin_comm")
wire_logger = logging.getLogger("serial_wire")
wire_logger.addHandler(logging.NullHandler())
wire_logger.propagate = False

_UNSET = object()

MOCK_BED_MESH: List[List[float]] = [
    [-0.02, 0.01, 0.03, -0.01, -0.04],
    [0.01, 0.04, 0.05, 0.02, -0.02],
    [0.02, 0.06, 0.07, 0.03, -0.01],
    [-0.01, 0.03, 0.04, 0.01, -0.03],
    [-0.05, -0.02, 0.00, -0.03, -0.06],
]


class PrinterState(str, Enum):
    CLOSED = "CLOSED"
    CONNECTING = "CONNECTING"
    OPERATIONAL = "OPERATIONAL"
    PRINTING = "PRINTING"
    PAUSED = "PAUSED"
    CANCELLING = "CANCELLING"
    ERROR = "ERROR"


class MarlinCommunicator:
    """Core communicator for Marlin 2.x 3D printers."""

    BOOT_DELAY = 1.5
    HANDSHAKE_TIMEOUT = 8.0
    ACK_TIMEOUT = 10.0
    LONG_COMMAND_TIMEOUT = 120.0
    TEMP_POLL_INTERVAL = 1.5
    RESEND_TRAILER_TIMEOUT = 1.0
    MAX_RESENDS = 5

    def __init__(self, port: Optional[str] = None, baudrate: int = 115200, mock_mode: bool = False, mock_printer: Optional[MockMarlinPrinter] = None):
        self.port = port
        self.baudrate = baudrate
        self.mock_mode = mock_mode
        self._custom_mock_printer = mock_printer
        self.state = PrinterState.CLOSED
        
        # Telemetry State
        self.temperatures: Dict[str, Dict[str, float]] = {
            "tool0": {"actual": 0.0, "target": 0.0},
            "bed": {"actual": 0.0, "target": 0.0},
        }
        self.position: Dict[str, float] = {"x": 0.0, "y": 0.0, "z": 0.0, "e": 0.0}
        self.speed_factor: int = 100
        self.flow_factor: int = 100
        self.z_offset: float = 0.0
        self.fan_speed: int = 0
        self.bed_mesh: List[List[float]] = [row[:] for row in MOCK_BED_MESH] if self.mock_mode else []
        self._mesh_report = BedMeshReport()
        self.job_progress: Dict[str, Any] = {
            "filename": None,
            "completion": 0.0,
            "current_line": 0,
            "total_lines": 0,
            "start_time": None,
            "elapsed_seconds": 0.0,
        }
        self.last_error: Optional[str] = None

        # Serial / Hardware handles
        self._serial_handle = None
        self._mock_printer: Optional[MockMarlinPrinter] = None
        
        # Protocol queues and resend buffer
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._line_counter = 0
        self._sent_buffer: Dict[int, str] = {}  # Line number -> raw command string
        self._priority_queue: deque = deque()
        self._job_lines: List[str] = []
        self._job_index = 0
        self._waiting_for_ack = False
        self._last_send_time = 0.0
        self._last_activity_time = 0.0
        self._receive_buffer = bytearray()
        self._sent_metadata: Dict[int, Dict[str, Any]] = {}
        self._replay_queue: deque = deque()
        self._awaiting_resend = False
        self._resend_trailer = False
        self._resend_trailer_deadline = 0.0
        self._resend_attempts = 0
        self._acked_job_lines: set = set()
        self._completion_fence_sent = False
        self._completion_fence_acked = False
        self._cancel_fence_acked = False
        self._firmware_restarts = 0
        # A shared event may only be reused once the previous workers have exited.
        self._lifecycle_lock = threading.RLock()

        # Background worker threads
        self._running = False
        self._comm_thread: Optional[threading.Thread] = None
        self._temp_poll_thread: Optional[threading.Thread] = None
        
        # Listeners / Callbacks
        self.on_state_change: Optional[Callable[[PrinterState], None]] = None
        self.on_telemetry_update: Optional[Callable[[Dict[str, Any]], None]] = None
        self.on_log_line: Optional[Callable[[str, str], None]] = None  # direction, line

        # Live Serial Monitor buffers, timings & statistics
        self._serial_logs: deque = deque(maxlen=2000)
        self._serial_errors: deque = deque(maxlen=200)
        self._log_seq: int = 0
        self._session_start_time: Optional[float] = None
        self._session_start_perf: Optional[float] = None
        self._pending_cmd_perf: Optional[float] = None
        self._pending_cmd_gcode: Optional[str] = None
        self._pending_cmd_line_num: Optional[int] = None
        self._current_gcode: Optional[str] = None
        self._current_line_num: Optional[int] = None
        self._recent_latencies: deque = deque(maxlen=100)
        self._tx_timestamps: deque = deque(maxlen=200)
        self._tx_count: int = 0
        self._rx_count: int = 0
        self._bytes_tx: int = 0
        self._bytes_rx: int = 0
        self._error_count: int = 0
        self._resend_count: int = 0
        self._timeout_count: int = 0
        self.firmware_name: Optional[str] = None
        self._last_response_ms: Optional[float] = None
        self._min_response_ms: Optional[float] = None
        self._max_response_ms: Optional[float] = None
        self._last_error_sec: Optional[float] = None
        self._last_error_job_sec: Optional[float] = None

    def _record_log(
        self,
        direction: str,
        message: str,
        *,
        level: str = "info",
        line_number: Optional[int] = None,
        gcode: Optional[str] = None,
        response_time_ms: Optional[float] = None,
        error_code: Optional[str] = None,
        acknowledged: bool = False,
    ) -> Dict[str, Any]:
        """Thread-safely record a serial/system/error log entry with session & job timestamps."""
        now = time.time()
        wall_time = datetime.now().strftime("%H:%M:%S.%f")[:-3]
        with self._lock:
            session_sec = (
                round(max(0.0, time.perf_counter() - self._session_start_perf), 3)
                if self._session_start_perf is not None
                else 0.0
            )
            job_start = self.job_progress.get("start_time")
            job_sec = round(max(0.0, now - job_start), 3) if job_start is not None else None
            self._log_seq += 1
            entry: Dict[str, Any] = {
                "seq": self._log_seq,
                "timestamp": now,
                "wall_time": wall_time,
                "session_sec": session_sec,
                "job_sec": job_sec,
                "direction": direction,
                "level": level,
                "message": message,
                "line_number": line_number,
                "gcode": gcode,
                "response_time_ms": response_time_ms,
                "error_code": error_code,
                "acknowledged": acknowledged,
            }
            self._serial_logs.append(entry)
            if level == "error" or direction == "ERR":
                self._error_count += 1
                self._last_error_sec = session_sec
                self._last_error_job_sec = job_sec
                self._serial_errors.append(entry)

        wire_logger.log(logging.ERROR if level == "error" else logging.WARNING if level == "warning" else logging.INFO,
                        json.dumps(entry, ensure_ascii=True))

        if self.on_log_line:
            try:
                self.on_log_line(direction, message)
            except Exception as e:
                logger.error(f"Error in on_log_line callback: {e}")

        return entry

    def set_state(self, new_state: PrinterState):
        if self.state != new_state:
            logger.info(f"Printer state changed: {self.state} -> {new_state}")
            self.state = new_state
            if self.on_state_change:
                try:
                    self.on_state_change(new_state)
                except Exception as e:
                    logger.error(f"Error in on_state_change callback: {e}")

    def _reset_telemetry(self):
        self._mesh_report.reset()
        self.temperatures = {
            "tool0": {"actual": 0.0, "target": 0.0},
            "bed": {"actual": 0.0, "target": 0.0},
        }
        self.position = {"x": 0.0, "y": 0.0, "z": 0.0, "e": 0.0}
        self.speed_factor = 100
        self.flow_factor = 100
        self.z_offset = 0.0
        self.fan_speed = 0
        self.bed_mesh = [row[:] for row in MOCK_BED_MESH] if self.mock_mode else []
        self.job_progress = {
            "filename": None,
            "completion": 0.0,
            "current_line": 0,
            "total_lines": 0,
            "start_time": None,
            "elapsed_seconds": 0.0,
        }

    def configure(
        self,
        port: Any = _UNSET,
        baudrate: Any = _UNSET,
        mock_mode: Any = _UNSET,
    ):
        """Reconfigure port, baudrate, and mock_mode between connections."""
        if self._running or self.state not in (PrinterState.CLOSED, PrinterState.ERROR):
            self.disconnect()

        with self._lock:
            if port is not _UNSET:
                self.port = port
            if baudrate is not _UNSET:
                self.baudrate = int(baudrate)
            if mock_mode is not _UNSET:
                self.mock_mode = bool(mock_mode)
            self.last_error = None
            self._reset_telemetry()
            if self.state == PrinterState.ERROR:
                self.set_state(PrinterState.CLOSED)

    def _clear_pending(self):
        self._mesh_report.reset()
        self._waiting_for_ack = False
        self._pending_cmd_perf = None
        self._pending_cmd_gcode = None
        self._pending_cmd_line_num = None

    def _fail_connection(self, message: str, code: str, *, record: bool = True):
        """Latch transport/firmware failure; an uncertain command is never skipped."""
        with self._lock:
            self.last_error = message
            if record:
                self._record_log("ERR", message, level="error", error_code=code,
                                 line_number=self._pending_cmd_line_num,
                                 gcode=self._pending_cmd_gcode)
            self._running = False
            self._stop_event.set()
            self._priority_queue.clear()
            self._replay_queue.clear()
            self._clear_pending()
            handle, self._serial_handle = self._serial_handle, None
            if handle is not None:
                try:
                    handle.close()
                except Exception as exc:
                    logger.warning("Closing failed serial transport: %s", exc)
            self.set_state(PrinterState.ERROR)

    def connect(self) -> bool:
        """Open USB, allow a board reboot, and verify numbered Marlin exchanges."""
        with self._lifecycle_lock:
            if self.state in (PrinterState.CONNECTING, PrinterState.PRINTING,
                              PrinterState.PAUSED, PrinterState.CANCELLING):
                return False
            self.disconnect()
            with self._lock:
                self.last_error = None
                self._line_counter = 0
                self._sent_buffer.clear()
                self._sent_metadata.clear()
                self._priority_queue.clear()
                self._replay_queue.clear()
                self._receive_buffer.clear()
                self._job_lines = []
                self._job_index = 0
                self._acked_job_lines.clear()
                self._awaiting_resend = False
                self._resend_trailer = False
                self._resend_attempts = 0
                self._completion_fence_sent = False
                self._completion_fence_acked = False
                self._cancel_fence_acked = False
                self._clear_pending()
                self._current_gcode = None
                self._current_line_num = None
                self._session_start_time = time.time()
                self._session_start_perf = time.perf_counter()
                self.firmware_name = None
                self._reset_telemetry()
                self._stop_event.clear()
                self.set_state(PrinterState.CONNECTING)

            if self.mock_mode:
                self._mock_printer = self._custom_mock_printer or MockMarlinPrinter()
                self._mock_printer.connected = True
                self.bed_mesh = [row[:] for row in self._mock_printer.bed_mesh]
            else:
                self._mock_printer = None
                if not self.port:
                    self._fail_connection("Cannot connect: no serial port selected", "SERIAL_OPEN_ERROR")
                    return False
                try:
                    import serial
                    self._record_log("SYS", f"Opening {self.port} @ {self.baudrate} baud; waiting for Marlin")
                    self._serial_handle = serial.Serial(
                        port=self.port, baudrate=self.baudrate, timeout=0.2, write_timeout=1.0)
                except Exception as exc:
                    self._fail_connection(f"Failed to open serial port {self.port}: {exc}", "SERIAL_OPEN_ERROR")
                    return False
                boot_until = time.monotonic() + self.BOOT_DELAY
                while time.monotonic() < boot_until and not self._stop_event.is_set():
                    for line in self._read_lines():
                        self._handle_response_line(line)
                    self._stop_event.wait(0.01)

            if self._stop_event.is_set() or not self._handshake():
                if self.state != PrinterState.ERROR:
                    self._fail_connection(
                        f"Marlin handshake failed on {self.port} @ {self.baudrate}: "
                        "no acknowledged firmware identification; check port, baud rate and USB cable",
                        "HANDSHAKE_TIMEOUT")
                return False

            with self._lock:
                self._running = True
                self.set_state(PrinterState.OPERATIONAL)
                self._record_log("SYS", "Connected in SIMULATOR mode" if self.mock_mode else
                                 f"Connected to {self.port} @ {self.baudrate} baud ({self.firmware_name})")
                self._comm_thread = threading.Thread(target=self._communication_loop, daemon=True)
                self._temp_poll_thread = threading.Thread(target=self._temperature_polling_loop, daemon=True)
                self._comm_thread.start()
                self._temp_poll_thread.start()
            return True

    def _handshake(self) -> bool:
        # M110 is intentionally N0: reconnects must not inherit board line numbers.
        # A late boot/reset invalidates that attempt, so repeat the complete exchange.
        deadline = time.monotonic() + self.HANDSHAKE_TIMEOUT
        while time.monotonic() < deadline and not self._stop_event.is_set():
            restarts = self._firmware_restarts
            self._awaiting_resend = False
            self._resend_trailer = False
            complete = True
            for number, command in ((0, "M110 N0"), (1, "M115")):
                self._waiting_for_ack = True
                if not self._send_raw_line(MarlinProtocol.format_command(number, command)):
                    return False
                attempt_deadline = min(deadline, time.monotonic() + 1.0)
                while self._waiting_for_ack and time.monotonic() < attempt_deadline and not self._stop_event.is_set():
                    for line in self._read_lines():
                        self._handle_response_line(line)
                    self._stop_event.wait(0.005)
                if self._waiting_for_ack or restarts != self._firmware_restarts:
                    complete = False
                    break
            if complete and self.firmware_name and not self._stop_event.is_set():
                self._line_counter = 1
                return True
            self._clear_pending()
        return False

    def disconnect(self):
        """Close transport and join workers before a subsequent connection starts."""
        with self._lifecycle_lock:
            self._running = False
            self._stop_event.set()
            with self._lock:
                was_connected = self.state != PrinterState.CLOSED
                handle, self._serial_handle = self._serial_handle, None
                if handle is not None:
                    try:
                        handle.close()
                    except Exception as exc:
                        self._record_log("ERR", f"Serial close error: {exc}", level="error",
                                         error_code="SERIAL_CLOSE_ERROR")
                self._priority_queue.clear()
                self._replay_queue.clear()
                self._awaiting_resend = False
                self._resend_trailer = False
                self._clear_pending()
                self._mock_printer = None
                self._receive_buffer.clear()
                self.firmware_name = None
                self.set_state(PrinterState.CLOSED)
                self._reset_telemetry()
                if was_connected:
                    self._record_log("SYS", "Disconnected from printer")
            for attr in ("_comm_thread", "_temp_poll_thread"):
                worker = getattr(self, attr)
                if worker is not None and worker is not threading.current_thread():
                    worker.join(timeout=2.0)
                    if worker.is_alive():
                        raise RuntimeError("Serial worker did not stop; reconnect refused")
                setattr(self, attr, None)

    def send_command(self, command: str, priority: bool = True) -> bool:
        """Queue one command only while a usable connection exists."""
        return self.send_commands([command], priority=priority)

    def send_commands(self, commands: List[str], priority: bool = True) -> bool:
        """Validate then append a FIFO batch atomically, including modal jogs."""
        clean = []
        for command in commands:
            cmd = command.split(";", 1)[0].strip()
            if (not cmd or "\n" in cmd or "\r" in cmd or not cmd.isascii() or cmd.upper().startswith("N") or "*" in cmd or
                    re.match(r"^M110(?:\s|$)", cmd, re.IGNORECASE)):
                return False  # Only the handshake may reset the host's sequence.
            clean.append(cmd)
        if not clean:
            return False
        with self._lock:
            if not self._running or self.state not in (PrinterState.OPERATIONAL, PrinterState.PRINTING, PrinterState.PAUSED):
                return False
            # The old priority=False path silently appended to a stale print job.
            # Direct commands always use the acknowledged command queue.
            self._priority_queue.extend(clean)
            return True

    def start_print(self, filename: str, gcode_lines: List[str]) -> bool:
        """Start a fresh host-streamed job; progress counts ACKs, never writes."""
        with self._lock:
            if not self._running or self.state != PrinterState.OPERATIONAL:
                return False
            clean_lines = [line.split(";", 1)[0].strip() for line in gcode_lines]
            clean_lines = [line for line in clean_lines if line]
            if not clean_lines or any("\n" in line or "\r" in line or not line.isascii() or line.upper().startswith("N") or "*" in line or
                                      re.match(r"^M110(?:\s|$)", line, re.IGNORECASE) for line in clean_lines):
                return False
            self._job_lines = clean_lines
            self._job_index = 0
            self._acked_job_lines.clear()
            # Retain numbering, but never attach prior-job metadata to this job.
            for metadata in self._sent_metadata.values():
                metadata.clear()
            self._completion_fence_sent = False
            self._completion_fence_acked = False
            self.job_progress = {"filename": filename, "completion": 0.0, "current_line": 0,
                                 "total_lines": len(clean_lines), "start_time": time.time(), "elapsed_seconds": 0.0}
            self.set_state(PrinterState.PRINTING)
            self._record_log("SYS", f"Print started: {filename} ({len(clean_lines)} lines)")
            return True

    def pause_print(self) -> bool:
        """Stop supplying job commands; already accepted motion may finish."""
        with self._lock:
            if self.state != PrinterState.PRINTING:
                return False
            self.set_state(PrinterState.PAUSED)
            self._record_log("SYS", "Print stream paused; firmware may finish accepted motion")
            return True

    def resume_print(self) -> bool:
        with self._lock:
            if self.state != PrinterState.PAUSED or not self._running:
                return False
            self.set_state(PrinterState.PRINTING)
            self._record_log("SYS", "Print stream resumed")
            return True

    def cancel_print(self) -> bool:
        """Discard unsent job lines; confirm shutdown only after firmware ACKs."""
        with self._lock:
            if not self._running or self.state not in (PrinterState.PRINTING, PrinterState.PAUSED):
                return False
            self.set_state(PrinterState.CANCELLING)
            self._job_lines = []
            self._job_index = 0
            self._priority_queue.clear()
            self._priority_queue.extend(["M410", "M104 S0", "M140 S0", "M107", "M400"])
            self._cancel_fence_acked = False
            self._record_log("SYS", "Cancel requested; waiting for accepted command and heater shutdown ACKs")
            return True

    def emergency_stop(self):
        """Immediately dispatch Marlin M112 kill command."""
        logger.critical("EMERGENCY STOP (M112) DISPATCHED!")
        with self._lock:
            self._priority_queue.clear()
            self._job_lines.clear()
            if self._send_raw_line("M112\n"):
                self._fail_connection("Emergency stop M112 sent; firmware reset/reconnect required", "EMERGENCY_STOP")
                return True
            return False

    def set_speed_factor(self, speed_pct: int) -> int:
        """Override live print speed feedrate percentage (M220)."""
        speed_pct = max(10, min(500, int(speed_pct)))
        if not self.send_command(f"M220 S{speed_pct}", priority=True):
            raise RuntimeError("Printer is not accepting speed commands")
        self.speed_factor = speed_pct
        logger.info(f"Speed factor updated: {speed_pct}%")
        return self.speed_factor

    def set_flow_factor(self, flow_pct: int) -> int:
        """Override live extrusion flow percentage (M221)."""
        flow_pct = max(10, min(300, int(flow_pct)))
        if not self.send_command(f"M221 S{flow_pct}", priority=True):
            raise RuntimeError("Printer is not accepting flow commands")
        self.flow_factor = flow_pct
        logger.info(f"Flow factor updated: {flow_pct}%")
        return self.flow_factor

    def set_babystep_z(self, delta_z: float) -> float:
        """Live babystep Z-offset adjustment (M290)."""
        if not self.send_command(f"M290 Z{delta_z:.3f}", priority=True):
            raise RuntimeError("Printer is not accepting babystep commands")
        self.z_offset = round(self.z_offset + delta_z, 3)
        logger.info(f"Babystep Z: delta={delta_z:.3f}mm (total={self.z_offset:.3f}mm)")
        return self.z_offset

    def set_fan_speed(self, speed_val: int) -> int:
        """Set part cooling fan speed 0-255 (M106 / M107)."""
        speed_val = max(0, min(255, int(speed_val)))
        if not self.send_command("M107" if speed_val == 0 else f"M106 S{speed_val}", priority=True):
            raise RuntimeError("Printer is not accepting fan commands")
        self.fan_speed = speed_val
        return self.fan_speed

    def request_bed_mesh(self):
        """Trigger auto bed leveling probe or mesh report (G29)."""
        return self.send_command("G29", priority=True)

    def save_eeprom(self):
        """Save active calibration settings to firmware EEPROM (M500)."""
        return self.send_command("M500", priority=True)

    def load_eeprom(self):
        """Restore settings from firmware EEPROM (M501)."""
        return self.send_command("M501", priority=True)

    def run_pid_autotune(self, heater: str = "hotend", target_temp: float = 210.0):
        """Run PID Autotune (M303 E0 or E-1)."""
        e_param = "E0" if heater == "hotend" else "E-1"
        return self.send_command(f"M303 {e_param} S{target_temp} C8", priority=True)

    def load_filament_macro(self, target_temp: float = 210.0):
        """Automated filament load & purge macro."""
        with self._lock:
            if self.state != PrinterState.OPERATIONAL:
                return False
            return self.send_commands([f"M104 S{target_temp}", "G28 X Y", "G91", "G1 Z20 F1200",
                                       f"M109 S{target_temp}", "G1 E60 F300 ; Purge", "G90"])

    def unload_filament_macro(self, target_temp: float = 210.0):
        """Automated filament retract & unload macro."""
        with self._lock:
            if self.state != PrinterState.OPERATIONAL:
                return False
            return self.send_commands([f"M104 S{target_temp}", "G28 X Y", f"M109 S{target_temp}", "G91",
                                       "G1 E10 F300 ; Quick unstick purge", "G1 E-80 F1800 ; Retract out of heatbreak",
                                       "G90", "M104 S0"])

    def _communication_loop(self):
        """A stop-and-wait sender: lost ACKs stop the job instead of skipping it."""
        while self._running and not self._stop_event.is_set():
            try:
                for line in self._read_lines():
                    self._handle_response_line(line)
                    if self.state == PrinterState.ERROR:
                        break
                with self._lock:
                    if not self._running:
                        break
                    if self.state in (PrinterState.PRINTING, PrinterState.PAUSED, PrinterState.CANCELLING):
                        self._update_elapsed()
                    if self._awaiting_resend:
                        if time.monotonic() - self._last_activity_time > self.ACK_TIMEOUT:
                            self._fail_connection("No resend request followed firmware protocol error", "RESEND_TIMEOUT")
                        continue
                    if self._resend_trailer:
                        if time.monotonic() > self._resend_trailer_deadline:
                            self._fail_connection("No trailing ACK followed Marlin resend request", "RESEND_TIMEOUT")
                        continue
                    if self._waiting_for_ack:
                        long_command = re.match(r"^(?:G0?28|G29|M109|M190|M400|M303|M600)(?:\s|$)",
                                                self._pending_cmd_gcode or "", re.IGNORECASE)
                        timeout = self.LONG_COMMAND_TIMEOUT if long_command else self.ACK_TIMEOUT
                        dwell = re.match(r"^G0?4\s+([PS])([\d.]+)", self._pending_cmd_gcode or "", re.IGNORECASE)
                        if dwell:
                            duration = float(dwell.group(2)) / (1000 if dwell.group(1).upper() == "P" else 1)
                            timeout = max(timeout, duration + self.ACK_TIMEOUT)
                        if time.monotonic() - self._last_activity_time > timeout:
                            self._timeout_count += 1
                            self._fail_connection(
                                f"ACK timeout (>{timeout:.1f}s) waiting on {self._pending_cmd_gcode}; "
                                "print stopped because command execution is uncertain", "ACK_TIMEOUT")
                        continue
                    if self.state not in (PrinterState.OPERATIONAL, PrinterState.PRINTING,
                                          PrinterState.PAUSED, PrinterState.CANCELLING):
                        continue
                    if self._replay_queue:
                        number = self._replay_queue.popleft()
                        self._waiting_for_ack = True
                        self._send_raw_line(self._sent_buffer[number])
                        continue
                    next_cmd = None
                    metadata = {}
                    if self._priority_queue:
                        next_cmd = self._priority_queue.popleft()
                        if self.state == PrinterState.CANCELLING and not self._priority_queue:
                            metadata = {"cancel_fence": True}
                    elif self.state == PrinterState.PRINTING and self._job_index < len(self._job_lines):
                        next_cmd = self._job_lines[self._job_index]
                        self._job_index += 1
                        metadata = {"job_line": self._job_index}
                    elif self.state == PrinterState.PRINTING and not self._completion_fence_sent:
                        # A command ACK means accepted by Marlin; M400 waits for physical moves.
                        next_cmd = "M400"
                        metadata = {"completion_fence": True}
                        self._completion_fence_sent = True
                    if next_cmd is not None:
                        self._resend_attempts = 0
                        self._line_counter += 1
                        number = self._line_counter
                        formatted = MarlinProtocol.format_command(number, next_cmd)
                        self._sent_buffer[number] = formatted
                        self._sent_metadata[number] = metadata
                        while len(self._sent_buffer) > 64:
                            oldest = min(self._sent_buffer)
                            del self._sent_buffer[oldest]
                            self._sent_metadata.pop(oldest, None)
                        self._waiting_for_ack = True
                        self._send_raw_line(formatted)
                    elif self.state == PrinterState.PRINTING and self._completion_fence_acked:
                        self.job_progress["completion"] = 100.0
                        self._update_elapsed()
                        self.set_state(PrinterState.OPERATIONAL)
                        self._record_log("SYS", "Print job completed (100%); motion planner drained")
                    elif self.state == PrinterState.CANCELLING and self._cancel_fence_acked:
                        self._update_elapsed()
                        self.set_state(PrinterState.OPERATIONAL)
                        self._record_log("SYS", "Print cancelled; heater-off commands acknowledged")
            except Exception as exc:
                self._fail_connection(f"Serial worker failed: {exc}", "SERIAL_WORKER_ERROR")
            finally:
                self._stop_event.wait(0.005)

    def _update_elapsed(self):
        if self.job_progress.get("start_time") is not None:
            self.job_progress["elapsed_seconds"] = round(time.time() - self.job_progress["start_time"], 1)

    def _temperature_polling_loop(self):
        # Do not preempt a busy command or fill a paused/heating queue with polls.
        while not self._stop_event.wait(self.TEMP_POLL_INTERVAL):
            with self._lock:
                if self._running and self.state in (PrinterState.OPERATIONAL, PrinterState.PRINTING, PrinterState.PAUSED):
                    if not self._waiting_for_ack and not self._priority_queue and not self._replay_queue:
                        self._priority_queue.append("M105")

    def _send_raw_line(self, raw_str: str) -> bool:
        """Write once, surface every failure, and attribute ACK latency to this write."""
        line_num, gcode = MarlinProtocol.extract_line_and_gcode(raw_str)
        with self._lock:
            now = time.perf_counter()
            self._pending_cmd_perf = now
            self._pending_cmd_gcode = gcode
            self._pending_cmd_line_num = line_num
            self._current_gcode = gcode
            self._current_line_num = line_num
            self._last_send_time = time.time()
            self._last_activity_time = time.monotonic()
            payload = raw_str.encode("ascii", errors="strict")
            try:
                if self._serial_handle is not None:
                    written = self._serial_handle.write(payload)
                    self._bytes_tx += written or 0
                    if written != len(payload):
                        raise IOError(f"Short serial write: accepted {written!r} of {len(payload)} bytes")
                elif self._mock_printer is not None and self._mock_printer.connected:
                    self._bytes_tx += len(payload)
                else:
                    raise IOError("Serial transport is not connected")
            except Exception as exc:
                self._fail_connection(f"Serial write error sending {raw_str.strip()}: {exc}", "SERIAL_WRITE_ERROR")
                return False
            self._tx_count += 1
            self._tx_timestamps.append(now)
            self._record_log("TX", raw_str.strip(), line_number=line_num, gcode=gcode)
            if self._mock_printer is not None:
                # Schedule simulator replies through the same receive loop as USB.
                # Inline dispatch used to let resend/trailing ACKs recurse out of order.
                for response in self._mock_printer.process_raw_line(raw_str):
                    self._receive_buffer.extend((response + "\n").encode("ascii"))
            return True

    def _read_lines(self) -> List[str]:
        """Preserve partial PySerial reads; only newline-terminated replies are parsed."""
        with self._lock:
            handle = self._serial_handle
            if handle is not None:
                try:
                    if not handle.is_open:
                        raise IOError("Serial port was closed")
                    budget = 65536
                    while budget > 0:
                        available = handle.in_waiting
                        if not available:
                            break
                        chunk = handle.read(min(available, 4096, budget))
                        if not chunk:
                            break
                        budget -= len(chunk)
                        self._bytes_rx += len(chunk)
                        self._receive_buffer.extend(chunk)
                except Exception as exc:
                    self._fail_connection(f"Serial read error: {exc}", "SERIAL_READ_ERROR")
                    return []
            elif self._mock_printer is not None:
                self._bytes_rx += len(self._receive_buffer)
            if len(self._receive_buffer) > 65536:
                self._fail_connection("Serial receive buffer exceeded 64 KiB without framing", "SERIAL_FRAME_ERROR")
                return []
            lines = []
            while b"\n" in self._receive_buffer:
                raw, _, rest = self._receive_buffer.partition(b"\n")
                self._receive_buffer = bytearray(rest)
                text = raw.decode("ascii", errors="replace").strip()
                if text:
                    lines.append(text)
            return lines

    def _handle_response_line(self, line: str):
        """Consume one framed response without recursively sending inside RX batches."""
        with self._lock:
            self._rx_count += 1
            pending_gcode = self._pending_cmd_gcode
            pending_line = self._pending_cmd_line_num
            latency = (round((time.perf_counter() - self._pending_cmd_perf) * 1000, 2)
                       if self._pending_cmd_perf is not None else None)
            is_ack = MarlinProtocol.is_ok(line)
            advanced_ack = re.match(r"^ok\s+N(\d+)(?:\s|$)", line, re.IGNORECASE) if is_ack else None
            acknowledged = bool(is_ack and self._waiting_for_ack and not self._awaiting_resend
                                and (not advanced_ack or int(advanced_ack.group(1)) == pending_line))
            resend = MarlinProtocol.parse_resend(line)
            error = MarlinProtocol.parse_error(line)
            # Build timestamps contain colons; stop at the next named field.
            firmware = re.search(r"FIRMWARE_NAME:(.+?)(?:\s+[A-Z_]+:|$)", line)
            if firmware:
                self.firmware_name = firmware.group(1).strip()
            if line.strip().lower() == "start":
                self._record_log("RX", line)
                self._firmware_restarts += 1
                if self.state == PrinterState.CONNECTING:
                    self._clear_pending()
                    self.firmware_name = None
                else:
                    self._fail_connection("Printer firmware reset during connection; reconnect required", "FIRMWARE_RESET")
                return

            if resend is not None:
                self._record_log("RX", line, line_number=resend, gcode=pending_gcode,
                                 error_code="RESEND_REQUEST", level="warning")
                self._resend_count += 1
                self._resend_attempts += 1
                if self._resend_attempts > self.MAX_RESENDS:
                    self._fail_connection("Marlin resend retry limit exceeded; check USB cable and baud rate", "RESEND_LIMIT")
                    return
                if self.state == PrinterState.CONNECTING:
                    self._firmware_restarts += 1
                    self._clear_pending()
                    return
                numbers = range(resend, self._line_counter + 1)
                if resend > self._line_counter or any(n not in self._sent_buffer for n in numbers):
                    self._fail_connection(f"Cannot resend line {resend}: outside retained command history", "RESEND_UNAVAILABLE")
                    return
                self._replay_queue = deque(numbers)
                self._awaiting_resend = False
                self._resend_trailer = True
                self._resend_trailer_deadline = time.monotonic() + self.RESEND_TRAILER_TIMEOUT
                self._clear_pending()
                # The trailing 'ok' emitted with Resend belongs to the rejected
                # command. The next replay is sent only after the RX batch drains.
                return

            if self._resend_trailer and is_ack:
                # Marlin flush_and_request_resend emits Resend then ok. That
                # trailer may arrive in another USB packet, even byte by byte.
                self._record_log("RX", line, error_code="RESEND_TRAILER")
                self._resend_trailer = False
                return

            if error:
                self._record_log("ERR" if error["level"] == "error" else "WARN", line,
                                 level=error["level"], line_number=pending_line, gcode=pending_gcode,
                                 response_time_ms=latency, error_code=error["code"])
                if error["code"] in ("CHECKSUM_MISMATCH", "LINE_NUMBER_MISMATCH"):
                    self._awaiting_resend = True
                    self._last_activity_time = time.monotonic()
                    return
                if error["level"] == "error":
                    self._fail_connection(line, error["code"], record=False)
                    return
            else:
                self._record_log("RX", line, line_number=pending_line, gcode=pending_gcode,
                                 response_time_ms=latency if is_ack and self._waiting_for_ack else None,
                                 acknowledged=acknowledged)

            if not is_ack:
                self._mesh_report.feed(line)
            temperatures = MarlinProtocol.parse_temperature(line)
            if temperatures:
                for heater in ("tool0", "bed"):
                    for field in ("actual", "target"):
                        if f"{heater}_{field}" in temperatures:
                            self.temperatures[heater][field] = temperatures[f"{heater}_{field}"]
            position = MarlinProtocol.parse_position(line)
            if position:
                self.position.update(position)
            if (temperatures or position) and self.on_telemetry_update:
                try:
                    self.on_telemetry_update({"temperatures": self.temperatures, "position": self.position})
                except Exception as exc:
                    logger.warning("Telemetry callback failed: %s", exc)
            if MarlinProtocol.is_busy(line) or (temperatures and re.match(
                    r"^(?:M109|M190|M303)(?:\s|$)", pending_gcode or "", re.IGNORECASE)):
                self._last_activity_time = time.monotonic()
            if is_ack and self._waiting_for_ack and not self._awaiting_resend:
                advanced = advanced_ack
                if advanced and int(advanced.group(1)) != pending_line:
                    self._record_log("WARN", f"Ignoring ACK for N{advanced.group(1)} while waiting for N{pending_line}",
                                     error_code="STALE_ACK", level="warning")
                    return
                mesh = self._mesh_report.finish()
                if mesh is not None:
                    self.bed_mesh = mesh
                if latency is not None:
                    self._last_response_ms = latency
                    self._min_response_ms = latency if self._min_response_ms is None else min(latency, self._min_response_ms)
                    self._max_response_ms = latency if self._max_response_ms is None else max(latency, self._max_response_ms)
                    self._recent_latencies.append({"seq": self._log_seq, "ms": latency,
                                                   "gcode": pending_gcode or "", "session_sec": round(
                                                       time.perf_counter() - (self._session_start_perf or time.perf_counter()), 3)})
                metadata = self._sent_metadata.get(pending_line, {})
                if metadata.get("job_line") and self.state in (PrinterState.PRINTING, PrinterState.PAUSED):
                    self._acked_job_lines.add(metadata["job_line"])
                    count = len(self._acked_job_lines)
                    self.job_progress["current_line"] = count
                    # 100% is reserved for the M400 completion fence ACK.
                    self.job_progress["completion"] = min(99.99, round(100 * count / len(self._job_lines), 2))
                    self._update_elapsed()
                if metadata.get("completion_fence"):
                    self._completion_fence_acked = True
                if metadata.get("cancel_fence"):
                    self._cancel_fence_acked = True
                self._clear_pending()

    def get_serial_logs(
        self,
        since_seq: int = 0,
        limit: int = 500,
        direction: Optional[str] = None,
        search: Optional[str] = None,
        hide_m105: bool = False,
    ) -> Dict[str, Any]:
        """Return filtered serial log entries, recent errors, and live stats."""
        with self._lock:
            dir_filter = direction.upper().strip() if direction else None
            if dir_filter == "ALL":
                dir_filter = None
            search_lower = search.lower().strip() if search else None

            filtered: List[Dict[str, Any]] = []
            for entry in self._serial_logs:
                if entry["seq"] <= since_seq:
                    continue
                if hide_m105 and (entry.get("gcode") or "").upper().startswith("M105"):
                    continue
                if dir_filter and entry["direction"].upper() != dir_filter:
                    continue
                if search_lower:
                    haystack = " ".join(
                        [
                            entry.get("message") or "",
                            entry.get("gcode") or "",
                            entry.get("error_code") or "",
                        ]
                    ).lower()
                    if search_lower not in haystack:
                        continue
                filtered.append(entry)

            if limit > 0 and len(filtered) > limit:
                filtered = filtered[-limit:]

            return {
                "logs": filtered,
                "errors": list(self._serial_errors),
                "stats": self.get_serial_stats(),
                "last_seq": self._log_seq,
            }

    def get_serial_stats(self) -> Dict[str, Any]:
        """Compute live serial communication latency, throughput, and error statistics."""
        with self._lock:
            now_perf = time.perf_counter()
            latencies = [item["ms"] for item in self._recent_latencies if item.get("ms") is not None]
            avg_ms: Optional[float] = None
            p95_ms: Optional[float] = None
            if latencies:
                avg_ms = round(sum(latencies) / len(latencies), 2)
                sorted_lats = sorted(latencies)
                p95_idx = min(len(sorted_lats) - 1, max(0, math.ceil(0.95 * len(sorted_lats)) - 1))
                p95_ms = round(sorted_lats[p95_idx], 2)

            cutoff = now_perf - 5.0
            recent_tx = sum(1 for ts in self._tx_timestamps if ts >= cutoff)
            commands_per_sec = round(recent_tx / 5.0, 2)

            ack_wait_ms = (
                round(max(0.0, (now_perf - self._pending_cmd_perf) * 1000.0), 2)
                if (self._waiting_for_ack and self._pending_cmd_perf is not None)
                else 0.0
            )
            session_uptime_sec = (
                round(max(0.0, now_perf - self._session_start_perf), 2)
                if (self._session_start_perf is not None and self.state != PrinterState.CLOSED)
                else 0.0
            )

            return {
                "tx_count": self._tx_count,
                "rx_count": self._rx_count,
                "error_count": self._error_count,
                "resend_count": self._resend_count,
                "timeout_count": self._timeout_count,
                "last_response_ms": self._last_response_ms,
                "avg_response_ms": avg_ms,
                "min_response_ms": self._min_response_ms,
                "max_response_ms": self._max_response_ms,
                "p95_response_ms": p95_ms,
                "commands_per_sec": commands_per_sec,
                "current_gcode": self._current_gcode,
                "current_line_number": self._current_line_num,
                "waiting_for_ack": self._waiting_for_ack,
                "ack_wait_ms": ack_wait_ms,
                "session_uptime_sec": session_uptime_sec,
                "last_error": self.last_error,
                "last_error_sec": self._last_error_sec,
                "last_error_job_sec": self._last_error_job_sec,
                "recent_latencies": list(self._recent_latencies)[-40:],
                "last_seq": self._log_seq,
                "port": self.port,
                "baudrate": self.baudrate,
                "simulator": self.mock_mode,
                "firmware_name": self.firmware_name,
                "queue_depth": len(self._priority_queue),
                "sent_buffer_size": len(self._sent_buffer),
                "bytes_tx": self._bytes_tx,
                "bytes_rx": self._bytes_rx,
            }

    def clear_serial_logs(self) -> None:
        """Clear buffered serial logs, error history, and latency counters."""
        with self._lock:
            self._serial_logs.clear()
            self._serial_errors.clear()
            self._recent_latencies.clear()
            self._tx_timestamps.clear()
            self._tx_count = 0
            self._rx_count = 0
            self._bytes_tx = 0
            self._bytes_rx = 0
            self._error_count = 0
            self._resend_count = 0
            self._timeout_count = 0
            self._last_response_ms = None
            self._min_response_ms = None
            self._max_response_ms = None
            self._last_error_sec = None
            self._last_error_job_sec = None

    def export_serial_logs_text(self) -> str:
        """Export buffered serial logs as human-readable plain text."""
        with self._lock:
            lines: List[str] = []
            for entry in self._serial_logs:
                job_part = f" job+{entry['job_sec']:.3f}s" if entry.get("job_sec") is not None else ""
                err_part = f" [{entry['error_code']}]" if entry.get("error_code") else ""
                lat_part = (
                    f" ({entry['response_time_ms']:.2f}ms)"
                    if entry.get("response_time_ms") is not None
                    else ""
                )
                lines.append(
                    f"[{entry['wall_time']}] (+{entry['session_sec']:.3f}s{job_part}) "
                    f"[{entry['direction']}]{err_part} {entry['message']}{lat_part}"
                )
            return ("\n".join(lines) + "\n") if lines else ""
