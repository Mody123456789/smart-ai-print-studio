"""
OrcaSlicer Profile Manager & Hardware Definition Catalog
Indexes and extracts official system profiles from OrcaSlicer (.vendor or local install):
- Concrete machine presets and their inherited hardware geometry.
- Universal Generic @System filament presets and their actual material values.
- Official Custom Marlin process presets with inherited quality and speed values.
"""
import os
import sys
import json
import logging
import math
from pathlib import Path

from backend.slicer.orca_cli import _resolved_profile
from typing import Dict, List, Optional, Any

logger = logging.getLogger("orca_profiles")


class OrcaProfileManager:
    """Discovers, indexes, and loads official OrcaSlicer hardware definitions."""

    def __init__(self, profiles_root: Optional[str] = None):
        self.profiles_root = profiles_root or self._locate_profiles_root()
        self._brand_cache: Optional[List[str]] = None
        self._printer_cache: Dict[str, List[Dict[str, Any]]] = {}
        self._filament_cache: Optional[List[Dict[str, Any]]] = None
        self._process_cache: Optional[List[Dict[str, Any]]] = None
        self._name_indexes: Dict[str, Dict[str, Path]] = {}

    @staticmethod
    def _has_machine_sources(root: str) -> bool:
        """Runtime profile directories may contain only assets/binary caches."""
        candidate = Path(root)
        if not candidate.is_dir():
            return False
        return any(next((brand / "machine").rglob("*.json"), None) is not None
                   for brand in candidate.iterdir() if brand.is_dir())

    def _locate_profiles_root(self) -> Optional[str]:
        base = Path(__file__).resolve().parents[2]
        if getattr(sys, "frozen", False):
            roots = [Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)), Path(sys.executable).parent]
        else:
            roots = [base]
        candidates = []
        for root in roots:
            candidates.extend([
                root / ".vendor" / "OrcaSlicer" / "resources" / "profiles",
                root / "orca_runtime_v2.5.2" / "resources" / "profiles",
                root / "orca_runtime" / "resources" / "profiles",
                root / "resources" / "profiles",
            ])
        candidates.extend([
            Path(r"C:\Program Files\OrcaSlicer\resources\profiles"),
            Path.home() / "AppData" / "Local" / "Programs" / "OrcaSlicer" / "resources" / "profiles",
            Path(r"C:\Program Files (x86)\OrcaSlicer\resources\profiles"),
        ])
        for candidate in dict.fromkeys(candidates):
            if self._has_machine_sources(str(candidate)):
                return str(candidate)
        return None

    def get_supported_brands(self) -> List[str]:
        """Expose real machine catalogues rather than fabricated brand defaults."""
        if self._brand_cache is not None:
            return self._brand_cache
        root = Path(self.profiles_root) if self.profiles_root else None
        self._brand_cache = [] if root is None or not root.is_dir() else [
            brand.name for brand in sorted(root.iterdir())
            if brand.is_dir() and next((brand / "machine").rglob("*.json"), None) is not None]
        return self._brand_cache

    def _parse_printable_area(self, area_data: Any) -> tuple[float, float]:
        """Use the actual polygon extent, including negative bed coordinates."""
        if isinstance(area_data, str):
            area_data = [point.strip() for point in area_data.split(",")]
        if not isinstance(area_data, list):
            raise ValueError("Missing printable area")
        points = []
        for point in area_data:
            coordinates = point.lower().split("x") if isinstance(point, str) else []
            if len(coordinates) != 2:
                raise ValueError("Invalid printable area coordinate")
            x, y = map(float, coordinates)
            if not math.isfinite(x) or not math.isfinite(y):
                raise ValueError("Non-finite printable area coordinate")
            points.append((x, y))
        if len(points) < 2:
            raise ValueError("Incomplete printable area")
        width = max(x for x, _ in points) - min(x for x, _ in points)
        depth = max(y for _, y in points) - min(y for _, y in points)
        if width <= 0 or depth <= 0:
            raise ValueError("Invalid printable area dimensions")
        return width, depth

    @staticmethod
    def _first_value(value: Any):
        return value[0] if isinstance(value, list) and value else (None if isinstance(value, list) else value)

    @classmethod
    def _positive_number(cls, value: Any) -> float:
        scalar = cls._first_value(value)
        if isinstance(scalar, str):
            scalar = scalar.split(",", 1)[0]
        number = float(scalar)
        if not math.isfinite(number) or number <= 0:
            raise ValueError("Machine dimension must be finite and positive")
        return number

    def _resolve(self, path: Path, chain: tuple = ()) -> Dict[str, Any]:
        """Reuse CLI inheritance, with a source-name alias fallback for Orca JSON."""
        try:
            return _resolved_profile(str(path), str(self.profiles_root))
        except FileNotFoundError:
            # A few upstream files have a stem different from their declared
            # profile name. Orca inheritance names profiles, not filenames.
            return self._resolve_declared_names(path, chain)

    def _resolve_declared_names(self, path: Path, chain: tuple) -> Dict[str, Any]:
        canonical = str(path.resolve())
        if canonical in chain:
            raise ValueError("Circular Orca profile inheritance")
        with path.open("r", encoding="utf-8-sig") as stream:
            own = json.load(stream)
        parent_name = own.get("inherits")
        if not parent_name:
            return own
        root = Path(self.profiles_root)
        vendor = path.relative_to(root).parts[0]
        for scope in (vendor, "OrcaFilamentLibrary"):
            if scope not in self._name_indexes:
                index = {}
                for candidate in sorted((root / scope).rglob("*.json")):
                    try:
                        data = json.loads(candidate.read_text(encoding="utf-8-sig"))
                        if isinstance(data, dict):
                            index.setdefault(candidate.stem, candidate)
                            if data.get("name"):
                                index[data["name"]] = candidate
                    except (ValueError, OSError):
                        continue
                self._name_indexes[scope] = index
            parent = self._name_indexes[scope].get(parent_name)
            if parent is not None:
                return {**self._resolve_declared_names(parent, (*chain, canonical)), **own}
        raise FileNotFoundError(f"Upstream Orca profile not found: {parent_name}")

    def get_printers_for_brand(self, brand: str) -> List[Dict[str, Any]]:
        """Resolve official inheritance and offer concrete machine presets only."""
        if brand in self._printer_cache:
            return self._printer_cache[brand]
        if brand not in self.get_supported_brands():
            return []
        root = Path(self.profiles_root)
        machine_dir = root / brand / "machine"
        printers = []
        seen_names, seen_ids = set(), set()
        for path in sorted(machine_dir.rglob("*.json")):
            try:
                with path.open("r", encoding="utf-8-sig") as stream:
                    own = json.load(stream)
                if own.get("type") != "machine" or str(own.get("instantiation")).lower() != "true":
                    continue
                # Abstract common names repeat across vendors. The CLI resolver
                # already scopes parents to this vendor before the shared library.
                data = self._resolve(path)
                name = own.get("name") or path.stem
                identity = own.get("setting_id") or name
                if name in seen_names or identity in seen_ids:
                    continue
                bed_x, bed_y = self._parse_printable_area(data.get("printable_area"))
                entry = {
                    "id": identity, "name": name,
                    "bed_x": bed_x, "bed_y": bed_y,
                    "bed_z": self._positive_number(data.get("printable_height")),
                    "nozzle_diameter": self._positive_number(data.get("nozzle_diameter")),
                    "default_filament": self._first_value(data.get("default_filament_profile")) or "",
                    "default_process": self._first_value(data.get("default_print_profile")) or "",
                    "file_path": str(path.resolve()),
                }
                if data.get("max_layer_height") is not None:
                    entry["max_layer_height"] = self._positive_number(data["max_layer_height"])
                printers.append(entry)
                seen_names.add(name)
                seen_ids.add(identity)
            except (OSError, ValueError, TypeError, RecursionError) as exc:
                logger.warning("Skipping invalid Orca machine profile %s: %s", path, exc)
        self._printer_cache[brand] = printers
        return printers

    @classmethod
    def _finite_number(cls, value: Any) -> float:
        scalar = cls._first_value(value)
        if isinstance(scalar, str):
            scalar = scalar.split(",", 1)[0].rstrip("%")
        number = float(scalar)
        if not math.isfinite(number):
            raise ValueError("Non-finite Orca profile value")
        return number

    def get_filaments(self) -> List[Dict[str, Any]]:
        """Return genuine universal Generic @System presets with inherited values."""
        if self._filament_cache is not None:
            return self._filament_cache
        filaments = []
        if not self.profiles_root:
            return filaments
        folder = Path(self.profiles_root) / "OrcaFilamentLibrary" / "filament"
        for path in sorted(folder.glob("Generic* @System.json")):
            try:
                own = json.loads(path.read_text(encoding="utf-8-sig"))
                if own.get("type") != "filament" or str(own.get("instantiation")).lower() != "true":
                    continue
                data = self._resolve(path)
                filaments.append({
                    "id": own.get("setting_id") or own["name"], "name": own["name"],
                    "brand": self._first_value(data.get("filament_vendor")) or "",
                    "type": self._first_value(data.get("filament_type")) or "",
                    "nozzle_temp": self._finite_number(data.get("nozzle_temperature")),
                    "nozzle_temp_initial": self._finite_number(data.get("nozzle_temperature_initial_layer")),
                    "bed_temp": self._finite_number(data.get("hot_plate_temp")),
                    "bed_temp_initial": self._finite_number(data.get("hot_plate_temp_initial_layer")),
                    "density": self._finite_number(data.get("filament_density")),
                    "flow_ratio": self._positive_number(data.get("filament_flow_ratio")),
                    "fan_min": self._finite_number(data.get("fan_min_speed")),
                    "fan_max": self._finite_number(data.get("fan_max_speed")),
                    "file_path": str(path.resolve()),
                })
            except (OSError, ValueError, TypeError, KeyError, RecursionError) as exc:
                logger.warning("Skipping invalid Orca filament profile %s: %s", path, exc)
        self._filament_cache = filaments
        return filaments

    def get_process_presets(self, brand: str = "Creality") -> List[Dict[str, Any]]:
        """Return the real Custom Marlin process family from the bundled source."""
        if self._process_cache is not None:
            return self._process_cache
        presets = []
        if not self.profiles_root:
            return presets
        folder = Path(self.profiles_root) / "Custom" / "process"
        for path in sorted(folder.glob("* @MyMarlin.json")):
            try:
                own = json.loads(path.read_text(encoding="utf-8-sig"))
                if own.get("type") != "process" or str(own.get("instantiation")).lower() != "true":
                    continue
                data = self._resolve(path)
                presets.append({
                    "id": own.get("setting_id") or own["name"], "name": own["name"],
                    "layer_height": self._positive_number(data.get("layer_height")),
                    "initial_layer": self._positive_number(data.get("initial_layer_print_height")),
                    "speed_outer": self._positive_number(data.get("outer_wall_speed")),
                    "speed_inner": self._positive_number(data.get("inner_wall_speed")),
                    "infill_speed": self._positive_number(data.get("sparse_infill_speed")),
                    "file_path": str(path.resolve()),
                })
            except (OSError, ValueError, TypeError, KeyError, RecursionError) as exc:
                logger.warning("Skipping invalid Orca process profile %s: %s", path, exc)
        self._process_cache = sorted(presets, key=lambda profile: profile["layer_height"])
        return self._process_cache
