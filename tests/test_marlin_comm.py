"""
Unit and Integration Tests for Marlin Serial Protocol & Comm Core
Verifies checksum calculation, line numbering, temperature parsing,
emergency pause/resume, and automatic resend recovery.
"""
import time
import pytest
from backend.comm.protocol import MarlinProtocol
from backend.comm.mock_printer import MockMarlinPrinter
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState


def test_checksum_and_formatting():
    # Test standard RepRap checksum
    cmd = "G28"
    cs = MarlinProtocol.compute_checksum(f"N1 {cmd}")
    formatted = MarlinProtocol.format_command(1, cmd)
    assert formatted == f"N1 G28*{cs}\n"
    assert MarlinProtocol.compute_checksum(f"N1 G28") == cs


def test_temperature_parsing():
    sample = "ok T:205.4 /210.0 B:60.0 /60.0 @:127 B@:127"
    data = MarlinProtocol.parse_temperature(sample)
    assert data is not None
    assert data["tool0_actual"] == 205.4
    assert data["tool0_target"] == 210.0
    assert data["bed_actual"] == 60.0
    assert data["bed_target"] == 60.0


def test_position_parsing():
    sample = "X:105.20 Y:50.00 Z:12.40 E:15.20 Count X:8000 Y:4000 Z:4960"
    pos = MarlinProtocol.parse_position(sample)
    assert pos is not None
    assert pos["x"] == 105.20
    assert pos["y"] == 50.00
    assert pos["z"] == 12.40
    assert pos["e"] == 15.20


def test_mock_printer_execution():
    mock = MockMarlinPrinter()
    # Test temperature query
    resp = mock.process_raw_line("M105")
    assert any("T:" in r for r in resp)
    assert any("ok" in r for r in resp)

    # Test move
    mock.process_raw_line("G1 X50 Y30 Z5")
    assert mock.x == 50.0
    assert mock.y == 30.0
    assert mock.z == 5.0

    # Test pause
    mock.process_raw_line("M25")
    assert mock.paused is True
    assert mock.z == 5.0  # M25 is SD pause, not an implicit nozzle park.


def test_marlin_communicator_lifecycle():
    comm = MarlinCommunicator(mock_mode=True)
    assert comm.connect() is True
    assert comm.state == PrinterState.OPERATIONAL

    # Send a jog command
    comm.send_command("G1 X10 Y20 Z5")
    time.sleep(0.1)

    # Start a mini print job
    job = ["G28"] + [f"G1 X{i} Y{i} E{i*0.1}" for i in range(1, 100)]
    started = comm.start_print("test_box.gcode", job)
    assert started is True
    assert comm.state == PrinterState.PRINTING

    # Test Safety Pause
    comm.pause_print()
    assert comm.state == PrinterState.PAUSED

    # Test Resume
    comm.resume_print()
    assert comm.state == PrinterState.PRINTING

    # Wait for completion
    timeout = time.time() + 3.0
    while comm.state == PrinterState.PRINTING and time.time() < timeout:
        time.sleep(0.02)

    assert comm.state == PrinterState.OPERATIONAL
    assert comm.job_progress["completion"] == 100.0
    comm.disconnect()
    assert comm.state == PrinterState.CLOSED


def test_resend_recovery():
    """Verify communicator automatically recovers when Marlin asks for resend."""
    mock = MockMarlinPrinter(simulate_deliberate_resend=True)
    comm = MarlinCommunicator(mock_mode=True, mock_printer=mock)
    comm.connect()

    job = ["G28", "G1 X10", "G1 X20", "G1 X30"]
    comm.start_print("resend_test.gcode", job)

    timeout = time.time() + 2.0
    while comm.state == PrinterState.PRINTING and time.time() < timeout:
        time.sleep(0.02)

    assert mock.resend_triggered is True
    assert comm.job_progress["completion"] == 100.0
    comm.disconnect()
    print("\n[MARLIN_COMM_VERIFIED_SUCCESS]")


if __name__ == "__main__":
    test_checksum_and_formatting()
    test_temperature_parsing()
    test_position_parsing()
    test_mock_printer_execution()
    test_marlin_communicator_lifecycle()
    test_resend_recovery()
    print("\nAll Marlin Comm tests passed successfully!")
