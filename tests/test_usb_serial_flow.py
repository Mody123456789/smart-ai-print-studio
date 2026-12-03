"""Exercise the real PySerial path with a strict, byte-oriented USB transport.

Never opens a COM port. Unlike the simulator this transport checks numbering,
checksums and startup, and can hold replies or split one reply across reads.
"""
import threading
import time
from collections import deque

import pytest

from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
from backend.comm.protocol import MarlinProtocol


def until(predicate, timeout=2.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.003)
    assert predicate(), "condition did not become true"


class ScriptedSerial:
    """A physical transport double: firmware execution is explicitly scripted."""
    def __init__(self, *, identify=True):
        self.is_open = True
        self.identify = identify
        self.last_line = 0
        self.incoming = deque([b"start\r\n"])
        self.writes = []
        self.executed = []
        self.hold = set()
        self.fail_write = False
        self.short_write = False
        self.fail_read = False
        self.bytes_delivered = 0
        self.on_command = None
        self.lock = threading.RLock()

    def emit(self, *chunks):
        with self.lock:
            self.incoming.extend(c.encode("ascii") if isinstance(c, str) else c for c in chunks)

    @property
    def in_waiting(self):
        if self.fail_read or not self.is_open:
            raise OSError(22, "ClearCommError failed: Incorrect function.")
        with self.lock:
            return len(self.incoming[0]) if self.incoming else 0

    def read(self, size=1):
        with self.lock:
            if not self.incoming:
                return b""
            data = self.incoming.popleft()
            result, rest = data[:size], data[size:]
            if rest:
                self.incoming.appendleft(rest)
            self.bytes_delivered += len(result)
            return result

    def readline(self):
        # PySerial is permitted to return an incomplete line on timeout.
        return self.read(4096)

    def write(self, data):
        if self.fail_write:
            raise OSError("USB write failed")
        if self.short_write:
            return len(data) - 1
        raw = data.decode("ascii")
        with self.lock:
            self.writes.append(raw)
            number, command = MarlinProtocol.extract_line_and_gcode(raw)
            if number is not None:
                assert "*" in raw, "numbered command lacks checksum"
                assert int(raw.split("*")[-1]) == MarlinProtocol.compute_checksum(raw)
                if not command.startswith("M110") and number != self.last_line + 1:
                    self.emit(f"Error:Line Number is not Last Line Number+1, Last Line: {self.last_line}\nResend: {self.last_line + 1}\nok\n")
                    return len(data)
                self.last_line = number
            self.executed.append(command)
            if self.on_command and self.on_command(number, command):
                return len(data)
            if command in self.hold:
                return len(data)
            if command.startswith("M115"):
                if self.identify:
                    self.emit("FIRMWARE_NAME:Marlin 2.1.2 SOURCE_CODE_URL:example PROTOCOL_VERSION:1.0\nok\n")
            else:
                self.emit("ok\n")
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.is_open = False


@pytest.fixture
def usb(monkeypatch):
    import serial
    transport = ScriptedSerial()
    monkeypatch.setattr(serial, "Serial", lambda **kwargs: transport)
    c = MarlinCommunicator(port="SCRIPTED_USB", mock_mode=False)
    # Production timing stays conservative; tests never sleep for a board boot.
    c.BOOT_DELAY = 0.01
    c.HANDSHAKE_TIMEOUT = 0.12
    c.ACK_TIMEOUT = 0.12
    c.LONG_COMMAND_TIMEOUT = 0.4
    c.TEMP_POLL_INTERVAL = 100
    yield c, transport
    c.disconnect()


def test_connect_requires_firmware_reply_not_just_an_open_port(usb):
    c, wire = usb
    wire.identify = False
    assert c.connect() is False
    assert c.state == PrinterState.ERROR
    assert not wire.is_open
    assert c.last_error
    assert not any("Connected to" in e["message"] for e in c.get_serial_logs()["logs"])


def test_boot_handshake_resets_line_numbers_and_identifies_marlin(usb):
    c, wire = usb
    states = []
    c.on_state_change = states.append
    assert c.connect()
    assert c.firmware_name == "Marlin 2.1.2"
    assert wire.executed[:2] == ["M110 N0", "M115"]
    assert states == [PrinterState.CONNECTING, PrinterState.OPERATIONAL]


def test_handshake_accepts_firmware_name_with_build_timestamp(usb):
    c, wire = usb
    firmware_name = "Marlin 2.1.2.9 (Nov 20 2026 17:12:50)"

    def script(number, command):
        if command == "M115":
            wire.emit(
                f"FIRMWARE_NAME:{firmware_name} "
                "SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin "
                "PROTOCOL_VERSION:1.0 MACHINE_TYPE:Cortexia V1.0 "
                "EXTRUDER_COUNT:1 UUID:cede2a2f-41a2-4748-9b12-c55c62f367ff\r\nok\r\n"
            )
            return True
        return False

    wire.on_command = script
    assert c.connect()
    assert c.state == PrinterState.OPERATIONAL
    assert c.firmware_name == firmware_name
    assert wire.executed == ["M110 N0", "M115"]
    assert c.last_error is None


