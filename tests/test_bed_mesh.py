"""Real Marlin report regression cases. No physical printer is accessed."""
import pytest

from backend.comm.marlin_comm import MarlinCommunicator


RECORDED_REPORT = [
    "Bilinear Leveling Grid:",
    "       0      1      2      3",
    " 0 -0.694 -0.114 +0.354 +0.721",
    " 1 -0.754 -0.247 +0.191 +0.518",
    " 2 -0.609 -0.309 -0.014 +0.201",
    " 3 -0.394 -0.254 -0.129 -0.097",
    "X:310.00 Y:295.50 Z:11.70 E:0.00 Count X:24800 Y:23640 Z:4680",
]
RECORDED_MESH = [
    [-0.694, -0.114, 0.354, 0.721],
    [-0.754, -0.247, 0.191, 0.518],
    [-0.609, -0.309, -0.014, 0.201],
    [-0.394, -0.254, -0.129, -0.097],
]


def report(comm, lines=RECORDED_REPORT, ack=True):
    comm._waiting_for_ack = True
    comm._pending_cmd_gcode = "G29"
    comm._pending_cmd_line_num = 1
    for line in lines:
        comm._handle_response_line(line)
    if ack:
        comm._handle_response_line("ok")


def test_recorded_bilinear_report_publishes_numeric_heights_after_ack():
    comm = MarlinCommunicator(mock_mode=False)
    report(comm, ack=False)
    assert comm.bed_mesh == []
    comm._handle_response_line("ok")
    assert comm.bed_mesh == RECORDED_MESH


def test_mesh_report_ignores_interleaved_temperature_and_busy_lines():
    comm = MarlinCommunicator(mock_mode=False)
    lines = RECORDED_REPORT[:4] + ["T:210.0 /210.0 B:60.0 /60.0", "echo:busy: processing"] + RECORDED_REPORT[4:]
    report(comm, lines)
    assert comm.bed_mesh == RECORDED_MESH


@pytest.mark.parametrize("bad_row", [
    " 2 -0.609 bad -0.014 +0.201",
    " 2 -0.609 -0.309 -0.014",
    " 2 -0.609 NaN -0.014 +0.201",
    " 2 -0.609 inf -0.014 +0.201",
    " 3 -0.609 -0.309 -0.014 +0.201",
])
def test_malformed_mesh_does_not_replace_previous_values(bad_row):
    comm = MarlinCommunicator(mock_mode=False)
    comm.bed_mesh = [[0.1, 0.2], [0.3, 0.4]]
    lines = list(RECORDED_REPORT)
    lines[4] = bad_row
    report(comm, lines)
    assert comm.bed_mesh == [[0.1, 0.2], [0.3, 0.4]]


def test_rectangular_zero_mesh_and_next_report_replace_previous_values():
    comm = MarlinCommunicator(mock_mode=False)
    report(comm)
    report(comm, ["Bilinear Leveling Grid:", "0 1 2", "0 0.000 0.000 0.000", "1 0.000 0.000 0.000"])
    assert comm.bed_mesh == [[0, 0, 0], [0, 0, 0]]


def test_stale_ack_does_not_publish_mesh_and_disconnect_discards_partial_report():
    comm = MarlinCommunicator(mock_mode=False)
    report(comm, ack=False)
    comm._handle_response_line("ok N0 P15 B4")
    assert comm.bed_mesh == []
    comm.disconnect()
    comm._waiting_for_ack = True
    comm._handle_response_line("ok")
    assert comm.bed_mesh == []
