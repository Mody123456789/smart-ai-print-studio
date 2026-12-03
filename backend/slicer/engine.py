"""Compatibility profile API backed exclusively by the real OrcaSlicer CLI."""
import os
import sys
import struct
from typing import Dict, List, Optional, Tuple, Any


class SlicingProfile:
    """Configuration preset for print quality and filament characteristics."""

    def __init__(
        self,
        name: str = "Standard 0.20mm PLA",
        layer_height: float = 0.20,
        initial_layer_height: float = 0.24,
        nozzle_temp: float = 210.0,
        bed_temp: float = 60.0,
        print_speed: float = 60.0,  # mm/s
        travel_speed: float = 120.0,  # mm/s
        infill_density: int = 20,  # percent
        retraction_dist: float = 5.0,  # mm (Bowden)
        retraction_speed: float = 45.0,  # mm/s
        fan_speed: int = 255,  # 0-255
    ):
        self.name = name
        self.layer_height = layer_height
        self.initial_layer_height = initial_layer_height
        self.nozzle_temp = nozzle_temp
        self.bed_temp = bed_temp
        self.print_speed = print_speed
        self.travel_speed = travel_speed
        self.infill_density = infill_density
        self.retraction_dist = retraction_dist
        self.retraction_speed = retraction_speed
        self.fan_speed = fan_speed

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "layer_height": self.layer_height,
            "initial_layer_height": self.initial_layer_height,
            "nozzle_temp": self.nozzle_temp,
            "bed_temp": self.bed_temp,
            "print_speed": self.print_speed,
            "travel_speed": self.travel_speed,
            "infill_density": self.infill_density,
            "retraction_dist": self.retraction_dist,
            "retraction_speed": self.retraction_speed,
            "fan_speed": self.fan_speed,
        }


class OrcaSlicerEngine:
    """Manages OrcaSlicer CLI execution and compatibility profiles."""

    STANDARD_PROFILES = {
        "pla_020": SlicingProfile(
            name="PLA Standard (0.20mm)",
            layer_height=0.20,
            nozzle_temp=210.0,
            bed_temp=60.0,
            print_speed=60.0,
            infill_density=20,
        ),
        "pla_012": SlicingProfile(
            name="PLA Fine Detail (0.12mm)",
            layer_height=0.12,
            nozzle_temp=205.0,
            bed_temp=60.0,
            print_speed=45.0,
            infill_density=25,
        ),
        "petg_020": SlicingProfile(
            name="PETG Structural (0.20mm)",
            layer_height=0.20,
            nozzle_temp=235.0,
            bed_temp=75.0,
            print_speed=50.0,
            infill_density=30,
            fan_speed=128,
        ),
        "abs_020": SlicingProfile(
            name="ABS High Temp (0.20mm)",
            layer_height=0.20,
            nozzle_temp=245.0,
            bed_temp=100.0,
            print_speed=55.0,
            infill_density=25,
            fan_speed=0,
        ),
    }

    def __init__(self, orca_binary_path: Optional[str] = None):
        self.orca_binary_path = orca_binary_path or self._locate_orcaslicer()
        self.profiles: Dict[str, SlicingProfile] = dict(self.STANDARD_PROFILES)

    def _locate_orcaslicer(self) -> Optional[str]:
        """Locate OrcaSlicer installation on system."""
        from backend.slicer.orca_cli import locate_orca
        return locate_orca()

    def get_profiles(self) -> List[Dict[str, Any]]:
        return [{"id": k, **v.to_dict()} for k, v in self.profiles.items()]

    def parse_stl_bounds(self, stl_path: str) -> Dict[str, float]:
        """Read binary STL bounding box (min_x, max_x, min_y, max_y, min_z, max_z)."""
        if not os.path.exists(stl_path):
            raise FileNotFoundError(f"STL not found: {stl_path}")

        min_x, max_x = float("inf"), float("-inf")
        min_y, max_y = float("inf"), float("-inf")
        min_z, max_z = float("inf"), float("-inf")
        triangle_count = 0

        with open(stl_path, "rb") as f:
            header = f.read(80)
            count_bytes = f.read(4)
            if len(count_bytes) < 4:
                raise ValueError("Corrupt STL file")
            triangle_count = struct.unpack("<I", count_bytes)[0]

            for _ in range(triangle_count):
                data = f.read(50)  # 12 floats (normal + 3 vertices) + 2 attribute bytes
                if len(data) < 50:
                    break
                # Vertices start at offset 12 (after normal)
                v1 = struct.unpack("<3f", data[12:24])
                v2 = struct.unpack("<3f", data[24:36])
                v3 = struct.unpack("<3f", data[36:48])

                for v in (v1, v2, v3):
                    min_x = min(min_x, v[0])
                    max_x = max(max_x, v[0])
                    min_y = min(min_y, v[1])
                    max_y = max(max_y, v[1])
                    min_z = min(min_z, v[2])
                    max_z = max(max_z, v[2])

        return {
            "min_x": round(min_x, 2),
            "max_x": round(max_x, 2),
            "min_y": round(min_y, 2),
            "max_y": round(max_y, 2),
            "min_z": round(min_z, 2),
            "max_z": round(max_z, 2),
            "width": round(max(0, max_x - min_x), 2),
            "depth": round(max(0, max_y - min_y), 2),
            "height": round(max(0, max_z - min_z), 2),
            "triangles": triangle_count,
        }

    def slice_model(
        self,
        stl_path: str,
        output_gcode_path: str,
        profile_id: str = "pla_020",
        bed_center: Tuple[float, float] = (110.0, 110.0),
    ) -> Dict[str, Any]:
        """
        Slices STL model into production Marlin 2.0 G-code using selected profile.
        Returns slicing metadata (layers, duration_est_sec, filament_mm).
        """
        from backend.slicer.orca_cli import OrcaCliSlicer

        profile = self.profiles.get(profile_id)
        if profile is None:
            raise ValueError(f"Unknown slicing profile: {profile_id}")
        cfg = {
            "layer_height": profile.layer_height,
            "initial_layer_height": profile.initial_layer_height,
            "nozzle_temp_initial": profile.nozzle_temp,
            "nozzle_temp_other": profile.nozzle_temp,
            "bed_temp_initial": profile.bed_temp,
            "bed_temp_other": profile.bed_temp,
            "speed_outer_wall": profile.print_speed,
            "speed_inner_wall": profile.print_speed,
            "speed_infill": profile.print_speed,
            "speed_travel": profile.travel_speed,
            "infill_density": profile.infill_density,
            "retraction_distance": profile.retraction_dist,
            "retraction_speed": profile.retraction_speed,
            "fan_speed_max": profile.fan_speed,
            "bed_x": bed_center[0] * 2,
            "bed_y": bed_center[1] * 2,
        }
        cli = OrcaCliSlicer(exe=self.orca_binary_path)
        result = cli.slice_to_file([stl_path], output_gcode_path, config=cfg)
        result["profile_used"] = profile.name
        result["orcaslicer_installed"] = True
        return result