def test_split_usb_reads_do_not_ack_an_incomplete_line(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("G1 X7")
    assert c.start_print("split.gcode", ["G1 X7"])
    until(lambda: "G1 X7" in wire.executed)
    wire.emit("o")
    time.sleep(0.025)
    assert c.get_serial_stats()["waiting_for_ack"]
    assert c.job_progress["completion"] == 0
    wire.emit("k\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)
    assert c.job_progress["completion"] == 100
    assert "M400" in wire.executed


@pytest.mark.parametrize("command", ["G29", "M420 V"])
def test_real_mesh_report_updates_only_after_its_acknowledgement(usb, command):
    from test_bed_mesh import RECORDED_MESH, RECORDED_REPORT
    c, wire = usb
    assert c.connect()

    def script(number, gcode):
        if gcode == command:
            payload = ("\r\n".join(RECORDED_REPORT) + "\r\n").encode("ascii")
            wire.emit(*(payload[i:i + 7] for i in range(0, len(payload), 7)))
            return True
        return False

    wire.on_command = script
    assert c.send_command(command)
    until(lambda: any(entry["message"].startswith("X:310.00") for entry in c.get_serial_logs()["logs"]))
    assert c.bed_mesh == []
    wire.emit("ok\r\n")
    until(lambda: c.bed_mesh == RECORDED_MESH)
    assert c.state == PrinterState.OPERATIONAL


def test_no_next_command_or_false_completion_after_lost_ack(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("G1 X1")
    assert c.start_print("lost.gcode", ["G1 X1", "G1 X2"])
    until(lambda: c.state == PrinterState.ERROR)
    assert "G1 X2" not in wire.executed
    assert c.job_progress["completion"] == 0
    assert c.get_serial_stats()["timeout_count"] == 1
    assert "ACK" in c.last_error


def test_busy_and_heating_reports_extend_wait_without_advancing(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("M109 S200")
    assert c.start_print("heat.gcode", ["M109 S200", "G1 X5"])
    until(lambda: "M109 S200" in wire.executed)
    for _ in range(15):
        wire.emit("echo:busy: processing\nT:180.0 /200.0 B:40.0 /40.0\n")
        time.sleep(0.035)
    assert c.state == PrinterState.PRINTING
    assert "G1 X5" not in wire.executed
    wire.emit("ok\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)


def test_resend_replays_all_lines_and_does_not_consume_trailing_ok(usb):
    c, wire = usb
    assert c.connect()
    triggered = False
    held_replay = False
    def script(number, command):
        nonlocal triggered, held_replay
        if command == "G1 X3" and not triggered:
            triggered = True
            wire.last_line = number - 3
            wire.emit(f"Error:checksum mismatch\nrs {number - 2}\nok\n")
            return True
        if triggered and command == "G1 X1" and not held_replay:
            held_replay = True
            return True
        return False
    wire.on_command = script
    assert c.start_print("resend.gcode", ["G1 X1", "G1 X2", "G1 X3", "G1 X4"])
    until(lambda: held_replay)
    time.sleep(0.02)
    assert wire.executed.count("G1 X2") == 1
    wire.emit("ok\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)
    assert wire.executed.count("G1 X1") == 2
    assert wire.executed.count("G1 X2") == 2
    assert wire.executed.count("G1 X3") == 2
    assert wire.executed.count("G1 X4") == 1
    assert c.get_serial_stats()["resend_count"] == 1


def test_split_resend_trailer_is_consumed_before_replay(usb):
    c, wire = usb
    assert c.connect()
    requested = False
    def script(number, command):
        nonlocal requested
        if command == "G1 X8" and not requested:
            requested = True
            wire.last_line = number - 1
            wire.emit(f"Resend: {number}\n", "o")
            return True
        return False
    wire.on_command = script
    assert c.start_print("trailer.gcode", ["G1 X8", "G1 X9"])
    until(lambda: requested)
    time.sleep(0.03)
    assert wire.executed.count("G1 X8") == 1
    wire.hold.add("G1 X8")
    wire.emit("k\n")
    until(lambda: wire.executed.count("G1 X8") == 2)
    time.sleep(0.02)
    assert "G1 X9" not in wire.executed
    wire.emit("ok\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)


def test_repeated_resend_is_bounded_instead_of_flooding(usb):
    c, wire = usb
    assert c.connect()
    def script(number, command):
        if command == "G1 X8":
            wire.last_line = number - 1
            wire.emit(f"Resend: {number}\nok\n")
            return True
        return False
    wire.on_command = script
    assert c.start_print("retries.gcode", ["G1 X8", "G1 X9"])
    until(lambda: c.state == PrinterState.ERROR)
    assert wire.executed.count("G1 X8") == c.MAX_RESENDS + 1
    assert "G1 X9" not in wire.executed
    assert "retry limit" in c.last_error


def test_completion_waits_for_motion_planner_ack(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("M400")
    assert c.start_print("planner.gcode", ["G1 X2"])
    until(lambda: "M400" in wire.executed)
    assert c.state == PrinterState.PRINTING
    assert c.job_progress["current_line"] == 1
    assert c.job_progress["completion"] < 100
    wire.emit("ok\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)
    assert c.job_progress["completion"] == 100


@pytest.mark.parametrize("failure", ["fail_write", "short_write", "fail_read"])
def test_usb_failures_close_transport_and_stop_stream(usb, failure):
    c, wire = usb
    assert c.connect()
    setattr(wire, failure, True)
    c.send_command("G1 X99")
    until(lambda: c.state == PrinterState.ERROR)
    assert not wire.is_open
    assert c.last_error
    assert not c._running


def test_windows_clearcommerror_stops_once_without_historical_flood(usb):
    c, wire = usb
    assert c.connect()
    wire.fail_read = True
    until(lambda: c.state == PrinterState.ERROR)
    time.sleep(0.06)
    errors = [entry for entry in c.get_serial_logs()["errors"] if entry["error_code"] == "SERIAL_READ_ERROR"]
    assert len(errors) == 1
    assert "ClearCommError" in c.last_error
    assert not c._comm_thread.is_alive()
    assert not c._temp_poll_thread.is_alive()
    assert not wire.is_open


@pytest.mark.parametrize("message", ["start", "Error:Thermal Runaway", "Resend: 99999"])
def test_reset_fatal_error_or_unavailable_resend_prevents_further_job(usb, message):
    c, wire = usb
    assert c.connect()
    wire.hold.add("G1 X1")
    wire.hold.add("G1 X2")
    assert c.start_print("reset.gcode", ["G1 X1", "G1 X2"])
    until(lambda: "G1 X1" in wire.executed)
    wire.emit(message + "\n")
    until(lambda: c.state == PrinterState.ERROR)
    assert "G1 X2" not in wire.executed
    assert c.job_progress["completion"] < 100


def test_pause_resume_and_cancel_are_host_stream_controls(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("G1 X1")
    assert c.start_print("pause.gcode", ["G1 X1", "G1 X2"])
    until(lambda: "G1 X1" in wire.executed)
    assert c.pause_print()
    wire.emit("ok\n")
    time.sleep(0.025)
    assert "G1 X2" not in wire.executed
    assert not any(cmd in wire.executed for cmd in ["G91", "M25", "M24"])
    assert c.resume_print()
    until(lambda: "G1 X2" in wire.executed)
    # Cancellation remains pending until the heater-off commands are ACKed.
    wire.hold.add("M104 S0")
    assert c.cancel_print()
    wire.emit("ok\n")
    until(lambda: "M104 S0" in wire.executed)
    assert c.state == PrinterState.CANCELLING
    wire.emit("ok\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)
    assert "M140 S0" in wire.executed
    assert "G28 X Y" not in wire.executed


def test_disconnected_rejects_commands_and_empty_or_replacement_jobs(usb):
    c, wire = usb
    assert c.send_command("G28") is False
    assert c.cancel_print() is False
    with pytest.raises(RuntimeError):
        c.set_fan_speed(255)
    assert c.fan_speed == 0
    assert not c.load_filament_macro()
    assert not c.unload_filament_macro()
    assert not c._priority_queue
    assert c.connect()
    assert c.start_print("empty.gcode", ["; comment", " "]) is False
    wire.hold.add("G1 X1")
    assert c.start_print("active.gcode", ["G1 X1"])
    assert c.pause_print()
    assert c.start_print("replacement.gcode", ["G28"]) is False


def test_modal_batch_is_atomic_and_rejects_entire_invalid_batch(usb):
    c, wire = usb
    assert c.connect()
    before = list(c._priority_queue)
    assert not c.send_commands(["G91", "bad\nG28", "G90"])
    assert list(c._priority_queue) == before
    assert c.send_commands(["G91", "G1 X2 F1200", "G90"])
    until(lambda: "G90" in wire.executed)
    idx = wire.executed.index("G91")
    assert wire.executed[idx:idx + 3] == ["G91", "G1 X2 F1200", "G90"]


def test_advanced_stale_ack_does_not_ack_current_command(usb):
    c, wire = usb
    assert c.connect()
    wire.hold.add("G1 X77")
    assert c.start_print("advanced.gcode", ["G1 X77"])
    until(lambda: "G1 X77" in wire.executed)
    number = c._pending_cmd_line_num
    wire.emit(f"ok N{number - 1} P15 B4\n")
    time.sleep(0.02)
    assert c.job_progress["current_line"] == 0
    stale = next(entry for entry in c.get_serial_logs()["logs"] if entry["message"] == f"ok N{number - 1} P15 B4")
    assert stale["acknowledged"] is False
    wire.emit(f"ok N{number} P15 B4\n")
    until(lambda: c.state == PrinterState.OPERATIONAL)
    accepted = next(entry for entry in c.get_serial_logs()["logs"] if entry["message"] == f"ok N{number} P15 B4")
    assert accepted["acknowledged"] is True


def test_late_board_reset_restarts_handshake(usb):
    c, wire = usb
    reset = False
    def script(number, command):
        nonlocal reset
        if command == "M110 N0" and not reset:
            reset = True
            wire.emit("start\nok\n")
            return True
        return False
    wire.on_command = script
    assert c.connect()
    assert wire.executed.count("M110 N0") == 2
    assert c.firmware_name == "Marlin 2.1.2"


def test_firmware_name_without_ack_is_not_a_successful_handshake(usb):
    c, wire = usb
    def script(number, command):
        if command == "M115":
            wire.emit("FIRMWARE_NAME:Marlin 2.1.2 PROTOCOL_VERSION:1.0\n")
            return True
        return False
    wire.on_command = script
    assert not c.connect()
    assert c.state == PrinterState.ERROR
    assert not wire.is_open


def test_reconnect_joins_old_workers_and_preserves_log_cursor(usb, monkeypatch):
    import serial
    c, wire = usb
    assert c.connect()
    old_workers = [c._comm_thread, c._temp_poll_thread]
    before = c.get_serial_logs()["last_seq"]
    wire.fail_read = True
    until(lambda: c.state == PrinterState.ERROR)
    replacement = ScriptedSerial()
    monkeypatch.setattr(serial, "Serial", lambda **kwargs: replacement)
    assert c.connect()
    assert all(not worker.is_alive() for worker in old_workers)
    assert c._comm_thread not in old_workers
    logs = c.get_serial_logs(since_seq=before)["logs"]
    assert logs and all(entry["seq"] > before for entry in logs)
    cursor = c.get_serial_logs()["last_seq"]
    c.clear_serial_logs()
    assert c.get_serial_logs()["last_seq"] == cursor
    assert c.get_serial_logs()["logs"] == []
    assert c.send_command("M114")
    until(lambda: c.get_serial_stats()["rx_count"] > 0)
    assert all(entry["seq"] > cursor for entry in c.get_serial_logs()["logs"])


def test_serial_stats_count_actual_wire_bytes_including_newlines(usb):
    c, wire = usb
    assert c.connect()
    stats = c.get_serial_stats()
    assert stats["bytes_tx"] == sum(len(raw.encode("ascii")) for raw in wire.writes)
    assert stats["bytes_rx"] == wire.bytes_delivered


def test_partial_temperature_reports_preserve_unreported_heaters(usb):
    c, wire = usb
    assert c.connect()
    c.temperatures["bed"] = {"actual": 60.0, "target": 60.0}
    wire.emit("T0:195.0 /200.0\n")
    until(lambda: c.temperatures["tool0"]["actual"] == 195)
    assert c.temperatures["bed"] == {"actual": 60.0, "target": 60.0}
    wire.emit("B:59.5 /60.0\n")
    until(lambda: c.temperatures["bed"]["actual"] == 59.5)
    assert c.temperatures["tool0"]["actual"] == 195


def test_garbage_telemetry_is_ignored_without_killing_connection(usb):
    c, wire = usb
    assert c.connect()
    wire.emit("X:1..2 Y:4 Z:5 E:7\nT:1..2 /200 B:60 /60\necho: M112 is supported\n")
    until(lambda: c.get_serial_stats()["rx_count"] >= 6)
    assert c.state == PrinterState.OPERATIONAL
    assert c.temperatures["tool0"]["actual"] == 0
    assert c.temperatures["bed"]["actual"] == 60


@pytest.mark.parametrize("line, expected", [("ok", True), ("ok N4 P15 B4", True), ("ok T:22 /0", True), ("okay", False), ("echo: ok command", False), ("not ok now", False)])
def test_ack_must_be_a_protocol_token(line, expected):
    assert MarlinProtocol.is_ok(line) is expected


@pytest.mark.parametrize("line", ["Resend: 14", "rs 14", "rs N14", "Resend: N14"])
def test_resend_protocol_variants(line):
    assert MarlinProtocol.parse_resend(line) == 14
