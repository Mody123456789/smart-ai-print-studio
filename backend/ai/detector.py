"""
Obico AI Failure Detector (In-Memory ONNX Inference)
Performs pure edge inference for 3D printer spaghetti and detachment failure detection.
Zero cloud dependencies, zero subscription requirements.
"""
import os
import sys
import cv2
import numpy as np
import onnxruntime as ort
from typing import List, Dict, Tuple, Optional


class ObicoDetector:
    """YOLO-based Obico Failure Detector executing on ONNX Runtime."""

    DEFAULT_CLASS_LABELS = [
        "spaghetti",
        "nozzle_blob",
        "first_layer_peeling",
        "delamination",
    ]

    def __init__(
        self,
        model_path: Optional[str] = None,
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        class_labels: Optional[List[str]] = None,
    ):
        if model_path is None:
            if getattr(sys, "frozen", False):
                root_dir = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
            else:
                root_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            model_path = os.path.join(root_dir, "assets", "models", "obico", "model-weights.onnx")

        if not os.path.exists(model_path):
            raise FileNotFoundError(f"Obico ONNX model not found at: {model_path}")

        self.model_path = model_path
        self.conf_threshold = conf_threshold
        self.iou_threshold = iou_threshold
        self.class_labels = list(class_labels) if class_labels else list(self.DEFAULT_CLASS_LABELS)
        self.input_size = (416, 416)

        # Configure ONNX session with optimized threadpool
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.session = ort.InferenceSession(self.model_path, sess_options=opts, providers=["CPUExecutionProvider"])
        model_input = self.session.get_inputs()[0]
        self.input_name = model_input.name
        if len(model_input.shape) == 4:
            in_h, in_w = model_input.shape[2], model_input.shape[3]
            if isinstance(in_h, int) and isinstance(in_w, int) and in_h > 0 and in_w > 0:
                self.input_size = (in_w, in_h)

        outputs = self.session.get_outputs()
        self.output_names = [o.name for o in outputs]
        self.is_single_class = True
        if len(outputs) == 2 and len(outputs[1].shape) >= 2:
            last_dim = outputs[1].shape[-1]
            if isinstance(last_dim, int) and last_dim > 1:
                self.is_single_class = False
        elif len(outputs) == 1 and len(outputs[0].shape) == 3:
            c_dim = outputs[0].shape[1]
            if isinstance(c_dim, int) and c_dim > 5:
                self.is_single_class = False

    def preprocess(self, frame: np.ndarray) -> Tuple[np.ndarray, float, Tuple[int, int]]:
        """
        Resize frame to 416x416 with letterboxing (preserving aspect ratio).
        Returns preprocessed tensor (1, 3, 416, 416), scale factor, and padding (pad_w, pad_h).
        """
        orig_h, orig_w = frame.shape[:2]
        target_w, target_h = self.input_size

        # Compute letterbox scaling
        scale = min(target_w / orig_w, target_h / orig_h)
        new_w, new_h = int(orig_w * scale), int(orig_h * scale)
        resized = cv2.resize(frame, (new_w, new_h), interpolation=cv2.INTER_LINEAR)

        # Create padded canvas
        canvas = np.full((target_h, target_w, 3), 114, dtype=np.uint8)
        pad_x = (target_w - new_w) // 2
        pad_y = (target_h - new_h) // 2
        canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized

        # BGR to RGB, normalize [0, 1], transpose to CHW
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        chw = np.transpose(rgb, (2, 0, 1))
        tensor = np.expand_dims(chw, axis=0)

        return tensor, scale, (pad_x, pad_y)

    def _clamp_box(self, bx1: float, by1: float, bx2: float, by2: float, orig_w: int, orig_h: int) -> List[int]:
        x1 = max(0, min(orig_w, int(round(bx1))))
        y1 = max(0, min(orig_h, int(round(by1))))
        x2 = max(0, min(orig_w, int(round(bx2))))
        y2 = max(0, min(orig_h, int(round(by2))))
        if x2 <= x1:
            x2 = min(orig_w, x1 + 1)
        if y2 <= y1:
            y2 = min(orig_h, y1 + 1)
        return [x1, y1, x2, y2]

    def _label_for_class(self, cls_idx: int) -> str:
        if 0 <= cls_idx < len(self.class_labels):
            return self.class_labels[cls_idx]
        return f"class_{cls_idx}"

    def _apply_nms(self, candidates: List[Dict]) -> List[Dict]:
        """Run per-class cv2.dnn.NMSBoxes over candidate detections."""
        if not candidates:
            return []

        by_label: Dict[str, List[Dict]] = {}
        for det in candidates:
            by_label.setdefault(det["label"], []).append(det)

        kept: List[Dict] = []
        for label, group in by_label.items():
            cv_boxes = []
            confidences = []
            for det in group:
                x1, y1, x2, y2 = det["box"]
                cv_boxes.append([x1, y1, max(1, x2 - x1), max(1, y2 - y1)])
                confidences.append(float(det["confidence"]))

            indices = cv2.dnn.NMSBoxes(cv_boxes, confidences, self.conf_threshold, self.iou_threshold)
            if len(indices) > 0:
                for idx in np.asarray(indices).flatten():
                    bx, by, bw, bh = cv_boxes[int(idx)]
                    score = confidences[int(idx)]
                    kept.append({
                        "box": [bx, by, bx + bw, by + bh],
                        "confidence": round(float(score), 3),
                        "label": label,
                    })

        kept.sort(key=lambda d: d["confidence"], reverse=True)
        return kept

    def _decode_onnx_outputs(
        self,
        raw_outputs: List[np.ndarray],
        scale: float,
        pad_x: int,
        pad_y: int,
        orig_w: int,
        orig_h: int,
    ) -> List[Dict]:
        """Decode single-class Obico, multi-class YOLOv4, or YOLOv8 ONNX outputs."""
        candidates: List[Dict] = []

        if len(raw_outputs) == 2:
            boxes_arr = np.asarray(raw_outputs[0])
            confs_arr = np.asarray(raw_outputs[1])

            # Normalize shapes: boxes -> [N, 4], confs -> [N, C]
            if boxes_arr.ndim == 4:
                boxes_raw = boxes_arr[0, :, 0, :]
            elif boxes_arr.ndim == 3:
                boxes_raw = boxes_arr[0]
            else:
                boxes_raw = boxes_arr.reshape(-1, 4)

            if confs_arr.ndim == 3:
                confs_raw = confs_arr[0]
            elif confs_arr.ndim == 2:
                confs_raw = confs_arr.reshape(-1, 1) if confs_arr.shape[0] == 1 else confs_arr
            else:
                confs_raw = confs_arr.reshape(-1, 1)

            num_classes = confs_raw.shape[1]
            self.is_single_class = num_classes <= 1

            for i in range(len(confs_raw)):
                if self.is_single_class:
                    conf = float(confs_raw[i, 0])
                    label = self._label_for_class(0)
                else:
                    cls_idx = int(np.argmax(confs_raw[i]))
                    conf = float(confs_raw[i, cls_idx])
                    label = self._label_for_class(cls_idx)

                if conf < self.conf_threshold:
                    continue

                b = boxes_raw[i]
                # [xmin, ymin, xmax, ymax] normalized to [0, 1] in letterboxed input_size space
                bx1 = (float(b[0]) * self.input_size[0] - pad_x) / scale
                by1 = (float(b[1]) * self.input_size[1] - pad_y) / scale
                bx2 = (float(b[2]) * self.input_size[0] - pad_x) / scale
                by2 = (float(b[3]) * self.input_size[1] - pad_y) / scale
                candidates.append({
                    "box": self._clamp_box(bx1, by1, bx2, by2, orig_w, orig_h),
                    "confidence": conf,
                    "label": label,
                })

        elif len(raw_outputs) == 1:
            preds = np.asarray(raw_outputs[0])
            if preds.ndim == 3:
                preds = preds[0]
            # YOLOv8 exports [1, 4+C, N]; transpose to [N, 4+C]
            expected_cols = 4 + len(self.class_labels)
            if (
                preds.shape[1] <= 4
                or (preds.shape[0] == expected_cols and preds.shape[1] != expected_cols)
                or (preds.shape[0] < preds.shape[1] and preds.shape[1] != expected_cols)
            ):
                preds = preds.T

            if preds.shape[1] <= 4:
                return candidates

            num_classes = preds.shape[1] - 4
            self.is_single_class = num_classes <= 1

            for row in preds:
                scores = row[4:]
                if scores.size == 0:
                    continue
                cls_idx = int(np.argmax(scores))
                conf = float(scores[cls_idx])
                if conf < self.conf_threshold:
                    continue

                cx, cy, bw, bh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                bx1 = ((cx - bw / 2.0) - pad_x) / scale
                by1 = ((cy - bh / 2.0) - pad_y) / scale
                bx2 = ((cx + bw / 2.0) - pad_x) / scale
                by2 = ((cy + bh / 2.0) - pad_y) / scale
                candidates.append({
                    "box": self._clamp_box(bx1, by1, bx2, by2, orig_w, orig_h),
                    "confidence": conf,
                    "label": self._label_for_class(cls_idx),
                })

        return candidates

    @staticmethod
    def _to_canonical_gray(frame: np.ndarray, target_size: Tuple[int, int] = (640, 480)) -> Tuple[np.ndarray, float, float]:
        """Convert frame to canonical 640x480 grayscale and return (gray, scale_x, scale_y) to map boxes back."""
        orig_h, orig_w = frame.shape[:2]
        if frame.ndim == 3:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        else:
            gray = frame
        if (orig_w, orig_h) != target_size:
            gray = cv2.resize(gray, target_size, interpolation=cv2.INTER_AREA)
        return gray, orig_w / float(target_size[0]), orig_h / float(target_size[1])

    def _detect_nozzle_blob(self, frame: np.ndarray) -> Optional[Dict]:
        """Detect bulbous melted plastic accumulation in the central nozzle extrusion zone."""
        orig_h, orig_w = frame.shape[:2]
        gray, sx, sy = self._to_canonical_gray(frame)
        h, w = gray.shape

        y0, y1 = int(h * 0.16), int(h * 0.62)
        x0, x1 = int(w * 0.20), int(w * 0.80)
        roi = gray[y0:y1, x0:x1]
        blur = cv2.GaussianBlur(roi, (5, 5), 0)

        # Top-hat + Black-hat captures alternating glossy highlights and dark creases of melted blobs
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25))
        tophat = cv2.morphologyEx(blur, cv2.MORPH_TOPHAT, kernel).astype(np.float32)
        blackhat = cv2.morphologyEx(blur, cv2.MORPH_BLACKHAT, kernel).astype(np.float32)

        # Open with 7x7 to suppress thin spaghetti threads, grille slats, and crisp edges
        open_kernel = np.ones((7, 7), np.uint8)
        th_thick = cv2.morphologyEx(tophat, cv2.MORPH_OPEN, open_kernel)
        bh_thick = cv2.morphologyEx(blackhat, cv2.MORPH_OPEN, open_kernel)
        both = np.minimum(cv2.blur(th_thick, (31, 31)), cv2.blur(bh_thick, (31, 31)))

        mask = (both > 10.5).astype(np.uint8) * 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((21, 21), np.uint8))
        cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        best_det: Optional[Dict] = None
        for c in cnts:
            area = cv2.contourArea(c)
            if area < 3000:
                continue
            bx, by, bw, bh_ = cv2.boundingRect(c)
            cx = x0 + bx + bw / 2.0
            cy = y0 + by + bh_ / 2.0
            aspect = bw / max(bh_, 1.0)
            # Restrict to central nozzle extrusion zone below the top fan-shroud edge
            if not (0.35 * w <= cx <= 0.68 * w and 0.30 * h <= cy <= 0.52 * h):
                continue
            if bh_ < 75 or bw < 75 or not (0.5 <= aspect <= 2.3):
                continue

            hull_area = max(cv2.contourArea(cv2.convexHull(c)), 1.0)
            solidity = area / hull_area
            fill_ratio = area / max(bw * bh_, 1.0)
            if solidity < 0.45 or fill_ratio < 0.35:
                continue

            peak = float(both[by : by + bh_, bx : bx + bw].max())
            if peak < 30.5:
                continue

            # Reject dark fan-shroud housings and bimodal black-shroud/bright-wall step edges
            cmask = np.zeros(roi.shape, dtype=np.uint8)
            cv2.drawContours(cmask, [c], -1, 255, -1)
            inside = roi[cmask > 0]
            if inside.size == 0:
                continue
            mean_luma = float(inside.mean())
            std_luma = float(inside.std())
            frac_dark = float((inside < 45).mean())
            frac_mid = float(((inside >= 45) & (inside <= 195)).mean())
            if mean_luma < 90.0 or std_luma < 45.0 or frac_dark > 0.18 or frac_mid < 0.55:
                continue

            conf = min(0.92, max(0.45, 0.48 + (peak - 30.0) * 0.03 + min(area / 20000.0, 0.20)))
            box = self._clamp_box(
                (x0 + bx) * sx,
                (y0 + by) * sy,
                (x0 + bx + bw) * sx,
                (y0 + by + bh_) * sy,
                orig_w,
                orig_h,
            )
            if best_det is None or conf > best_det["confidence"]:
                best_det = {
                    "box": box,
                    "confidence": round(float(conf), 3),
                    "label": "nozzle_blob",
                }
        return best_det

    def _detect_first_layer_peeling(self, frame: np.ndarray) -> Optional[Dict]:
        """Detect lifted/warped/bunched first-layer filament strands on the build plate."""
        orig_h, orig_w = frame.shape[:2]
        gray, sx, sy = self._to_canonical_gray(frame)
        h, w = gray.shape

        y0, y1 = int(h * 0.35), int(h * 0.88)
        x0, x1 = int(w * 0.10), int(w * 0.90)
        roi = gray[y0:y1, x0:x1]
        blur = cv2.GaussianBlur(roi, (3, 3), 0)
        edges = cv2.Canny(blur, 50, 150)

        lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=35, minLineLength=45, maxLineGap=10)
        if lines is None:
            return None

        diag = []
        for line in lines.reshape(-1, 4):
            dx, dy = float(line[2] - line[0]), float(line[3] - line[1])
            ang = float(np.degrees(np.arctan2(dy, dx)) % 180.0)
            if 12.0 <= ang <= 78.0 or 102.0 <= ang <= 168.0:
                diag.append((line[0] + x0, line[1] + y0, line[2] + x0, line[3] + y0, ang))

        if len(diag) < 8:
            return None

        angs = np.array([d[4] for d in diag])
        best_cluster = []
        for a0 in angs:
            diff = np.minimum(np.abs(angs - a0), 180.0 - np.abs(angs - a0))
            cluster = [diag[i] for i in range(len(diag)) if diff[i] <= 10.0]
            if len(cluster) > len(best_cluster):
                best_cluster = cluster

        # Require a dominant unidirectional parallel strand bundle (rejects chaotic spaghetti)
        if len(best_cluster) < 8 or (len(best_cluster) / float(len(diag))) < 0.45:
            return None

        xs = [d[0] for d in best_cluster] + [d[2] for d in best_cluster]
        ys = [d[1] for d in best_cluster] + [d[3] for d in best_cluster]
        bx1 = float(np.percentile(xs, 5))
        by1 = float(np.percentile(ys, 5))
        bx2 = float(np.percentile(xs, 95))
        by2 = float(np.percentile(ys, 95))
        if (bx2 - bx1) < 40 or (by2 - by1) < 30:
            return None

        conf = min(0.92, max(0.45, 0.45 + (len(best_cluster) - 7) * 0.03))
        return {
            "box": self._clamp_box(bx1 * sx, by1 * sy, bx2 * sx, by2 * sy, orig_w, orig_h),
            "confidence": round(float(conf), 3),
            "label": "first_layer_peeling",
        }

    def _detect_delamination(self, frame: np.ndarray) -> Optional[Dict]:
        """Detect horizontal layer-separation cracks spanning between vertical part walls."""
        orig_h, orig_w = frame.shape[:2]
        gray, sx_scale, sy_scale = self._to_canonical_gray(frame)
        h, w = gray.shape

        y0, y1 = int(h * 0.25), int(h * 0.85)
        x0, x1 = int(w * 0.15), int(w * 0.85)
        roi = gray[y0:y1, x0:x1]

        sx = np.abs(cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3))
        sy = np.abs(cv2.Sobel(roi, cv2.CV_32F, 0, 1, ksize=3))
        col_sx = sx.mean(axis=0)
        mid = roi.shape[1] // 2
        lx = int(np.argmax(col_sx[:mid]))
        rx = int(np.argmax(col_sx[mid:])) + mid

        if col_sx[lx] < 65.0 or col_sx[rx] < 65.0 or (rx - lx) < int(0.25 * w):
            return None

        # Ensure vertical walls span at least 45% of the inspection height (excludes small shroud corners)
        l_span = float((sx[:, max(0, lx - 3) : lx + 4].max(axis=1) > 40).mean())
        r_span = float((sx[:, max(0, rx - 3) : rx + 4].max(axis=1) > 40).mean())
        if l_span < 0.45 or r_span < 0.45:
            return None

        inner = roi[:, lx + 12 : rx - 12]
        inner_sy = sy[:, lx + 12 : rx - 12]
        inner_sx = sx[:, lx + 12 : rx - 12]
        if inner.shape[1] < 40:
            return None

        m_top = int(inner.shape[0] * 0.12)
        m_bot = int(inner.shape[0] * 0.88)
        row_sy_med = np.median(inner_sy[m_top:m_bot], axis=1)
        row_sx_med = np.median(inner_sx[m_top:m_bot], axis=1)
        base_sy = float(np.median(row_sy_med))
        if base_sy > 12.0:
            return None

        row_mean = inner[m_top:m_bot].mean(axis=1)
        best_score = 0.0
        best_r = -1
        for r in range(10, len(row_mean) - 10):
            above = float(row_mean[r - 10 : r - 3].mean())
            below = float(row_mean[r + 4 : r + 11].mean())
            dark_dip = min(above, below) - float(row_mean[r])
            if dark_dip > 5.0 and row_sy_med[r] > max(3.5 * max(base_sy, 2.0), 2.0 * float(row_sx_med[r])):
                score = dark_dip * (float(row_sy_med[r]) / (float(row_sx_med[r]) + 2.0))
                if score > best_score:
                    best_score = score
                    best_r = r

        if best_score < 20.0 or best_r < 0:
            return None

        cy = y0 + m_top + best_r
        pad_y = max(14, int(0.05 * h))
        conf = min(0.92, max(0.45, 0.50 + min((best_score - 20.0) / 100.0, 0.35)))
        return {
            "box": self._clamp_box(
                (x0 + lx) * sx_scale,
                max(0, cy - pad_y) * sy_scale,
                (x0 + rx) * sx_scale,
                min(h, cy + pad_y) * sy_scale,
                orig_w,
                orig_h,
            ),
            "confidence": round(float(conf), 3),
            "label": "delamination",
        }

    def detect_secondary_failures(self, frame: np.ndarray) -> List[Dict]:
        """Run calibrated OpenCV analyzers for nozzle blob, first-layer peeling, and delamination."""
        if frame is None or frame.size == 0 or float(np.std(frame)) < 5.0:
            return []

        secondary: List[Dict] = []
        for fn in (self._detect_nozzle_blob, self._detect_first_layer_peeling, self._detect_delamination):
            det = fn(frame)
            if det is not None and det["confidence"] >= self.conf_threshold:
                secondary.append(det)
        return secondary

    def detect(self, frame: np.ndarray) -> Dict:
        """
        Run inference on frame.
        Returns:
            {
                "detections": [{"box": [x1, y1, x2, y2], "confidence": float, "label": str}],
                "raw_risk": float,
                "count": int,
                "frame_shape": (h, w)
            }
        """
        orig_h, orig_w = frame.shape[:2]
        tensor, scale, (pad_x, pad_y) = self.preprocess(frame)

        # Run ONNX session
        raw_outputs = self.session.run(self.output_names, {self.input_name: tensor})
        candidates = self._decode_onnx_outputs(raw_outputs, scale, pad_x, pad_y, orig_w, orig_h)

        # When ONNX already produces spaghetti detections above conf_threshold,
        # prioritize them and skip OpenCV secondary heuristics on that frame.
        has_onnx_spaghetti = any(
            d["label"] == "spaghetti" and d["confidence"] >= self.conf_threshold
            for d in candidates
        )
        if self.is_single_class and not has_onnx_spaghetti:
            candidates.extend(self.detect_secondary_failures(frame))

        detections = self._apply_nms(candidates)

        # Calibrate Obico ONNX raw spaghetti scores (>= conf_threshold) onto the
        # same risk scale as the other failure classes without lowering the gate.
        spaghetti_count = 0
        for det in detections:
            if det["label"] == "spaghetti":
                raw_c = float(det["confidence"])
                cal_c = min(0.95, 0.58 + max(0.0, raw_c - self.conf_threshold) * 0.85)
                det["confidence"] = round(cal_c, 3)
                spaghetti_count += 1

        raw_risk = max([d["confidence"] for d in detections], default=0.0)
        if spaghetti_count >= 2:
            raw_risk = min(0.96, round(raw_risk + min(0.08, 0.04 * (spaghetti_count - 1)), 3))
        return {
            "detections": detections,
            "raw_risk": raw_risk,
            "count": len(detections),
            "frame_shape": (orig_h, orig_w),
        }
