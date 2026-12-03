"""Resolve genuine Orca plate assets without guessing from vendor substrings.

Orca Bed3D::update_model_offset places the authored STL origin at the printable
area center and offsets native Z by -0.41 + GROUND_Z (-0.04), in millimetres.
Original assets are read only; supported logo artwork is rebranded in memory.
"""
from functools import lru_cache
import json
import math
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlencode, unquote
from xml.etree import ElementTree as ET

from backend.slicer.profile_manager import OrcaProfileManager


_SVG = "http://www.w3.org/2000/svg"
ET.register_namespace("", _SVG)
_LOGO_ONLY_ART = {
    "Prusa/mk3.svg", "Prusa/mk3.5.svg", "Prusa/mk4.svg", "Prusa/mk4s.svg",
    "Prusa/mini.svg", "Prusa/miniis.svg", "Prusa/coreone.svg",
    "Prusa/coreone_indx.svg", "Prusa/coreonel.svg", "Prusa/Prusa XL.svg",
    "Creality/creality_ender3v2_buildplate_texture.svg",
}


def _positive(value: Any) -> Optional[float]:
    try:
        number = float(value)
        return number if math.isfinite(number) and number > 0 else None
    except (ValueError, TypeError):
        return None


@lru_cache(maxsize=96)
def _models(root: str, brand: str):
    models = {}
    for path in sorted((Path(root) / brand / "machine").rglob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            if data.get("type") == "machine_model" and data.get("name"):
                models[data["name"].casefold()] = (path, data)
        except (OSError, ValueError, TypeError):
            continue
    return models


def _asset(root: Path, brand: str, name: Any, extensions):
    if not isinstance(name, str) or not name:
        return None
    candidate = (root / brand / name).resolve()
    if (not candidate.is_relative_to((root / brand).resolve()) or
            candidate.suffix.lower() not in extensions or not candidate.is_file()):
        return None
    return candidate.relative_to(root.resolve()).as_posix()


def resolve_bed_assets(manager: OrcaProfileManager, brand: Optional[str] = None,
                       printer: Optional[str] = None, bed_x: Optional[float] = None,
                       bed_y: Optional[float] = None):
    """Return a compatible exact-profile asset, or an explicitly custom plate."""
    requested = [_positive(bed_x), _positive(bed_y)]
    custom = {
        "available": False, "source": "custom", "brand": brand,
        "profile_name": printer, "model_url": None, "texture_url": None,
        "original_texture_url": None, "bed_size": requested if all(requested) else None,
        "bed_shape": "rectangular", "printable_area": None,
        "model_offset_z": -0.45, "model_offset_xy": None, "silkscreen_label": "SmartPrint",
        "reason": "No exact bundled Orca printer profile was selected.",
    }
    if not printer or not manager.profiles_root:
        return custom
    brands = manager.get_supported_brands()
    aliases = {"bambu lab": "BBL", "bambulab": "BBL"}
    candidate_brand = aliases.get((brand or "").casefold(), brand or "")
    official_brand = next((b for b in brands if b.casefold() == candidate_brand.casefold()), None)
    if not official_brand and not brand:
        official_brand = next((b for b in brands if printer.casefold().startswith(b.casefold() + " ")), None)
    if not official_brand:
        return custom
    presets = manager.get_printers_for_brand(official_brand)
    selected = next((p for p in presets if printer.casefold() in
                     {str(p["name"]).casefold(), str(p["id"]).casefold()}), None)
    # Imported G-code may identify the machine model instead of a nozzle preset.
    model_entry = _models(str(manager.profiles_root), official_brand).get(printer.casefold())
    if selected is None and model_entry:
        for preset in presets:
            data = manager._resolve(Path(preset["file_path"]))
            if str(data.get("printer_model", "")).casefold() == printer.casefold():
                selected = preset
                break
    if selected is None:
        return custom
    profile = manager._resolve(Path(selected["file_path"]))
    model_entry = _models(str(manager.profiles_root), official_brand).get(
        str(profile.get("printer_model", "")).casefold())
    if not model_entry:
        return custom
    size = [float(selected["bed_x"]), float(selected["bed_y"])]
    if any(req is not None and abs(req - actual) > 0.05 for req, actual in zip(requested, size)):
        return {**custom, "reason": "Active footprint differs from the official profile; native geometry is not stretched."}
    root = Path(manager.profiles_root)
    model_profile = manager._resolve(model_entry[0])
    model = _asset(root, official_brand, model_profile.get("bed_model"), {".stl"})
    texture = _asset(root, official_brand, model_profile.get("bed_texture"), {".svg", ".png"})
    if model is None:
        return {**custom, "reason": "The selected official profile has no bundled native bed geometry."}
    query = urlencode({"brand": official_brand, "printer": selected["name"], "bed_x": size[0], "bed_y": size[1]})
    # Orca Bed3D.cpp:650–654 explicitly exempts bbl-3dp-* models from
    # center translation: those authored vertices already use printer XY.
    model_offset_xy = [0.0, 0.0] if "bbl-3dp-" in model else [size[0] / 2, size[1] / 2]
    return {
        **custom, "available": True, "source": "orca", "brand": official_brand,
        "profile_name": selected["name"], "model_url": "/orca-profiles/" + quote(model, safe="/"),
        "texture_url": "/api/slicer/bed_texture?" + query if texture in _LOGO_ONLY_ART else None,
        "original_texture_url": "/orca-profiles/" + quote(texture, safe="/") if texture else None,
        "bed_size": size, "printable_area": profile.get("printable_area"),
        "model_offset_xy": model_offset_xy,
        "reason": "Native Orca model at authored millimetre scale; SmartPrint replaces inspected logo artwork.",
    }


def rebranded_bed_texture(manager: OrcaProfileManager, brand: Optional[str] = None,
                         printer: Optional[str] = None, bed_x: Optional[float] = None,
                         bed_y: Optional[float] = None) -> str:
    """Replace inspected manufacturer lettering while retaining other SVG artwork."""
    assets = resolve_bed_assets(manager, brand, printer, bed_x, bed_y)
    if not assets["texture_url"] or not assets["original_texture_url"]:
        raise FileNotFoundError("No inspected, rebrandable Orca bed texture exists for this profile.")
    relative = unquote(assets["original_texture_url"].removeprefix("/orca-profiles/"))
    if relative not in _LOGO_ONLY_ART:
        raise FileNotFoundError("This texture has no verified manufacturer-lettering mask.")
    root = ET.fromstring((Path(manager.profiles_root) / relative).read_text(encoding="utf-8-sig"))
    # These inspected assets use their top-level paths solely for manufacturer
    # lettering. MINI also has a border rect, which is intentionally retained.
    for child in list(root):
        if child.tag.rsplit("}", 1)[-1] == "path":
            root.remove(child)
    box = [float(value) for value in root.attrib["viewBox"].split()]
    width, height = box[2:]
    scale = min(height * 0.085 / 90, width * 0.34 / 350)
    group = ET.SubElement(root, f"{{{_SVG}}}g", {
        "id": "smartprint-brand", "transform": f"translate({width * .61:g} {height * .875:g}) scale({scale:g})",
        "aria-label": "SmartPrint",
    })
    ET.SubElement(group, f"{{{_SVG}}}polygon", {"points": "4,2 76,2 40,64", "fill": "#bcbec0"})
    ET.SubElement(group, f"{{{_SVG}}}circle", {"cx": "40", "cy": "23", "r": "10", "fill": "#414148"})
    ET.SubElement(group, f"{{{_SVG}}}circle", {"cx": "40", "cy": "23", "r": "4", "fill": "#bcbec0"})
    for x, y, w in ((20, 69, 40), (14, 78, 52), (8, 87, 64)):
        ET.SubElement(group, f"{{{_SVG}}}rect", {"x": str(x), "y": str(y), "width": str(w), "height": "5", "rx": "2.5", "fill": "#bcbec0"})
    text = ET.SubElement(group, f"{{{_SVG}}}text", {"x": "94", "y": "64", "fill": "#bcbec0",
                         "font-family": "Arial, sans-serif", "font-size": "44", "font-weight": "600"})
    text.text = "SmartPrint"
    return ET.tostring(root, encoding="unicode")
