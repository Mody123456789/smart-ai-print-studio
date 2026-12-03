"""
Real OrcaSlicer CLI integration.

This module replaces the hand-written "fake" G-code generator with the actual
bundled OrcaSlicer binary (orca_runtime/orca-slicer.exe).  It builds a small
set of user profiles on top of Orca's own Generic Marlin printer profile,
runs the real slicer, and returns the real G-code it produced.

The generated G-code is therefore genuine OrcaSlicer output (real walls,
real infill, real supports, real start/end G-code, real time/filament stats).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from typing import Any, Dict, Iterable, List, Optional
from functools import lru_cache

CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def _repo_root() -> str:
    if getattr(sys, "frozen", False):
        return getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _candidate_runtimes() -> List[str]:
    root = _repo_root()
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.dirname(os.path.abspath(os.environ["SMARTPRINT_ORCA_EXE"])) if os.environ.get("SMARTPRINT_ORCA_EXE") else "",
        os.path.join(root, "orca_runtime_v2.5.2"),
        os.path.join(root, "orca_runtime"),
        os.path.join(os.getcwd(), "orca_runtime"),
        os.path.join(os.path.dirname(os.path.abspath(sys.executable)), "orca_runtime") if getattr(sys, "frozen", False) else "",
        os.path.join(root, ".vendor", "OrcaSlicer", "build", "bin"),
        r"C:\Program Files\OrcaSlicer",
        os.path.expanduser(r"~\AppData\Local\Programs\OrcaSlicer"),
    ]
    # development fallback: walk up from backend/slicer
    for _ in range(4):
        candidates.append(os.path.join(here, "orca_runtime"))
        here = os.path.dirname(here)
    seen = set()
    result = []
    for c in candidates:
        if not c:
            continue
        c = os.path.abspath(c)
        if c in seen:
            continue
        seen.add(c)
        result.append(c)
    return result


def locate_orca() -> Optional[str]:
    override = os.environ.get("SMARTPRINT_ORCA_EXE")
    if override:
        return os.path.abspath(override) if os.path.isfile(override) else None
    for runtime in _candidate_runtimes():
        for name in ("orca-slicer.exe", "OrcaSlicer.exe", "orca-slicer", "OrcaSlicer"):
            exe = os.path.join(runtime, name)
            if os.path.isfile(exe):
                return exe
    which = shutil.which("orca-slicer") or shutil.which("OrcaSlicer")
    return which


def locate_profiles_dir() -> Optional[str]:
    for runtime in _candidate_runtimes():
        for directory in ("profile_templates", "profiles"):
            profiles = os.path.join(runtime, "resources", directory)
            if os.path.isfile(os.path.join(profiles, "Custom", "machine", "MyMarlin 0.4 nozzle.json")):
                return profiles
    # New portable Orca releases store presets in native .opc caches. The CLI
    # still loads overrides from JSON; use upstream source templates to create
    # those overrides while Orca resolves inheritance through its own caches.
    source = os.path.join(_repo_root(), ".vendor", "OrcaSlicer", "resources", "profiles")
    if os.path.isdir(source):
        return source
    return None


# ---------------------------------------------------------------------------
# Profile catalogue
# ---------------------------------------------------------------------------
BASE_MACHINE_REL = ("Custom", "machine", "MyMarlin 0.4 nozzle.json")
BASE_PROCESS_REL = ("Custom", "process", "0.20mm Standard @MyMarlin.json")
BASE_FILAMENT_DIR = ("OrcaFilamentLibrary", "filament")

FILAMENT_BASE_BY_TYPE = {
    "PLA": "Generic PLA @System.json",
    "PLA-CF": "Generic PLA-CF @System.json",
    "PETG": "Generic PETG @System.json",
    "ABS": "Generic ABS @System.json",
    "ASA": "Generic ASA @System.json",
    "TPU": "Generic TPU @System.json",
    "PA": "Generic PA @System.json",
    "PA-CF": "Generic PA-CF @System.json",
    "PC": "Generic PC @System.json",
    "PVA": "Generic PVA @System.json",
    "HIPS": "Generic HIPS @System.json",
}


def _load_json(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


@lru_cache(maxsize=4)
def _profile_index(root: str) -> Dict[str, str]:
    return {os.path.splitext(name)[0]: os.path.join(directory, name)
            for directory, _, names in os.walk(root) for name in names
            if name.endswith(".json")}


def _resolved_profile(path: str, profiles_root: str, chain: tuple = ()) -> Dict[str, Any]:
    """Read upstream JSON inheritance into a self-contained CLI override.

    New Orca builds store system presets in binary caches. Supplying the complete
    source profile avoids depending on a user's installed preset selection.
    """
    data = _load_json(path)
    parent_name = data.get("inherits")
    if parent_name:
        if parent_name in chain:
            raise ValueError(f"Circular Orca profile inheritance: {parent_name}")
        # Abstract names (fdm_machine_common, fdm_process_common) repeat across
        # vendors, so resolve within the current vendor before the shared library.
        parent = os.path.join(os.path.dirname(path), f"{parent_name}.json")
        if not os.path.isfile(parent):
            vendor = os.path.relpath(path, profiles_root).split(os.sep)[0]
            parent = _profile_index(os.path.join(profiles_root, vendor)).get(parent_name)
        if not parent:
            parent = _profile_index(os.path.join(profiles_root, "OrcaFilamentLibrary")).get(parent_name)
        if parent is None:
            raise FileNotFoundError(f"Upstream Orca profile not found: {parent_name}")
        data = {**_resolved_profile(parent, profiles_root, (*chain, parent_name)), **data}
    data["inherits"] = ""
    return data


def _s(value: Any) -> str:
    if isinstance(value, bool):
        return "1" if value else "0"
    return str(value)


def _num(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _pair(value: Any, default: float) -> List[str]:
    v = _num(value, default)
    return [_s(v), _s(v)]


def _fan_pct(value: Any, default: float) -> int:
    """Orca fan speeds are 0-100%; the UI stores 0-255 PWM values."""
    v = _num(value, default)
    if v > 100.0:
        v = v * 100.0 / 255.0
    return int(round(max(0.0, min(100.0, v))))


class OrcaCliSlicer:
    """Runs the bundled OrcaSlicer CLI with generated user profiles."""

    def __init__(self, exe: Optional[str] = None, profiles_dir: Optional[str] = None):
        self.exe = exe or locate_orca()
        self.profiles_dir = profiles_dir or locate_profiles_dir()

    # -- public -----------------------------------------------------------
    @property
    def available(self) -> bool:
        return bool(self.exe and self.profiles_dir and os.path.isfile(self.exe))

    @staticmethod
    def _input_paths(input_paths: Iterable[str]) -> List[str]:
        paths = list(input_paths)
        if not paths:
            raise FileNotFoundError("No input model files were provided to OrcaSlicer.")
        for path in paths:
            if not path or not os.path.isfile(path):
                raise FileNotFoundError(f"Input model not found: {path}")
        return paths

    def slice_to_file(
        self, input_paths: Iterable[str], output_path: str,
        config: Optional[Dict[str, Any]] = None, plate: int = 0,
    ) -> Dict[str, Any]:
        """Copy genuine Orca output verbatim, then derive preview from that file."""
        from backend.slicer.gcode_parser import parse_gcode

        cfg = dict(config or {})
        paths = self._input_paths(input_paths)
        result = self.slice(paths, os.path.dirname(os.path.abspath(output_path)), cfg, plate)
        try:
            shutil.copyfile(result["gcode_path"], output_path)
        finally:
            shutil.rmtree(result["work_dir"], ignore_errors=True)
        parsed = parse_gcode(output_path, cfg)
        return {
            "success": True, "engine": result["engine"],
            "filename": os.path.basename(output_path), "output_path": output_path,
            "input_files": [os.path.basename(p) for p in paths],
            "slice_time_sec": result["elapsed_sec"], "config_applied": cfg,
            **parsed, "layers": parsed["total_layers"],
            "estimated_time_sec": parsed["estimated_time_seconds"],
        }

    def slice(
        self,
        input_paths: Iterable[str],
        output_dir: str,
        config: Optional[Dict[str, Any]] = None,
        plate: int = 0,
        timeout: int = 900,
    ) -> Dict[str, Any]:
        """Slice input model(s) with the real Orca CLI and return the G-code path."""
        if not self.available:
            raise RuntimeError(
                "OrcaSlicer CLI not found. Expected orca_runtime/orca-slicer.exe "
                "and orca_runtime/resources/profiles."
            )
        cfg = dict(config or {})
        paths = self._input_paths(input_paths)

        os.makedirs(output_dir, exist_ok=True)
        work = tempfile.mkdtemp(prefix="smartprint_orca_")
        try:
            machine_path, machine_name = self._write_machine(work, cfg)
            process_path = self._write_process(work, cfg, machine_name)
            filament_path = self._write_filament(work, cfg)

            cmd = [
                self.exe,
                "--load-settings", f"{machine_path};{process_path}",
                "--load-filaments", filament_path,
                "--slice", str(int(plate or 0)),
                "--outputdir", work,
                "--no-check",
                *(["--arrange", "0"] if cfg.get("preserve_placement") else []),
                *paths,
            ]
            started = time_time()
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                errors="replace",
                timeout=timeout,
                creationflags=CREATE_NO_WINDOW,
            )
            elapsed = time_time() - started

            gcodes = sorted(
                (
                    os.path.join(work, f)
                    for f in os.listdir(work)
                    if f.lower().endswith(".gcode")
                ),
                key=lambda p: os.path.getmtime(p),
                reverse=True,
            )
            if proc.returncode != 0 or not gcodes:
                stderr = (proc.stderr or "").strip()
                stdout = (proc.stdout or "").strip()
                raise RuntimeError(
                    f"OrcaSlicer CLI failed (exit {proc.returncode}). "
                    f"{stderr or stdout or 'No output produced.'}"
                )

            gcode_src = gcodes[0]
            return {
                "gcode_path": gcode_src,
                "work_dir": work,
                "machine_name": machine_name,
                "proc": proc,
                "elapsed_sec": round(elapsed, 2),
                "engine": self._engine_version(proc.stdout or ""),
            }
        except Exception:
            shutil.rmtree(work, ignore_errors=True)
            raise

    def export_3mf(
        self,
        input_paths: Iterable[str],
        output_dir: str,
        config: Optional[Dict[str, Any]] = None,
        timeout: int = 900,
        sliced: bool = False,
    ) -> str:
        """Export a real Orca .3mf project for the given models."""
        if not self.available:
            raise RuntimeError("OrcaSlicer CLI not found.")
        cfg = dict(config or {})
        paths = self._input_paths(input_paths)
        os.makedirs(output_dir, exist_ok=True)
        work = tempfile.mkdtemp(prefix="smartprint_orca3mf_")
        try:
            machine_path, machine_name = self._write_machine(work, cfg)
            process_path = self._write_process(work, cfg, machine_name)
            filament_path = self._write_filament(work, cfg)
            out_3mf = os.path.join(output_dir, f"smartprint_project_{uuid.uuid4().hex[:12]}.3mf")
            work_3mf = os.path.join(work, os.path.basename(out_3mf))
            cmd = [
                self.exe,
                "--load-settings", f"{machine_path};{process_path}",
                "--load-filaments", filament_path,
                # Orca prepends outputdir even to an absolute export filename.
                "--export-3mf", os.path.basename(out_3mf),
                *(["--slice", "0"] if sliced else []),
                "--outputdir", work,
                "--no-check",
                *(["--arrange", "0"] if cfg.get("preserve_placement") else []),
                *paths,
            ]
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                errors="replace",
                timeout=timeout,
                creationflags=CREATE_NO_WINDOW,
            )
            if proc.returncode != 0 or not os.path.isfile(work_3mf):
                raise RuntimeError(
                    f"OrcaSlicer 3MF export failed (exit {proc.returncode}). "
                    f"{(proc.stderr or proc.stdout or '').strip()}"
                )
            shutil.copyfile(work_3mf, out_3mf)
            return out_3mf
        finally:
            shutil.rmtree(work, ignore_errors=True)

    # -- profile generation ----------------------------------------------
    def _base_path(self, *parts: str) -> str:
        assert self.profiles_dir
        return os.path.join(self.profiles_dir, *parts)

    def _write_machine(self, work: str, cfg: Dict[str, Any]) -> tuple[str, str]:
        base = _resolved_profile(self._base_path(*BASE_MACHINE_REL), self.profiles_dir)
        machine_name = "SmartPrint Marlin"
        base.update(name=machine_name)
        base["from"] = "user"
        base.pop("setting_id", None)

        bed_x = max(40.0, _num(cfg.get("bed_x"), 220.0))
        bed_y = max(40.0, _num(cfg.get("bed_y"), 220.0))
        bed_z = max(40.0, _num(cfg.get("bed_z"), 250.0))
        nozzle = max(0.1, _num(cfg.get("nozzle_diameter"), 0.4))

        base["printable_area"] = [f"0x0", f"{bed_x:g}x0", f"{bed_x:g}x{bed_y:g}", f"0x{bed_y:g}"]
        base["printable_height"] = f"{bed_z:g}"
        base["nozzle_diameter"] = [f"{nozzle:g}"]
        base["gcode_flavor"] = "marlin2" if str(cfg.get("gcode_flavor", "")).lower() in ("marlin2", "marlin 2") else "marlin"
        # The stock Marlin startup declares M83. Keep the generated extrusion
        # mode consistent with that startup, as upstream's profile expects.
        base["use_relative_e_distances"] = "1"
        base["layer_change_gcode"] = "G92 E0"
        base["retraction_length"] = [_s(_num(cfg.get("retraction_distance"), 0.8))]
        base["retraction_speed"] = [_s(_num(cfg.get("retraction_speed"), 45.0))]
        base["deretraction_speed"] = [_s(_num(cfg.get("deretraction_speed"), 35.0))]
        base["z_hop"] = [_s(_num(cfg.get("z_hop"), 0.4))]
        base["use_firmware_retraction"] = _s(bool(cfg.get("firmware_retraction", False)))
        hop_type = str(cfg.get("z_hop_type") or "normal")
        hop_types = {"normal": "Normal Lift", "spiral": "Spiral Lift",
                     "slope": "Slope Lift", "auto": "Auto Lift"}
        base["z_hop_types"] = [hop_types.get(hop_type, hop_type)]
        base["retract_restart_extra"] = [_s(_num(cfg.get("retract_restart_extra"), 0.0))]
        base["machine_max_acceleration_x"] = _pair(cfg.get("max_acceleration_x"), 3000)
        base["machine_max_acceleration_y"] = _pair(cfg.get("max_acceleration_y"), 3000)
        base["machine_max_acceleration_z"] = _pair(cfg.get("max_acceleration_z"), 500)
        base["machine_max_acceleration_e"] = _pair(cfg.get("max_acceleration_e"), 5000)
        base["machine_max_jerk_x"] = _pair(cfg.get("max_jerk_x"), 10)
        base["machine_max_jerk_y"] = _pair(cfg.get("max_jerk_y"), 10)
        base["machine_max_jerk_z"] = _pair(cfg.get("max_jerk_z"), 0.4)
        base["machine_max_jerk_e"] = _pair(cfg.get("max_jerk_e"), 5.0)

        start = (cfg.get("start_gcode") or "").strip()
        end = (cfg.get("end_gcode") or "").strip()
        # Only replace the stock (safe, heating-aware) start G-code when the
        # caller supplied a custom one that actually sets temperatures.  The
        # app's default template is just "G28 / G92", which would otherwise
        # print cold and crash into the bed.
        if start and ("M104" in start or "M109" in start or "M140" in start or "M190" in start):
            base["machine_start_gcode"] = start
            modes = re.findall(r"(?im)^\s*M8([23])\b", start)
            if modes:
                relative = modes[-1] == "3"
                base["use_relative_e_distances"] = "1" if relative else "0"
                base["layer_change_gcode"] = "G92 E0" if relative else ""
        if end and ("M104" in end or "M140" in end or "M84" in end):
            base["machine_end_gcode"] = end

        path = os.path.join(work, "smartprint_machine.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(base, f, indent=2)
        return path, machine_name

    def _write_process(self, work: str, cfg: Dict[str, Any], machine_name: str) -> str:
        proc = _resolved_profile(self._base_path(*BASE_PROCESS_REL), self.profiles_dir)
        proc["name"] = "SmartPrint Process"
        proc.pop("setting_id", None)
        proc["from"] = "user"
        proc["compatible_printers"] = [machine_name]
        proc["compatible_printers_condition"] = ""
        proc.update(self._process_overrides(cfg))
        path = os.path.join(work, "smartprint_process.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(proc, f, indent=2)
        return path

    def _process_overrides(self, cfg: Dict[str, Any]) -> Dict[str, Any]:
        out: Dict[str, Any] = {}

        def put(key: str, value: Any) -> None:
            if value is None or value == "":
                return
            out[key] = _s(value)

        def pct(key: str, value: Any) -> None:
            if value is None:
                return
            try:
                out[key] = f"{float(value):g}%"
            except (TypeError, ValueError):
                out[key] = _s(value)

        # Quality / layers
        put("layer_height", cfg.get("layer_height"))
        put("initial_layer_print_height", cfg.get("initial_layer_height"))
        put("line_width", cfg.get("line_width"))
        put("outer_wall_line_width", cfg.get("outer_wall_line_width"))
        put("inner_wall_line_width", cfg.get("inner_wall_line_width"))
        put("top_surface_line_width", cfg.get("top_surface_line_width"))
        put("initial_layer_line_width", cfg.get("initial_layer_line_width"))
        put("sparse_infill_line_width", cfg.get("infill_line_width"))
        put("internal_solid_infill_line_width", cfg.get("internal_solid_infill_line_width"))
        put("support_line_width", cfg.get("support_line_width"))
        if cfg.get("bridge_line_width") is not None:
            # Orca rejects bridge widths above the installed nozzle diameter.
            put("bridge_line_width", min(_num(cfg["bridge_line_width"], 0.4), _num(cfg.get("nozzle_diameter"), 0.4)))

        # Walls / surfaces
        put("wall_loops", cfg.get("wall_loops"))
        put("top_shell_layers", cfg.get("top_shell_layers"))
        put("bottom_shell_layers", cfg.get("bottom_shell_layers"))
        put("top_shell_thickness", cfg.get("top_shell_thickness"))
        put("bottom_shell_thickness", cfg.get("bottom_shell_thickness"))
        put("top_surface_pattern", cfg.get("top_surface_pattern"))
        put("bottom_surface_pattern", cfg.get("bottom_surface_pattern"))
        put("internal_solid_infill_pattern", cfg.get("internal_solid_infill_pattern"))
        put("wall_generator", str(cfg["wall_generator"]).lower() if cfg.get("wall_generator") else None)
        put("detect_overhang_wall", cfg.get("detect_overhang_walls"))
        put("detect_thin_wall", cfg.get("detect_thin_walls"))
        wall_order = cfg.get("wall_infill_order")
        wall_orders = {"inner_outer": "inner wall/outer wall", "outer_inner": "outer wall/inner wall",
                       "inner_outer_inner": "inner-outer-inner wall"}
        put("wall_sequence", wall_orders.get(wall_order, wall_order))
        put("only_one_wall_top", cfg.get("only_one_wall_top"))
        put("only_one_wall_first_layer", cfg.get("only_one_wall_first_layer"))
        put("ensure_vertical_shell_thickness", cfg.get("ensure_vertical_shell_thickness"))
        put("bridge_flow", cfg.get("bridge_flow"))
        put("bridge_angle", cfg.get("bridge_angle"))
        put("seam_position", cfg.get("seam_position"))

        # Infill
        pct("sparse_infill_density", cfg.get("infill_density"))
        put("sparse_infill_pattern", cfg.get("infill_pattern"))
        put("infill_direction", cfg.get("infill_direction"))
        pct("infill_wall_overlap", cfg.get("infill_wall_overlap"))
        pct("top_bottom_infill_wall_overlap", cfg.get("top_bottom_infill_wall_overlap"))
        put("infill_combination", cfg.get("infill_combination"))

        # Speeds
        put("initial_layer_speed", cfg.get("speed_first_layer"))
        put("initial_layer_infill_speed", cfg.get("speed_first_layer_infill"))
        put("initial_layer_travel_speed", cfg.get("speed_first_layer_travel"))
        put("outer_wall_speed", cfg.get("speed_outer_wall"))
        put("inner_wall_speed", cfg.get("speed_inner_wall"))
        put("small_perimeter_speed", cfg.get("speed_small_perimeter"))
        put("sparse_infill_speed", cfg.get("speed_infill"))
        put("internal_solid_infill_speed", cfg.get("speed_internal_solid_infill"))
        put("top_surface_speed", cfg.get("speed_top_surface"))
        put("gap_infill_speed", cfg.get("speed_gap_infill"))
        put("support_speed", cfg.get("speed_support"))
        put("support_interface_speed", cfg.get("speed_support_interface"))
        put("travel_speed", cfg.get("speed_travel"))
        put("bridge_speed", cfg.get("speed_bridge"))
        put("internal_bridge_speed", cfg.get("speed_internal_bridge"))
        put("overhang_1_4_speed", cfg.get("speed_overhang_10_25"))
        put("overhang_2_4_speed", cfg.get("speed_overhang_25_50"))
        put("overhang_3_4_speed", cfg.get("speed_overhang_50_75"))
        put("overhang_4_4_speed", cfg.get("speed_overhang_75_100"))

        # Acceleration / jerk
        put("default_acceleration", cfg.get("acceleration"))
        put("outer_wall_acceleration", cfg.get("acceleration_outer_wall"))
        put("inner_wall_acceleration", cfg.get("acceleration_inner_wall"))
        put("sparse_infill_acceleration", cfg.get("acceleration_infill"))
        put("internal_solid_infill_acceleration", cfg.get("acceleration_infill"))
        put("initial_layer_acceleration", cfg.get("acceleration_first_layer"))
        put("top_surface_acceleration", cfg.get("acceleration_top_surface"))
        put("bridge_acceleration", cfg.get("acceleration_bridge"))
        put("travel_acceleration", cfg.get("acceleration_travel"))
        put("default_jerk", cfg.get("jerk_default"))
        put("outer_wall_jerk", cfg.get("jerk_outer_wall"))
        put("inner_wall_jerk", cfg.get("jerk_inner_wall"))
        put("infill_jerk", cfg.get("jerk_infill"))
        put("top_surface_jerk", cfg.get("jerk_top_surface"))
        put("initial_layer_jerk", cfg.get("jerk_first_layer"))
        put("travel_jerk", cfg.get("jerk_travel"))

        # Supports
        put("enable_support", cfg.get("support_enabled"))
        support_type = str(cfg.get("support_type") or "tree")
        support_map = {
            "tree": "tree(auto)",
            "tree(auto)": "tree(auto)",
            "tree(manual)": "tree(manual)",
            "normal": "normal(auto)",
            "normal_auto": "normal(auto)",
            "tree_auto": "tree(auto)",
            "normal(auto)": "normal(auto)",
            "normal(manual)": "normal(manual)",
            "tree_hybrid": "tree(auto)",
            "tree_slim": "tree(auto)",
        }
        put("support_type", support_map.get(support_type, "tree(auto)"))
        support_style = cfg.get("support_style")
        put("support_style", {"slim": "tree_slim", "strong": "tree_strong", "hybrid": "tree_hybrid", "tree_organic": "organic"}.get(support_style, support_style))
        put("support_threshold_angle", cfg.get("support_threshold_angle"))
        put("support_on_build_plate_only", cfg.get("support_on_build_plate_only"))
        put("support_critical_regions_only", cfg.get("support_critical_regions_only"))
        put("support_remove_small_overhang", cfg.get("support_remove_small_overhangs"))
        put("raft_layers", cfg.get("raft_layers"))
        put("raft_contact_distance", cfg.get("raft_contact_distance"))
        put("raft_expansion", cfg.get("raft_expansion"))
        put("support_top_z_distance", cfg.get("support_top_z_distance"))
        put("support_bottom_z_distance", cfg.get("support_bottom_z_distance"))
        base_pattern = cfg.get("support_base_pattern")
        put("support_base_pattern", "rectilinear-grid" if base_pattern == "rectilinear_grid" else base_pattern)
        put("support_base_pattern_spacing", cfg.get("support_base_spacing"))
        put("support_interface_top_layers", cfg.get("support_top_interface_layers"))
        put("support_interface_bottom_layers", cfg.get("support_bottom_interface_layers"))
        put("support_interface_pattern", cfg.get("support_interface_pattern"))
        put("support_interface_spacing", cfg.get("support_interface_spacing"))
        put("support_object_xy_distance", cfg.get("support_object_xy_distance"))
        put("bridge_no_support", cfg.get("bridge_no_support"))
        put("tree_support_branch_distance", cfg.get("tree_support_branch_distance"))
        put("tree_support_branch_diameter", cfg.get("tree_support_branch_diameter"))
        put("tree_support_branch_angle", cfg.get("tree_support_branch_angle"))
        # Orca has separate branch geometry options for the Organic algorithm.
        if support_style in ("organic", "tree_organic"):
            put("tree_support_branch_distance_organic", cfg.get("tree_support_branch_distance"))
            put("tree_support_branch_diameter_organic", cfg.get("tree_support_branch_diameter"))
            put("tree_support_branch_angle_organic", cfg.get("tree_support_branch_angle"))
        put("tree_support_tip_diameter", cfg.get("tree_support_tip_diameter"))
        put("tree_support_wall_count", cfg.get("tree_support_wall_count"))
        put("tree_support_auto_brim", cfg.get("tree_support_auto_brim"))
        put("tree_support_brim_width", cfg.get("tree_support_brim_width"))

        # Bed adhesion / sequence
        put("brim_type", cfg.get("brim_type"))
        put("brim_width", cfg.get("brim_width"))
        put("brim_object_gap", cfg.get("brim_object_gap"))
        put("brim_ears", cfg.get("brim_ears"))
        put("brim_ears_max_angle", cfg.get("brim_ears_max_angle"))
        put("skirt_loops", cfg.get("skirt_loops"))
        put("skirt_height", cfg.get("skirt_height"))
        put("skirt_distance", cfg.get("skirt_distance"))
        if "draft_shield" in cfg:
            put("draft_shield", "enabled" if cfg["draft_shield"] else "disabled")
        put("print_sequence", "by object" if str(cfg.get("print_sequence")) == "by_object" else "by layer")
        put("spiral_mode", cfg.get("spiral_vase"))
        put("fuzzy_skin", cfg.get("fuzzy_skin"))
        put("fuzzy_skin_point_distance", cfg.get("fuzzy_skin_point_distance"))
        put("fuzzy_skin_thickness", cfg.get("fuzzy_skin_thickness"))

        # Ironing
        ironing = str(cfg.get("ironing_type") or "no_ironing")
        ironing_map = {
            "no_ironing": "no ironing",
            "no ironing": "no ironing",
            "top": "top",
            "top_surfaces": "top",
            "all_top": "topmost",
            "all_top_surfaces": "topmost",
            "solid": "solid",
        }
        put("ironing_type", ironing_map.get(ironing, "no ironing"))
        put("ironing_pattern", cfg.get("ironing_pattern"))
        put("ironing_speed", cfg.get("ironing_speed"))
        put("ironing_flow", cfg.get("ironing_flow"))
        put("ironing_spacing", cfg.get("ironing_spacing"))
        put("ironing_inset", cfg.get("ironing_inset"))

        # Precision
        put("slice_closing_radius", cfg.get("slice_gap_closing_radius"))
        put("resolution", cfg.get("resolution"))
        put("xy_hole_compensation", cfg.get("xy_hole_compensation"))
        put("xy_contour_compensation", cfg.get("xy_contour_compensation"))
        put("elefant_foot_compensation", cfg.get("elephant_foot_compensation"))
        put("precise_outer_wall", cfg.get("precise_wall"))
        put("enable_arc_fitting", cfg.get("arc_fitting"))
        put("reduce_infill_retraction", cfg.get("reduce_infill_retraction"))
        put("gcode_label_objects", cfg.get("label_objects"))
        return out

    def _write_filament(self, work: str, cfg: Dict[str, Any]) -> str:
        filament_type = str(cfg.get("filament_type") or "PLA").upper()
        base_file = FILAMENT_BASE_BY_TYPE.get(filament_type, FILAMENT_BASE_BY_TYPE["PLA"])
        base_path = self._base_path(*BASE_FILAMENT_DIR, base_file)
        if not os.path.isfile(base_path):
            base_path = self._base_path(*BASE_FILAMENT_DIR, FILAMENT_BASE_BY_TYPE["PLA"])
        base = _resolved_profile(base_path, self.profiles_dir)

        hot = _num(cfg.get("bed_temp_other"), 60.0)
        hot_first = _num(cfg.get("bed_temp_initial"), hot)
        nozzle = _num(cfg.get("nozzle_temp_other"), 210.0)
        nozzle_first = _num(cfg.get("nozzle_temp_initial"), nozzle)

        fil = {
            **base,
            "type": "filament",
            "name": "SmartPrint Filament",
            "from": "user",
            "inherits": "",
            "filament_type": [filament_type],
            "nozzle_temperature": [_s(nozzle)],
            "nozzle_temperature_initial_layer": [_s(nozzle_first)],
            "hot_plate_temp": [_s(hot)],
            "hot_plate_temp_initial_layer": [_s(hot_first)],
            "cool_plate_temp": [_s(hot)],
            "cool_plate_temp_initial_layer": [_s(hot_first)],
            "textured_plate_temp": [_s(hot)],
            "textured_plate_temp_initial_layer": [_s(hot_first)],
            "eng_plate_temp": [_s(hot)],
            "eng_plate_temp_initial_layer": [_s(hot_first)],
            "filament_density": [_s(_num(cfg.get("filament_density"), 1.24))],
            "filament_diameter": [_s(_num(cfg.get("filament_diameter"), 1.75))],
            "filament_flow_ratio": [_s(_num(cfg.get("flow_ratio"), 1.0))],
            "filament_cost": [_s(_num(cfg.get("filament_cost"), 0.0))],
            "filament_max_volumetric_speed": [_s(_num(cfg.get("max_volumetric_speed"), 15.0))],
            "slow_down_layer_time": [_s(_num(cfg.get("slow_down_layer_time"), 8.0))],
            "slow_down_min_speed": [_s(_num(cfg.get("slow_down_min_speed"), 10.0))],
            "close_fan_the_first_x_layers": [_s(int(_num(cfg.get("close_fan_first_layers"), 1)))],
            "fan_cooling_layer_time": [_s(_num(cfg.get("fan_cooling_layer_time"), 30.0))],
            "fan_max_speed": [_s(_fan_pct(cfg.get("fan_speed_max"), 100))],
            "fan_min_speed": [_s(_fan_pct(cfg.get("fan_speed_min"), 100))],
            "full_fan_speed_layer": [_s(int(_num(cfg.get("fan_layer"), 2)))],
            "pressure_advance": [_s(_num(cfg.get("pressure_advance"), 0.0))],
            "enable_pressure_advance": [_s(bool(cfg.get("pressure_advance_enabled", False)))],
            "chamber_temperature": [_s(int(_num(cfg.get("chamber_temperature"), 0)))],
        }
        path = os.path.join(work, "smartprint_filament.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(fil, f, indent=2)
        return path

    @staticmethod
    def _engine_version(stdout: str) -> str:
        for line in (stdout or "").splitlines():
            if "generated by OrcaSlicer" in line.lower():
                return line.strip().lstrip("; ").strip()
        return "OrcaSlicer CLI"


def time_time() -> float:
    import time

    return time.time()
