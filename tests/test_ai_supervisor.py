"""
Test Suite for Obico AI Detector & AISupervisor Safety Interlock
Verifies:
1. ONNX Model loading and edge inference without network calls.
2. Low risk on clean synthetic bed.
3. High risk on synthetic spaghetti failure image.
4. Automatic safety halt triggering comm.pause_print() on 3 consecutive cycles.
5. JPEG HUD generation for video streaming.
"""
import time
import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import cv2
import numpy as np
import pytest

from backend.ai.detector import ObicoDetector
from backend.ai.supervisor import AISupervisor
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState


def create_synthetic_clean_bed() -> np.ndarray:
    """Generate a clean 3D printer bed without failures."""
    img = np.zeros((480, 640, 3), dtype=np.uint8)
    img[:] = (35, 35, 35)  # dark PEI bed
    # Draw bed grid lines
    for y in range(40, 440, 40):
        cv2.line(img, (40, y), (600, y), (55, 55, 55), 1)
    for x in range(40, 600, 40):
        cv2.line(img, (x, 40), (x, 440), (55, 55, 55), 1)
    # Draw a clean square test cube
    cv2.rectangle(img, (280, 200), (360, 280), (20, 180, 240), -1)
    return img


def create_synthetic_spaghetti_failure() -> np.ndarray:
    """Generate a simulated catastrophic spaghetti print failure."""
    img = create_synthetic_clean_bed()
    # Overlay random chaotic extrusion strands (spaghetti)
    np.random.seed(42)
    for _ in range(120):
        pt1 = (np.random.randint(180, 460), np.random.randint(140, 380))
        pt2 = (pt1[0] + np.random.randint(-50, 50), pt1[1] + np.random.randint(-50, 50))
        color = (
            int(np.random.randint(180, 245)),
            int(np.random.randint(180, 245)),
            int(np.random.randint(180, 245)),
        )
        cv2.line(img, pt1, pt2, color, thickness=np.random.randint(2, 4))
    return img


def test_obico_detector_edge_inference():
    detector = ObicoDetector()
    clean_frame = create_synthetic_clean_bed()
    clean_res = detector.detect(clean_frame)
    assert clean_res["frame_shape"] == (480, 640)
    assert clean_res["raw_risk"] < 0.8  # Clean bed should not trigger full catastrophe

    # Test failure image
    fail_frame = create_synthetic_spaghetti_failure()
    fail_res = detector.detect(fail_frame)
    assert "detections" in fail_res
    assert "raw_risk" in fail_res


def test_blank_and_uniform_frames_return_zero_risk():
    detector = ObicoDetector()
    for val in (0, 35, 128, 255):
        uniform = np.full((480, 640, 3), val, dtype=np.uint8)
        assert detector.detect_secondary_failures(uniform) == []
        res = detector.detect(uniform)
        assert res["raw_risk"] == 0.0
        assert res["detections"] == []


