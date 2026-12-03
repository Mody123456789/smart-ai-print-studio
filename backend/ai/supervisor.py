"""
AI Camera Supervisor & Automatic Safety Interlock
Coordinates real-time video capture, Obico ONNX failure detection,
EMA risk smoothing, HUD rendering, and emergency printer pausing.
"""
import time
import threading
import logging
from typing import Optional, Callable, Dict, List, Tuple
import cv2
import numpy as np

from backend.ai.detector import ObicoDetector
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState

logger = logging.getLogger("ai_supervisor")


class AISupervisor:
    """Supervises printer camera feed and halts printer on extrusion failure."""

    def __init__(
        self,
        comm: Optional[MarlinCommunicator] = None,
        detector: Optional[ObicoDetector] = None,
        camera_source: int = 0,
        risk_threshold: float = 0.55,
        pause_consecutive_cycles: int = 3,
        ema_alpha: float = 0.35,
    ):
        self.comm = comm
        self.detector = detector if detector else ObicoDetector()
        self.camera_source = camera_source
        self.risk_threshold = risk_threshold
        self.pause_consecutive_cycles = pause_consecutive_cycles
        self.ema_alpha = ema_alpha

        # State
        self.running = False
        self.enabled = True
        self.raw_risk = 0.0
        self.smoothed_risk = 0.0
        self.consecutive_high_risk = 0
        self.safety_pause_triggered = False
        self.current_detections: List[Dict] = []
        self._latest_jpeg: Optional[bytes] = None
        self.stream_clients_count: int = 0
        self._lock = threading.Lock()
        self._frame_cond = threading.Condition(self._lock)
        self._frame_seq: int = 0

        # Threading
        self._worker_thread: Optional[threading.Thread] = None
        self._inference_thread: Optional[threading.Thread] = None
        self._inference_cond = threading.Condition()
        self._pending_inference_frame: Optional[np.ndarray] = None
        self._inference_busy: bool = False
        self._last_inference_dispatch: float = 0.0
        self._inference_interval: float = 0.5
        self._cap_lock = threading.Lock()
        self._cap: Optional[cv2.VideoCapture] = None
        self._last_capture_attempt: float = 0.0
        self._synthetic_frame: Optional[np.ndarray] = None

        # Callbacks
        self.on_safety_pause: Optional[Callable[[float], None]] = None
        self.on_risk_update: Optional[Callable[[Dict], None]] = None

    def set_synthetic_frame(self, frame: Optional[np.ndarray]):
        """Inject a synthetic test image (for headless testing/CI)."""
        with self._lock:
            self._synthetic_frame = frame

    def switch_camera(self, new_source: int) -> bool:
        """Switch active camera device index in real time."""
        with self._lock:
            logger.info(f"Switching camera from {self.camera_source} to {new_source}")
            self.camera_source = new_source
            self._synthetic_frame = None
            self.raw_risk = 0.0
            self.smoothed_risk = 0.0
            self.consecutive_high_risk = 0
            self.current_detections = []
        with self._cap_lock:
            if self._cap:
                try:
                    self._cap.release()
                except Exception:
                    pass
                self._cap = None
            self._last_capture_attempt = 0.0
        return True

    @staticmethod
    def get_available_cameras() -> List[Dict]:
        """Discover connected USB webcams."""
        cams = []
        for idx in range(3):
            cap = cv2.VideoCapture(idx, cv2.CAP_DSHOW)
            if cap.isOpened():
                ret, _ = cap.read()
                if ret:
                    cams.append({"id": idx, "name": f"Camera {idx} (Live USB)", "available": True})
                cap.release()
        return cams

    def start(self):
        """Start background camera analysis and AI inference threads."""
        if self.running:
            return
        self.running = True
        self._inference_thread = threading.Thread(target=self._inference_loop, daemon=True)
        self._inference_thread.start()
        self._worker_thread = threading.Thread(target=self._analysis_loop, daemon=True)
        self._worker_thread.start()
        logger.info("AI Supervisor camera loop started.")

    def stop(self):
        """Stop background workers."""
        self.running = False
        with self._inference_cond:
            self._pending_inference_frame = None
            self._inference_cond.notify_all()
        with self._frame_cond:
            self._frame_cond.notify_all()
        if self._worker_thread:
            self._worker_thread.join(timeout=1.0)
            self._worker_thread = None
        if self._inference_thread:
            self._inference_thread.join(timeout=1.0)
            self._inference_thread = None
        with self._cap_lock:
            if self._cap:
                self._cap.release()
                self._cap = None
        logger.info("AI Supervisor stopped.")

    def get_latest_jpeg(self) -> Optional[bytes]:
        """Return the most recent processed frame with HUD overlay for MJPEG stream."""
        with self._lock:
            return self._latest_jpeg

    def wait_for_new_frame(self, last_seq: int, timeout: float = 0.5) -> Tuple[int, Optional[bytes]]:
        """Wait until a frame newer than last_seq is available or timeout expires."""
        with self._frame_cond:
            self._frame_cond.wait_for(
                lambda: (self._frame_seq > last_seq and self._latest_jpeg is not None) or not self.running,
                timeout=timeout,
            )
            return self._frame_seq, self._latest_jpeg

    def _open_capture(self) -> None:
        """Open OpenCV VideoCapture configured for low-latency 30 FPS capture."""
        self._last_capture_attempt = time.monotonic()
        try:
            cap = cv2.VideoCapture(self.camera_source, cv2.CAP_DSHOW)
            if cap.isOpened():
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                cap.set(cv2.CAP_PROP_FPS, 30)
                self._cap = cap
            else:
                cap.release()
                self._cap = None
        except Exception as e:
            logger.warning(f"Could not open physical webcam: {e}")
            self._cap = None

    def _process_detection_result(self, result: Dict) -> None:
        """Update EMA smoothed risk, safety interlock state, and emit risk callback."""
        raw_risk = result["raw_risk"]
        detections = result["detections"]

        with self._lock:
            self.raw_risk = raw_risk
            self.smoothed_risk = (self.ema_alpha * raw_risk) + ((1.0 - self.ema_alpha) * self.smoothed_risk)
            self.current_detections = detections
            smoothed = self.smoothed_risk

            if smoothed >= self.risk_threshold:
                self.consecutive_high_risk += 1
                should_log_warn = True
                cycles = self.consecutive_high_risk
            else:
                self.consecutive_high_risk = max(0, self.consecutive_high_risk - 1)
                should_log_warn = False
                cycles = self.consecutive_high_risk

            should_halt = cycles >= self.pause_consecutive_cycles and not self.safety_pause_triggered

        if should_log_warn:
            logger.warning(
                f"AI high risk cycle {cycles}/{self.pause_consecutive_cycles} "
                f"(smoothed={smoothed:.2f})"
            )

        if should_halt:
            self._trigger_safety_halt()

        if self.on_risk_update:
            with self._lock:
                payload = {
                    "raw_risk": round(self.raw_risk, 3),
                    "smoothed_risk": round(self.smoothed_risk, 3),
                    "consecutive_cycles": self.consecutive_high_risk,
                    "detections_count": len(self.current_detections),
                    "safety_halted": self.safety_pause_triggered,
                }
            self.on_risk_update(payload)

    def _inference_loop(self) -> None:
        """Dedicated background worker for throttled ONNX detection (~2 Hz)."""
        while self.running:
            with self._inference_cond:
                self._inference_cond.wait_for(
                    lambda: not self.running or self._pending_inference_frame is not None
                )
                if not self.running:
                    break
                frame_to_infer = self._pending_inference_frame
                self._pending_inference_frame = None
                self._inference_busy = True

            try:
                if frame_to_infer is not None:
                    result = self.detector.detect(frame_to_infer)
                    self._process_detection_result(result)
            except Exception as e:
                logger.error(f"Background AI inference error: {e}")
            finally:
                with self._inference_cond:
                    self._inference_busy = False

    def _analysis_loop(self):
        """Main ~30 FPS camera acquisition, HUD rendering, and JPEG encoding loop."""
        with self._lock:
            is_synthetic_init = self._synthetic_frame is not None
        if not is_synthetic_init:
            with self._cap_lock:
                self._open_capture()

        while self.running:
            with self._lock:
                is_synthetic = self._synthetic_frame is not None
            is_printing = bool(self.comm and self.comm.state == PrinterState.PRINTING)
            has_clients = getattr(self, "stream_clients_count", 0) > 0

            # Idle sleep when not printing, no stream viewers, and not in synthetic CI mode
            if not is_synthetic and not is_printing and not has_clients:
                time.sleep(0.5)
                continue

            loop_start = time.monotonic()
            frame = self._acquire_frame()

            if frame is None:
                # No camera signal: do not run inference and do not report risk
                with self._lock:
                    self.raw_risk = 0.0
                    self.smoothed_risk = 0.0
                    self.consecutive_high_risk = 0
                    self.current_detections = []
                annotated_frame = self._render_no_signal_frame()
            elif is_synthetic:
                if self.enabled:
                    result = self.detector.detect(frame)
                    self._process_detection_result(result)
                    with self._lock:
                        detections = list(self.current_detections)
                        smoothed = self.smoothed_risk
                    annotated_frame = self._render_hud(frame, detections, smoothed)
                else:
                    annotated_frame = frame
            elif self.enabled and (is_printing or has_clients):
                now = time.monotonic()
                if (now - self._last_inference_dispatch) >= self._inference_interval:
                    with self._inference_cond:
                        if not self._inference_busy and self._pending_inference_frame is None:
                            self._pending_inference_frame = frame.copy()
                            self._last_inference_dispatch = now
                            self._inference_cond.notify()

                with self._lock:
                    detections = list(self.current_detections)
                    smoothed = self.smoothed_risk
                annotated_frame = self._render_hud(frame, detections, smoothed)
            else:
                annotated_frame = frame

            # Encode frame for MJPEG stream and wake stream waiters immediately
            success, buffer = cv2.imencode(".jpg", annotated_frame, [cv2.IMWRITE_JPEG_QUALITY, 75])
            if success:
                jpeg_bytes = buffer.tobytes()
                with self._frame_cond:
                    self._latest_jpeg = jpeg_bytes
                    self._frame_seq += 1
                    self._frame_cond.notify_all()

            if frame is None:
                time.sleep(0.2)
            elif is_synthetic:
                time.sleep(0.033)
            else:
                elapsed = time.monotonic() - loop_start
                sleep_time = 0.033 - elapsed
                if sleep_time > 0.0:
                    time.sleep(sleep_time)

    def _render_no_signal_frame(self) -> np.ndarray:
        """Render a plain dark status frame when no physical camera signal is available."""
        canvas = np.zeros((480, 640, 3), dtype=np.uint8)
        canvas[:] = (22, 22, 22)
        text = f"NO CAMERA SIGNAL - camera #{self.camera_source}"
        font = cv2.FONT_HERSHEY_SIMPLEX
        scale = 0.65
        thickness = 2
        (tw, th), _ = cv2.getTextSize(text, font, scale, thickness)
        x = max(12, (640 - tw) // 2)
        y = (480 + th) // 2
        cv2.putText(canvas, text, (x, y), font, scale, (180, 180, 180), thickness, cv2.LINE_AA)
        return canvas

    def _acquire_frame(self) -> Optional[np.ndarray]:
        """Fetch frame from synthetic buffer or OpenCV capture device; returns None if unavailable."""
        with self._lock:
            if self._synthetic_frame is not None:
                return self._synthetic_frame.copy()

        with self._cap_lock:
            if (self._cap is None or not self._cap.isOpened()) and (
                time.monotonic() - self._last_capture_attempt >= 2.0
            ):
                self._open_capture()

            if self._cap and self._cap.isOpened():
                ret, frame = self._cap.read()
                if ret and frame is not None:
                    return frame

        return None

    def _trigger_safety_halt(self):
        """Execute safety pause across printer hardware."""
        self.safety_pause_triggered = True
        logger.critical(
            f"SAFETY INTERLOCK BREACHED! Smoothed risk reached {self.smoothed_risk:.2f}. Halting printer!"
        )
        if self.comm:
            self.comm.pause_print()

        if self.on_safety_pause:
            try:
                self.on_safety_pause(self.smoothed_risk)
            except Exception as e:
                logger.error(f"Error in on_safety_pause callback: {e}")

    def reset_safety_halt(self):
        """Clear safety halt flag after user inspects failure."""
        with self._lock:
            self.safety_pause_triggered = False
            self.consecutive_high_risk = 0
            self.smoothed_risk = 0.0

    LABEL_DISPLAY_MAP = {
        "spaghetti": "SPAGHETTI",
        "nozzle_blob": "NOZZLE BLOB",
        "first_layer_peeling": "FIRST LAYER PEEL",
        "delamination": "DELAMINATION",
    }

    @classmethod
    def _format_label(cls, raw_label: str) -> str:
        if raw_label in cls.LABEL_DISPLAY_MAP:
            return cls.LABEL_DISPLAY_MAP[raw_label]
        return str(raw_label).upper().replace("_", " ")

    def _render_hud(self, frame: np.ndarray, detections: List[Dict], risk: float) -> np.ndarray:
        """Draw bounding boxes and telemetry HUD on video frame."""
        vis = frame.copy()
        h, w = vis.shape[:2]
        banner_h = 36

        # Draw failure bounding boxes and filled label pills cleanly inside frame bounds
        # Draw lowest-confidence boxes first so the primary (highest-confidence) pill stays on top
        for det in sorted(detections, key=lambda d: float(d.get("confidence", 0.0))):
            bx1, by1, bx2, by2 = det["box"]
            x1 = max(0, min(w - 1, int(bx1)))
            y1 = max(0, min(h - 1, int(by1)))
            x2 = max(x1 + 1, min(w - 1, int(bx2)))
            y2 = max(y1 + 1, min(h - 1, int(by2)))
            conf = float(det.get("confidence", 0.0))
            display_label = self._format_label(det.get("label", "failure"))

            box_color = (0, 0, 255)
            cv2.rectangle(vis, (x1, y1), (x2, y2), box_color, 2)

            pill_text = f"{display_label} {int(conf * 100)}%"
            (tw, th), baseline = cv2.getTextSize(pill_text, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
            pill_w = min(w, tw + 10)
            pill_h = th + baseline + 8

            if y1 - pill_h >= banner_h + 2:
                pill_y1 = y1 - pill_h
                pill_y2 = y1
            else:
                pill_y1 = max(banner_h + 2, min(h - pill_h, y1))
                pill_y2 = min(h, pill_y1 + pill_h)

            pill_x1 = max(0, min(w - pill_w, x1))
            pill_x2 = min(w, pill_x1 + pill_w)

            cv2.rectangle(vis, (pill_x1, pill_y1), (pill_x2, pill_y2), box_color, -1)
            text_y = min(pill_y2 - baseline - 2, pill_y1 + th + 4)
            cv2.putText(
                vis,
                pill_text,
                (pill_x1 + 5, text_y),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.5,
                (255, 255, 255),
                1,
                cv2.LINE_AA,
            )

        # Draw Top HUD Banner
        cv2.rectangle(vis, (0, 0), (w, banner_h), (20, 20, 20), -1)
        risk_pct = int(risk * 100)
        status_color = (0, 255, 0) if risk < 0.4 else ((0, 165, 255) if risk < 0.65 else (0, 0, 255))
        status_text = f"OBICO AI RADAR | RISK: {risk_pct}%"

        if detections:
            primary = max(detections, key=lambda d: float(d.get("confidence", 0.0)))
            primary_label = self._format_label(primary.get("label", "failure"))
            status_text += f" [{primary_label}]"

        if self.safety_pause_triggered:
            status_text += " [SAFETY PAUSE HALTED]"
            status_color = (0, 0, 255)

        font_scale = 0.6
        thickness = 2
        (stw, _), _ = cv2.getTextSize(status_text, cv2.FONT_HERSHEY_SIMPLEX, font_scale, thickness)
        if stw > w - 24:
            font_scale = max(0.38, font_scale * (w - 24) / float(stw))
            thickness = 1 if font_scale < 0.5 else 2

        cv2.putText(vis, status_text, (12, 24), cv2.FONT_HERSHEY_SIMPLEX, font_scale, status_color, thickness, cv2.LINE_AA)
        return vis