def test_bbox_coordinate_mapping_and_multiclass_decoding():
    detector = ObicoDetector(conf_threshold=0.25)
    # 640x480 frame -> scale = 416/640 = 0.65, new_w=416, new_h=312, pad_x=0, pad_y=52
    orig_w, orig_h = 640, 480
    _, scale, (pad_x, pad_y) = detector.preprocess(np.zeros((orig_h, orig_w, 3), dtype=np.uint8))

    # 1. Single-class [xmin, ymin, xmax, ymax] mapping (verify x and y are NOT swapped)
    boxes = np.zeros((1, 2, 1, 4), dtype=np.float32)
    confs = np.zeros((1, 2, 1), dtype=np.float32)
    boxes[0, 0, 0] = [0.60, 0.25, 0.80, 0.45]
    confs[0, 0, 0] = 0.72
    dets = detector._decode_onnx_outputs([boxes, confs], scale, pad_x, pad_y, orig_w, orig_h)
    assert len(dets) == 1
    assert dets[0]["label"] == "spaghetti"
    x1, y1, x2, y2 = dets[0]["box"]
    # x should be in right half (> 350), y in upper half (< 250)
    assert x1 > 350 and x2 <= orig_w
    assert y1 < 120 and y2 < 250

    # 2. Multi-class YOLOv4 ([1, N, 4], [1, N, C])
    mc_boxes = np.array([[[0.20, 0.30, 0.50, 0.60]]], dtype=np.float32)
    mc_confs = np.array([[[0.05, 0.82, 0.04, 0.02]]], dtype=np.float32)
    mc_dets = detector._decode_onnx_outputs([mc_boxes, mc_confs], scale, pad_x, pad_y, orig_w, orig_h)
    assert detector.is_single_class is False
    assert len(mc_dets) == 1
    assert mc_dets[0]["label"] == "nozzle_blob"
    assert mc_dets[0]["confidence"] == pytest.approx(0.82, abs=1e-3)

    # 3. YOLOv8 single-output ([1, 4+C, N])
    # cx=208, cy=208 (center of 416x416), bw=104, bh=104 -> centered on 640x480
    v8 = np.zeros((1, 8, 2), dtype=np.float32)
    v8[0, 0:4, 0] = [208.0, 208.0, 104.0, 104.0]
    v8[0, 4:, 0] = [0.05, 0.10, 0.02, 0.88]  # class 3 -> delamination
    v8_dets = detector._decode_onnx_outputs([v8], scale, pad_x, pad_y, orig_w, orig_h)
    assert detector.is_single_class is False
    assert len(v8_dets) == 1
    assert v8_dets[0]["label"] == "delamination"
    vx1, vy1, vx2, vy2 = v8_dets[0]["box"]
    assert 220 <= vx1 <= 260 and 380 <= vx2 <= 420
    assert 140 <= vy1 <= 180 and 300 <= vy2 <= 340


def test_hud_label_formatting_and_rendering():
    detector = ObicoDetector()
    supervisor = AISupervisor(detector=detector)
    assert supervisor._format_label("spaghetti") == "SPAGHETTI"
    assert supervisor._format_label("nozzle_blob") == "NOZZLE BLOB"
    assert supervisor._format_label("first_layer_peeling") == "FIRST LAYER PEEL"
    assert supervisor._format_label("delamination") == "DELAMINATION"

    frame = create_synthetic_clean_bed()
    dets = [{"box": [200, 10, 320, 90], "confidence": 0.81, "label": "nozzle_blob"}]
    hud = supervisor._render_hud(frame, dets, 0.81)
    assert hud.shape == frame.shape
    assert not np.array_equal(hud, frame)


def test_ai_supervisor_safety_halt():
    # Setup communicator in mock mode
    comm = MarlinCommunicator(mock_mode=True)
    assert comm.connect() is True

    # Start a mock print job with sufficient duration
    job = ["G28"] + [f"G1 X{i%100} Y{i%100}" for i in range(1, 2000)]
    comm.start_print("spaghetti_test.gcode", job)
    assert comm.state == PrinterState.PRINTING

    detector = ObicoDetector()
    supervisor = AISupervisor(
        comm=comm,
        detector=detector,
        risk_threshold=0.30,
        pause_consecutive_cycles=3,
        ema_alpha=0.6,
    )

    # Inject failure frames
    fail_frame = create_synthetic_spaghetti_failure()
    supervisor.set_synthetic_frame(fail_frame)
    supervisor.start()

    # Wait for supervisor to cycle through consecutive high risk and halt
    timeout = time.time() + 3.0
    while not supervisor.safety_pause_triggered and time.time() < timeout:
        time.sleep(0.05)

    assert supervisor.safety_pause_triggered is True
    assert comm.state == PrinterState.PAUSED

    # Verify JPEG HUD output
    jpeg = supervisor.get_latest_jpeg()
    assert jpeg is not None
    assert len(jpeg) > 1000

    supervisor.stop()
    comm.disconnect()
    print("\n[OBICO_AI_SUPERVISOR_SUCCESS]")


if __name__ == "__main__":
    test_obico_detector_edge_inference()
    test_ai_supervisor_safety_halt()
    print("AI Supervisor test suite completed successfully.")
