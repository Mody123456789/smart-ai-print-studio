"""
SmartPrint AI Controller - Unified FastAPI REST & WebSocket Server
Provides asynchronous REST endpoints, real-time WebSocket telemetry,
legacy OctoPrint API compatibility, and MJPEG video streaming.
"""
import os
import sys
import time
import json
import asyncio
import logging
import math
import re
import threading
import shutil
import uuid
import hashlib
from typing import Dict, List, Optional, Any, Literal
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Request, WebSocket, WebSocketDisconnect, Body, Query
from fastapi.responses import JSONResponse, StreamingResponse, FileResponse, PlainTextResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger("api_server")

if getattr(sys, "frozen", False):
    ROOT_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
else:
    ROOT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.config.app_settings import (
    VALID_BAUDRATES,
    get_settings,
    update_settings,
)
from backend.comm.marlin_comm import MarlinCommunicator, PrinterState
from backend.ai.supervisor import AISupervisor
from backend.slicer.engine import OrcaSlicerEngine
from backend.slicer.advanced_slicer import AdvancedSlicer, FullSlicerConfig, DesignFailureAnalyzer, get_orca_schema
from backend.slicer.orca_cli import OrcaCliSlicer
from backend.slicer.gcode_parser import parse_gcode
from backend.slicer.profile_manager import OrcaProfileManager
from backend.slicer.bed_assets import resolve_bed_assets, rebranded_bed_texture

# Initialize Core Services (real-data-only by default; NO auto mock)
_startup_settings = get_settings()
_printer_cfg = _startup_settings.get("printer", {})
comm = MarlinCommunicator(
    port=_printer_cfg.get("port"),
    baudrate=_printer_cfg.get("baudrate", 115200),
    mock_mode=False,
)
ai_supervisor = AISupervisor(
    comm=comm,
    camera_source=_startup_settings.get("camera", {}).get("id", 0),
)
ai_supervisor.enabled = bool(_startup_settings.get("ai", {}).get("enabled", True))
slicer_engine = OrcaSlicerEngine()
advanced_slicer = AdvancedSlicer()
orca_cli_slicer = OrcaCliSlicer()
orca_profiles = OrcaProfileManager()

BUNDLED_MODELS_DIR = os.path.join(ROOT_DIR, "uploads")
if getattr(sys, "frozen", False):
    UPLOAD_DIR = os.path.join(
        os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
        "SmartPrintAI",
        "uploads",
    )
else:
    UPLOAD_DIR = BUNDLED_MODELS_DIR
UPLOAD_DIR = os.path.abspath(os.environ.get("SMARTPRINT_UPLOAD_DIR", UPLOAD_DIR))
os.makedirs(UPLOAD_DIR, exist_ok=True)

ORCA_IMAGES_DIR = os.path.join(ROOT_DIR, ".vendor", "OrcaSlicer", "resources", "images")
ORCA_PROFILES_DIR = os.path.join(ROOT_DIR, ".vendor", "OrcaSlicer", "resources", "profiles")

app = FastAPI(title="SmartPrint AI Controller API", version="2.0.0")

# Connection resets and print starts must not race across threadpool requests.
_printer_action_lock = threading.Lock()


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, exc: RequestValidationError):
    # Pydantic includes raw NaN/Infinity input in errors; echoing that through
    # JSONResponse otherwise turns a correct rejection into a server error.
    return JSONResponse(status_code=422, content={"detail": [
        {"loc": list(error["loc"]), "msg": error["msg"], "type": error["type"]}
        for error in exc.errors()]})

from fastapi.staticfiles import StaticFiles

if os.path.exists(ORCA_IMAGES_DIR):
    app.mount("/orca-icons", StaticFiles(directory=ORCA_IMAGES_DIR), name="orca_icons")

if os.path.exists(ORCA_PROFILES_DIR):
    app.mount("/orca-profiles", StaticFiles(directory=ORCA_PROFILES_DIR), name="orca_profiles")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# -----------------------------------------------------------------------------
# Request Schemas
# -----------------------------------------------------------------------------
class CommandRequest(BaseModel):
    command: str

class FiniteRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)


class JogRequest(FiniteRequest):
    x: Optional[float] = None
    y: Optional[float] = None
    z: Optional[float] = None
    e: Optional[float] = None
    speed: float = Field(default=3000.0, gt=0)

class TemperatureRequest(FiniteRequest):
    tool0: Optional[float] = Field(default=None, ge=0, le=300)
    bed: Optional[float] = Field(default=None, ge=0, le=130)

class SliceRequest(BaseModel):
    filename: str
    profile_id: Optional[str] = "pla_020"

class SpeedRequest(BaseModel):
    speed: int = Field(ge=10, le=500)

class FlowRequest(BaseModel):
    flow: int = Field(ge=10, le=300)

class BabystepRequest(FiniteRequest):
    offset: float  # mm (e.g. +0.02 or -0.02)

class FanRequest(BaseModel):
    fan_speed: int = Field(ge=0, le=255)

class PidAutotuneRequest(FiniteRequest):
    heater: Literal["hotend", "bed"] = "hotend"
    target_temp: float = Field(default=210.0, gt=0)

class StabilityObjectManifest(BaseModel):
    id: str = Field(min_length=1, max_length=256)
    name: str = Field(min_length=1, max_length=1024)
    triangle_start: int = Field(ge=0)
    triangle_count: int = Field(gt=0)


class StabilityRequest(BaseModel):
    filename: str
    config: Dict[str, Any] = Field(default_factory=dict)
    object_manifest: Optional[List[StabilityObjectManifest]] = Field(default=None, max_length=5000)
    plate_id: Optional[int] = Field(default=None, ge=1)
    scene_revision: Optional[int] = Field(default=None, ge=0)


class AdvancedSliceRequest(BaseModel):
    filename: Optional[str] = None
    filenames: Optional[List[str]] = None
    plate: Optional[int] = None
    config: Optional[Dict[str, Any]] = None
    sliced: bool = False
    object_manifest: Optional[List[StabilityObjectManifest]] = Field(default=None, max_length=5000)
    plate_id: Optional[int] = Field(default=None, ge=1)
    scene_revision: Optional[int] = Field(default=None, ge=0)

class ConnectRequest(BaseModel):
    port: Optional[str] = None
    baudrate: Optional[int] = None
    simulator: Optional[bool] = None


# -----------------------------------------------------------------------------
# App Settings & Serial Discovery Endpoints
# -----------------------------------------------------------------------------
@app.get("/api/app/settings")
async def get_app_settings():
    return get_settings()


@app.put("/api/app/settings")
async def put_app_settings(patch: Dict[str, Any] = Body(...)):
    try:
        updated = update_settings(patch)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    cam_id = updated.get("camera", {}).get("id")
    if isinstance(cam_id, int) and cam_id != ai_supervisor.camera_source:
        ai_supervisor.switch_camera(cam_id)
    ai_enabled = updated.get("ai", {}).get("enabled")
    if isinstance(ai_enabled, bool):
        ai_supervisor.enabled = ai_enabled

    return updated


@app.get("/api/serial/ports")
async def list_serial_ports():
    ports: List[Dict[str, str]] = []
    try:
        import serial.tools.list_ports
        for p in serial.tools.list_ports.comports():
            ports.append({
                "device": p.device,
                "description": p.description or "",
                "hwid": p.hwid or "",
            })
    except Exception as e:
        logger.warning(f"Failed to enumerate serial ports: {e}")
        return {"ports": []}
    return {"ports": ports}


@app.get("/api/serial/logs")
async def get_serial_logs(
    since_seq: int = 0,
    limit: int = 500,
    direction: Optional[str] = None,
    search: Optional[str] = None,
    hide_m105: bool = False,
):
    return comm.get_serial_logs(
        since_seq=since_seq,
        limit=limit,
        direction=direction,
        search=search,
        hide_m105=hide_m105,
    )


@app.post("/api/serial/logs/clear")
async def clear_serial_logs():
    comm.clear_serial_logs()
    return {"status": "cleared", "stats": comm.get_serial_stats()}


@app.get("/api/serial/logs/export")
async def export_serial_logs():
    text = comm.export_serial_logs_text()
    return PlainTextResponse(
        content=text,
        headers={"Content-Disposition": 'attachment; filename="smartprint_serial.log"'},
    )


# -----------------------------------------------------------------------------
# System & Printer Endpoints
# -----------------------------------------------------------------------------
@app.get("/api/status")
async def get_system_status():
    return {
        "status": "online",
        "printer_state": comm.state.value,
        "simulator": comm.mock_mode,
        "port": comm.port,
        "ai_enabled": ai_supervisor.enabled,
        "ai_risk": round(ai_supervisor.smoothed_risk, 3),
        "ai_halted": ai_supervisor.safety_pause_triggered,
        "temperatures": comm.temperatures,
        "position": comm.position,
        "speed_factor": comm.speed_factor,
        "flow_factor": comm.flow_factor,
        "z_offset": comm.z_offset,
        "fan_speed": comm.fan_speed,
        "bed_mesh": comm.bed_mesh,
        "job": comm.job_progress,
    }


@app.get("/api/printer")
async def get_printer_state():
    return {
        "state": comm.state.value,
        "simulator": comm.mock_mode,
        "port": comm.port,
        "temperatures": comm.temperatures,
        "position": comm.position,
        "speed_factor": comm.speed_factor,
        "flow_factor": comm.flow_factor,
        "z_offset": comm.z_offset,
        "fan_speed": comm.fan_speed,
        "bed_mesh": comm.bed_mesh,
        "job": comm.job_progress,
    }


def _require_connected(*, idle: bool = False):
    allowed = (PrinterState.OPERATIONAL,) if idle else (
        PrinterState.OPERATIONAL, PrinterState.PRINTING, PrinterState.PAUSED)
    if comm.state not in allowed:
        detail = "Printer must be idle and operational" if idle else "Printer is not connected or not accepting commands"
        raise HTTPException(status_code=409, detail=f"{detail} (state: {comm.state.value})")


def _accepted(result: bool):
    if not result:
        raise HTTPException(status_code=409, detail=comm.last_error or "Printer rejected the requested operation")


def _require_hotend_for_filament():
    actual = comm.temperatures.get("tool0", {}).get("actual")
    if not isinstance(actual, (int, float)) or not math.isfinite(actual) or actual < 170:
        raise HTTPException(status_code=409, detail="Heat the hotend to the filament's printing temperature (at least 170 C) before moving filament")


def _live_control(callback, *args):
    _require_connected()
    try:
        return callback(*args)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


def _queue_commands(commands: List[str], *, idle: bool = False):
    _require_connected(idle=idle)
    try:
        _accepted(comm.send_commands(commands, priority=True))
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


def _connection_response(success: bool, *, code: int = 200, error: Optional[str] = None, **values):
    return JSONResponse(status_code=code, content={
        "success": success, "state": comm.state.value, "port": comm.port,
        "baudrate": comm.baudrate, "simulator": comm.mock_mode,
        "firmware_name": comm.firmware_name, "error": error, **values})


@app.post("/api/printer/connect")
def connect_printer(req: Optional[ConnectRequest] = Body(default=None)):
    # Synchronous FastAPI routes execute the USB boot/handshake in its threadpool.
    # Reject a second request immediately rather than reconnect after it waited.
    if not _printer_action_lock.acquire(blocking=False):
        return _connection_response(False, code=409, error="A printer connection or print-start operation is already in progress")
    try:
        if comm.state in (PrinterState.CONNECTING, PrinterState.PRINTING, PrinterState.PAUSED, PrinterState.CANCELLING):
            return _connection_response(False, code=409, error="Cannot reconnect or reset an active printer operation")
        printer_cfg = get_settings().get("printer", {})
        use_simulator = bool(req.simulator) if req is not None and req.simulator is not None else printer_cfg.get("connection") == "simulator"
        target_port = (req.port.strip() or None) if req is not None and req.port is not None else printer_cfg.get("port")
        target_baud = req.baudrate if req is not None and req.baudrate is not None else printer_cfg.get("baudrate", 115200)
        if target_baud not in VALID_BAUDRATES:
            return _connection_response(False, code=400, error=f"Invalid baudrate: {target_baud}")
        if not use_simulator and not target_port:
            return _connection_response(False, code=400, error="No serial port selected", simulator=False, port=None)
        try:
            comm.configure(port=None if use_simulator else target_port, baudrate=target_baud, mock_mode=use_simulator)
            success = comm.connect()
        except (RuntimeError, OSError, ValueError) as exc:
            return _connection_response(False, code=503, error=str(exc))
        if not success:
            return _connection_response(False, code=503, error=comm.last_error or "Failed to connect to printer")
        patch = {"printer": {"connection": "simulator" if use_simulator else "serial", "baudrate": target_baud}}
        if not use_simulator:
            patch["printer"]["port"] = target_port
        try:
            update_settings(patch)
        except OSError as exc:
            logger.warning("Printer connected but settings could not be saved: %s", exc)
            return _connection_response(True, settings_warning=str(exc))
        return _connection_response(True)
    finally:
        _printer_action_lock.release()


@app.post("/api/printer/disconnect")
def disconnect_printer():
    if not _printer_action_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Printer connection operation is still in progress")
    try:
        comm.disconnect()
        return {"status": "disconnected", "state": comm.state.value}
    finally:
        _printer_action_lock.release()


@app.post("/api/printer/command")
async def send_raw_command(req: CommandRequest):
    if not req.command.strip() or any(ord(char) < 32 for char in req.command) or not req.command.isascii():
        raise HTTPException(status_code=400, detail="Provide one non-empty ASCII G-code command on a single line")
    command = req.command.strip()
    if not re.match(r"^[GMT]\d+(?:\.\d+)?(?:\s|[A-Z]|$)", command, re.IGNORECASE) or "*" in command:
        raise HTTPException(status_code=400, detail="Provide a G-code command without host line numbers or checksum")
    if re.match(r"^M0*110(?=\D|$)", command, re.IGNORECASE):
        raise HTTPException(status_code=400, detail="Line number resets are managed by the connection handshake")
    _queue_commands([command])
    return {"status": "queued", "command": command}


@app.post("/api/printer/jog")
async def jog_axes(req: JogRequest):
    """Append one relative jog batch; do not interleave requests or polling."""
    _require_connected(idle=True)
    if req.e is not None and req.e != 0:
        _require_hotend_for_filament()
    parts = ["G1"]
    for axis in ("x", "y", "z", "e"):
        value = getattr(req, axis)
        if value is not None:
            parts.append(f"{axis.upper()}{value}")
    if len(parts) == 1:
        raise HTTPException(status_code=400, detail="Provide at least one jog axis")
    parts.append(f"F{req.speed}")
    command = " ".join(parts)
    _queue_commands(["G91", command, "G90"], idle=True)
    return {"status": "queued", "action": "jog", "command": command}


@app.post("/api/printer/home")
async def home_axes(axes: Optional[str] = ""):
    if not re.fullmatch(r"[XYZxyz ]*", axes or ""):
        raise HTTPException(status_code=400, detail="Homing axes must contain only X, Y and Z")
    normalized = " ".join(dict.fromkeys((axes or "").upper().replace(" ", "")))
    command = f"G28 {normalized}".strip()
    _queue_commands([command], idle=True)
    return {"status": "queued", "action": "home", "command": command}


@app.post("/api/printer/temperature")
async def set_temperature(req: TemperatureRequest):
    commands = []
    if req.tool0 is not None:
        commands.append(f"M104 S{req.tool0}")
    if req.bed is not None:
        commands.append(f"M140 S{req.bed}")
    if not commands:
        raise HTTPException(status_code=400, detail="Provide a hotend or bed target")
    _queue_commands(commands)
    return {"status": "queued", "tool0": req.tool0, "bed": req.bed}


@app.post("/api/printer/pause")
async def pause_print():
    _accepted(comm.pause_print())
    return {"status": "paused", "state": comm.state.value,
            "message": "Host print stream paused; accepted firmware motion may finish"}


@app.post("/api/printer/resume")
async def resume_print():
    _accepted(comm.resume_print())
    ai_supervisor.reset_safety_halt()
    return {"status": "resumed", "state": comm.state.value}


@app.post("/api/printer/cancel")
async def cancel_print():
    _accepted(comm.cancel_print())
    ai_supervisor.reset_safety_halt()
    return {"status": "cancelling", "state": comm.state.value,
            "message": "Shutdown queued; awaiting firmware acknowledgements"}


@app.post("/api/printer/emergency_stop")
def emergency_stop():
    if comm.state not in (PrinterState.OPERATIONAL, PrinterState.PRINTING, PrinterState.PAUSED, PrinterState.CANCELLING):
        raise HTTPException(status_code=409, detail="Printer has no active connection for emergency stop")
    _accepted(comm.emergency_stop())
    return {"status": "emergency_stop_sent", "state": comm.state.value,
            "message": "M112 written; firmware reset and reconnect required"}


@app.post("/api/printer/speed")
async def set_speed_factor(req: SpeedRequest):
    return {"status": "queued", "speed_factor": _live_control(comm.set_speed_factor, req.speed)}


@app.post("/api/printer/flow")
async def set_flow_factor(req: FlowRequest):
    return {"status": "queued", "flow_factor": _live_control(comm.set_flow_factor, req.flow)}


@app.post("/api/printer/babystep")
async def babystep_z(req: BabystepRequest):
    value = _live_control(comm.set_babystep_z, req.offset)
    return {"status": "queued", "delta": req.offset, "z_offset": value}


@app.post("/api/printer/fan")
async def set_cooling_fan(req: FanRequest):
    return {"status": "queued", "fan_speed": _live_control(comm.set_fan_speed, req.fan_speed)}


@app.get("/api/printer/bed_mesh")
async def get_bed_mesh():
    return {"bed_mesh": comm.bed_mesh}


@app.post("/api/printer/bed_mesh/calibrate")
async def calibrate_bed_mesh():
    _queue_commands(["G29"], idle=True)
    return {"status": "queued", "bed_mesh": comm.bed_mesh}


@app.post("/api/printer/eeprom/save")
async def save_eeprom_settings():
    _queue_commands(["M500"], idle=True)
    return {"status": "queued", "action": "eeprom_save"}


@app.post("/api/printer/eeprom/load")
async def load_eeprom_settings():
    _queue_commands(["M501"], idle=True)
    return {"status": "queued", "action": "eeprom_load"}


@app.post("/api/printer/pid_autotune")
async def pid_autotune(req: PidAutotuneRequest):
    _queue_commands([f"M303 {'E0' if req.heater == 'hotend' else 'E-1'} S{req.target_temp} C8"], idle=True)
    return {"status": "queued", "heater": req.heater, "target": req.target_temp}


def _filament_macro(callback, temp):
    _require_connected(idle=True)
    if temp is None or not math.isfinite(temp) or temp <= 0:
        raise HTTPException(status_code=400, detail="Filament temperature must be finite and positive")
    _accepted(_live_control(callback, temp))
    return {"status": "queued", "target_temp": temp}


@app.post("/api/printer/filament/load")
async def load_filament(temp: Optional[float] = 210.0):
    return _filament_macro(comm.load_filament_macro, temp)


@app.post("/api/printer/filament/change")
async def change_filament():
    _require_connected(idle=True)
    _require_hotend_for_filament()
    _queue_commands(["M600"], idle=True)
    return {"status": "queued", "command": "M600"}


@app.post("/api/printer/filament/unload")
async def unload_filament(temp: Optional[float] = 210.0):
    return _filament_macro(comm.unload_filament_macro, temp)


# -----------------------------------------------------------------------------
# Slicer Endpoints
# -----------------------------------------------------------------------------
@app.get("/api/slicer/brands")
def get_slicer_brands():
    """Return all 55+ 3D printer brands indexed from OrcaSlicer."""
    return {"brands": orca_profiles.get_supported_brands()}


@app.get("/api/slicer/printers/{brand}")
def get_slicer_printers(brand: str):
    """Return all printer hardware profiles with bed and nozzle geometry for given brand."""
    return {"printers": orca_profiles.get_printers_for_brand(brand)}


@app.get("/api/slicer/filaments")
def get_slicer_filaments():
    """Return official OrcaSlicer filament profiles with temperature and physical specs."""
    return {"filaments": orca_profiles.get_filaments()}


@app.get("/api/slicer/processes")
async def get_slicer_processes():
    """Return layer height quality presets (0.08mm to 0.28mm)."""
    return {"processes": orca_profiles.get_process_presets()}


@app.get("/api/slicer/profiles")
async def get_slicer_profiles():
    return {"profiles": slicer_engine.get_profiles()}


@app.get("/api/slicer/bed_assets")
async def get_bed_assets(brand: Optional[str] = None, printer: Optional[str] = None,
                         bed_x: Optional[float] = None, bed_y: Optional[float] = None):
    """Resolve the exact official plate, without stretching or guessing a printer."""
    return resolve_bed_assets(orca_profiles, brand, printer, bed_x, bed_y)


@app.get("/api/slicer/bed_texture")
async def get_bed_texture(brand: Optional[str] = None, printer: Optional[str] = None,
                          bed_x: Optional[float] = None, bed_y: Optional[float] = None):
    """Serve a rebranded copy; bundled manufacturer artwork stays untouched."""
    try:
        svg = rebranded_bed_texture(orca_profiles, brand, printer, bed_x, bed_y)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(svg, media_type="image/svg+xml")


def _valid_filename(filename: Optional[str]) -> str:
    if (not filename or filename in (".", "..") or
            any(char in filename for char in ('/', '\\', ':', '\0', '<', '>', '"', '|', '?', '*')) or
            any(ord(char) < 32 for char in filename) or filename.endswith((" ", ".")) or
            re.fullmatch(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])", filename.split(".", 1)[0], re.IGNORECASE) or
            os.path.basename(filename) != filename):
        raise HTTPException(status_code=400, detail="A filename without path components is required")
    return filename


def resolve_stl_file(filename: Optional[str]) -> Optional[str]:
    """Resolve exactly the requested model; a missing file must never change models."""
    name = _valid_filename(filename)
    search_dirs = [UPLOAD_DIR, BUNDLED_MODELS_DIR]
    for base_dir in dict.fromkeys(search_dirs):
        candidate = os.path.join(base_dir, name)
        if os.path.isfile(candidate):
            return candidate
    calib_dir = os.path.join(ROOT_DIR, ".vendor", "OrcaSlicer", "resources", "calib")
    if os.path.isdir(calib_dir):
        for directory, _, files in os.walk(calib_dir):
            if name in files:
                return os.path.join(directory, name)
    return None


@app.get("/api/files/stl/{filename}")
async def get_stl_file(filename: str):
    """Serve binary STL files directly for Three.js STLLoader."""
    file_path = resolve_stl_file(filename)
    if not file_path or not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail=f"STL file not found: {filename}")
    return FileResponse(file_path, media_type="model/stl", filename=os.path.basename(file_path))


@app.get("/api/slicer/handy_models")
async def get_handy_models():
    """Return official OrcaSlicer models available on disk in uploads/."""
    official_catalog = [
        {"id": "3DBenchy.stl", "name": "3DBenchy", "desc": "Official 3D Benchy Calibration Boat", "triangles": "225k", "size": "60 x 31 x 48 mm"},
        {"id": "OrcaCube_v2.stl", "name": "OrcaCube v2", "desc": "OrcaSlicer Dimension & Tolerance Cube", "triangles": "31k", "size": "30 x 30 x 30 mm"},
        {"id": "Voron_Design_Cube_v7.stl", "name": "Voron Cube v7", "desc": "Voron Design Calibration Cube", "triangles": "3.4k", "size": "30 x 30 x 30 mm"},
        {"id": "calicat.stl", "name": "CaliCat", "desc": "Calibration Cat (Overhangs & Detail)", "triangles": "876", "size": "32 x 28 x 35 mm"},
        {"id": "Stanford_Bunny.stl", "name": "Stanford Bunny", "desc": "Organic Curvature Benchmark", "triangles": "52k", "size": "50 x 50 x 50 mm"},
        {"id": "OrcaToleranceTest.stl", "name": "Tolerance Test", "desc": "OrcaSlicer Clearance Gauge (0.1 - 0.5mm)", "triangles": "15k", "size": "60 x 60 x 12 mm"},
        {"id": "Orca_stringhell.stl", "name": "Stringing Test", "desc": "Retraction, Wipe & Oozing Torture Test", "triangles": "6.1k", "size": "45 x 20 x 40 mm"},
        {"id": "Temperature_Tower_PLA.stl", "name": "Temperature Tower", "desc": "PLA 230°C - 190°C Gradient Tower", "triangles": "Calibration", "size": "40 x 20 x 70 mm"},
    ]
    available = []
    for m in official_catalog:
        p = os.path.join(UPLOAD_DIR, m["id"])
        if os.path.exists(p) or (
            BUNDLED_MODELS_DIR != UPLOAD_DIR
            and os.path.exists(os.path.join(BUNDLED_MODELS_DIR, m["id"]))
        ):
            available.append(m)
    return {"models": available}


@app.post("/api/slicer/analyze")
def analyze_model_geometry(filename: str = "3DBenchy.stl"):
    input_path = resolve_stl_file(filename)
    if not input_path or not os.path.exists(input_path):
        raise HTTPException(status_code=404, detail=f"File not found: {filename}")
    analysis = DesignFailureAnalyzer.analyze_stl(input_path)
    return analysis


@app.post("/api/slicer/stability")
def inspect_print_stability(req: StabilityRequest):
    """Advisory analysis of the exact exported plate; never slice or print it."""
    from backend.slicer.print_stability import analyze_plate_stability
    name = _valid_filename(req.filename)
    if os.path.splitext(name)[1].lower() != ".stl":
        raise HTTPException(status_code=400, detail="Export the current plate as STL before checking geometry stability")
    path = _resolve_model_paths([name])[0]
    config = FullSlicerConfig.from_dict(req.config).to_dict()
    return analyze_plate_stability(
        path, config=config,
        object_manifest=[item.model_dump() for item in req.object_manifest] if req.object_manifest is not None else None,
        plate_id=req.plate_id, scene_revision=req.scene_revision,
    )


def _resolve_model_paths(names: List[str]) -> List[str]:
    """Resolve one or more uploaded model names to real files on disk."""
    paths: List[str] = []
    for name in names:
        if not name:
            continue
        candidate = os.path.join(UPLOAD_DIR, _valid_filename(name))
        if not os.path.isfile(candidate):
            candidate = resolve_stl_file(name)
        if not candidate or not os.path.isfile(candidate):
            raise HTTPException(status_code=404, detail=f"File not found: {name}")
        if candidate not in paths:
            paths.append(candidate)
    if not paths:
        raise HTTPException(status_code=400, detail="No model files were provided")
    return paths


def _slice_stability(input_paths, config, parsed, context):
    """Use authoritative baked geometry, or toolpaths when the engine placed it."""
    from backend.slicer.print_stability import analyze_plate_stability, analyze_gcode_stability, unavailable_report
    options = {"plate_id": context.get("plate_id"), "scene_revision": context.get("scene_revision")}
    try:
        if config.get("preserve_placement") and len(input_paths) == 1:
            return analyze_plate_stability(input_paths[0], config=config,
                object_manifest=context.get("object_manifest"), parsed_gcode=parsed, **options)
        reports = []
        if config.get("preserve_placement"):
            for path in input_paths:
                report = analyze_plate_stability(path, config=config, **options)
                for finding in report["findings"]:
                    finding["id"] = os.path.basename(path) + ":" + finding["id"]
                    finding["object_name"] = finding.get("object_name") or os.path.basename(path)
                reports.append(report)
        reports.append(analyze_gcode_stability(parsed, config=config, **options))
        result = {**reports[-1], "findings": [finding for report in reports for finding in report["findings"]],
                  "reasons": [reason for report in reports for reason in report["reasons"]]}
        result["coverage"] = {kind: any(report["coverage"][kind] for report in reports) for kind in ("geometry", "toolpath")}
        result["status"] = "error" if any(report["status"] == "error" for report in reports) else (
            "unknown" if any(report["status"] != "ready" for report in reports) else "ready")
        result["summary"] = {plural: sum(finding["severity"] == severity for finding in result["findings"])
            for plural, severity in (("errors", "error"), ("warnings", "warning"), ("infos", "info"))}
        if len(input_paths) > 1:
            hashes = [report.get("mesh_sha256") for report in reports if report.get("mesh_sha256")]
            result["mesh_sha256"] = hashlib.sha256("|".join(hashes).encode()).hexdigest() if hashes else None
        if not config.get("preserve_placement"):
            result["reasons"].append("Geometry placement was handled by the slicer; only the final toolpath was checked.")
        return result
    except Exception as exc:
        logger.warning("Print stability analysis unavailable: %s", exc)
        return unavailable_report("Print stability analysis could not complete; review the model and layer preview.", config=config, **options)


def _run_real_orca_slice(
    input_paths: List[str],
    cfg_dict: Dict[str, Any],
    plate: Optional[int],
    *,
    stability_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Slice with the bundled real OrcaSlicer CLI and parse the genuine G-code."""
    result = orca_cli_slicer.slice(
        input_paths,
        output_dir=UPLOAD_DIR,
        config=cfg_dict,
        plate=int(plate or 0),
    )
    try:
        base_name = os.path.splitext(os.path.basename(input_paths[0]))[0]
        if len(input_paths) > 1:
            base_name = "plate"
        output_gcode_name = f"{base_name}_{uuid.uuid4().hex[:12]}_orca_sliced.gcode"
        output_path = os.path.join(UPLOAD_DIR, output_gcode_name)
        shutil.copy2(result["gcode_path"], output_path)
    finally:
        shutil.rmtree(result.get("work_dir", ""), ignore_errors=True)

    parsed = parse_gcode(output_path, cfg_dict)
    stability = _slice_stability(input_paths, cfg_dict, parsed, stability_context or {})
    try:
        analysis = DesignFailureAnalyzer.analyze_stl(input_paths[0])
    except Exception as exc:  # analysis is advisory only
        logger.warning("Design analysis failed: %s", exc)
        analysis = None

    return {
        "success": True,
        "engine": result.get("engine") or "OrcaSlicer CLI",
        "filename": output_gcode_name,
        "output_path": output_path,
        "plate": int(plate or 0),
        "input_files": [os.path.basename(p) for p in input_paths],
        "slice_time_sec": result.get("elapsed_sec"),
        "machine_name": result.get("machine_name"),
        "analysis": analysis,
        "stability": stability,
        "config_applied": cfg_dict,
        **parsed,
    }


@app.post("/api/slicer/advanced_slice")
def advanced_slice_file(req: AdvancedSliceRequest):
    try:
        requested = [f for f in (req.filenames or []) if f] or ([req.filename] if req.filename else [])
        input_paths = _resolve_model_paths(requested)

        config = FullSlicerConfig.from_dict(req.config or {})
        cfg_dict = config.to_dict()

        if not orca_cli_slicer.available:
            raise HTTPException(status_code=503, detail="OrcaSlicer CLI is not available; no substitute G-code was generated")
        context = {"plate_id": req.plate_id, "scene_revision": req.scene_revision,
                   "object_manifest": [item.model_dump() for item in req.object_manifest] if req.object_manifest is not None else None}
        if any(value is not None for value in context.values()):
            return _run_real_orca_slice(input_paths, cfg_dict, req.plate, stability_context=context)
        return _run_real_orca_slice(input_paths, cfg_dict, req.plate)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"advanced_slice error: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": str(e), "detail": f"Slicing failed: {str(e)}"}
        )


@app.post("/api/slicer/export_3mf")
def export_project_3mf(req: AdvancedSliceRequest):
    """Export a real OrcaSlicer .3mf project for the current plate."""
    try:
        requested = [f for f in (req.filenames or []) if f] or ([req.filename] if req.filename else [])
        input_paths = _resolve_model_paths(requested)
        config = FullSlicerConfig.from_dict(req.config or {})
        cfg_dict = config.to_dict()
        if not orca_cli_slicer.available:
            raise HTTPException(status_code=503, detail="OrcaSlicer CLI is not available")
        out_path = orca_cli_slicer.export_3mf(
            input_paths, output_dir=UPLOAD_DIR, config=cfg_dict, sliced=req.sliced
        )
        return {
            "success": True,
            "filename": os.path.basename(out_path),
            "output_path": out_path,
            "download_url": f"/api/files/download/{os.path.basename(out_path)}",
            "sliced": req.sliced,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"export_3mf error: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": str(e), "detail": f"3MF export failed: {str(e)}"}
        )


@app.post("/api/slicer/slice")
def slice_file(req: SliceRequest):
    input_path = resolve_stl_file(req.filename)
    if not input_path or not os.path.exists(input_path):
        raise HTTPException(status_code=404, detail=f"File not found: {req.filename}")
    if not orca_cli_slicer.available:
        raise HTTPException(status_code=503, detail="OrcaSlicer CLI is not available")
    if req.profile_id not in slicer_engine.profiles:
        raise HTTPException(status_code=400, detail=f"Unknown slicing profile: {req.profile_id}")

    base_name = os.path.splitext(os.path.basename(input_path))[0]
    output_gcode_name = f"{base_name}_{req.profile_id}_{uuid.uuid4().hex[:12]}.gcode"
    output_path = os.path.join(UPLOAD_DIR, output_gcode_name)

    res = slicer_engine.slice_model(input_path, output_path, profile_id=req.profile_id)
    return res


@app.get("/api/slicer/schema")
async def get_slicer_schema():
    """Return all ~150 OrcaSlicer settings organized by category with labels, types and defaults."""
    return get_orca_schema()


@app.post("/api/slicer/launch_native_orca")
async def launch_native_orca():
    raise HTTPException(status_code=410, detail=(
        "Native OrcaSlicer GUI handoff is disabled. Use SmartPrint's Prepare, "
        "Slice, Preview, Export and Print workflow; OrcaSlicer runs only as a hidden CLI engine."))


# -----------------------------------------------------------------------------
# AI Vision & Video Streaming
# -----------------------------------------------------------------------------
@app.get("/api/ai/status")
async def get_ai_status():
    return {
        "enabled": ai_supervisor.enabled,
        "camera_source": ai_supervisor.camera_source,
        "raw_risk": round(ai_supervisor.raw_risk, 3),
        "smoothed_risk": round(ai_supervisor.smoothed_risk, 3),
        "consecutive_high_risk": ai_supervisor.consecutive_high_risk,
        "safety_pause_triggered": ai_supervisor.safety_pause_triggered,
        "detections": ai_supervisor.current_detections,
    }


@app.get("/api/ai/cameras")
def get_cameras():
    return {"cameras": ai_supervisor.get_available_cameras(), "active_camera": ai_supervisor.camera_source}


@app.post("/api/ai/camera/switch")
async def switch_camera(camera_id: int):
    if camera_id < 0:
        raise HTTPException(status_code=400, detail="camera_id must be non-negative")
    ai_supervisor.switch_camera(camera_id)
    update_settings({"camera": {"id": camera_id}})
    return {"status": "camera_switched", "active_camera": ai_supervisor.camera_source}


@app.post("/api/ai/toggle")
async def toggle_ai(enabled: bool):
    ai_supervisor.enabled = enabled
    update_settings({"ai": {"enabled": enabled}})
    return {"status": "updated", "enabled": ai_supervisor.enabled}


@app.get("/api/ai/stream")
async def video_stream(request: Request):
    """MJPEG stream with AI HUD annotations."""
    ai_supervisor.stream_clients_count = getattr(ai_supervisor, "stream_clients_count", 0) + 1

    async def frame_generator():
        last_seq = -1
        try:
            while True:
                if await request.is_disconnected():
                    break
                seq, jpeg_bytes = await asyncio.to_thread(
                    ai_supervisor.wait_for_new_frame, last_seq, 0.5
                )
                if jpeg_bytes and seq > last_seq:
                    last_seq = seq
                    yield (b"--frame\r\n"
                           b"Content-Type: image/jpeg\r\n\r\n" + jpeg_bytes + b"\r\n")
                elif not ai_supervisor.running:
                    await asyncio.sleep(0.1)
        finally:
            ai_supervisor.stream_clients_count = max(0, getattr(ai_supervisor, "stream_clients_count", 1) - 1)

    return StreamingResponse(
        frame_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame"
    )


# -----------------------------------------------------------------------------
# File Management
# -----------------------------------------------------------------------------
@app.get("/api/files")
async def list_files():
    files = []
    seen = set()
    for fname in os.listdir(UPLOAD_DIR):
        fpath = os.path.join(UPLOAD_DIR, fname)
        if os.path.isfile(fpath):
            seen.add(fname)
            files.append({
                "name": fname,
                "size": os.path.getsize(fpath),
                "modified": os.path.getmtime(fpath),
                "type": "gcode" if fname.lower().endswith((".gcode", ".gco", ".g")) else ("stl" if fname.lower().endswith(".stl") else "other"),
            })
    if BUNDLED_MODELS_DIR != UPLOAD_DIR and os.path.isdir(BUNDLED_MODELS_DIR):
        for fname in os.listdir(BUNDLED_MODELS_DIR):
            if fname in seen or not fname.lower().endswith(".stl"):
                continue
            fpath = os.path.join(BUNDLED_MODELS_DIR, fname)
            if os.path.isfile(fpath):
                seen.add(fname)
                files.append({
                    "name": fname,
                    "size": os.path.getsize(fpath),
                    "modified": os.path.getmtime(fpath),
                    "type": "stl",
                })
    return {"files": files}


@app.post("/api/files/upload")
async def upload_file(file: UploadFile = File(...)):
    name = _valid_filename(file.filename)
    content = await file.read()
    # Reimports and files with identical names remain distinct scene assets.
    stem, extension = os.path.splitext(name)
    candidate = name
    while True:
        dest_path = os.path.join(UPLOAD_DIR, candidate)
        try:
            with open(dest_path, "xb") as f:
                f.write(content)
            break
        except FileExistsError:
            candidate = f"{stem}_{uuid.uuid4().hex[:12]}{extension}"
    return {"status": "uploaded", "filename": candidate, "original_filename": name, "size": len(content)}


def _read_printable_gcode(filename: str) -> List[str]:
    name = _valid_filename(filename)
    if os.path.splitext(name)[1].lower() not in (".gcode", ".gco", ".g"):
        raise HTTPException(status_code=400, detail="Only G-code files can be printed; slice the model first")
    path = os.path.join(UPLOAD_DIR, name)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"File not found: {name}")
    try:
        with open(path, "r", encoding="utf-8-sig", errors="strict") as stream:
            text = stream.read()
    except UnicodeError as exc:
        raise HTTPException(status_code=400, detail="G-code must be valid UTF-8 text") from exc
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"Cannot read G-code file: {exc}") from exc
    if "\0" in text or any(ord(char) < 32 and char not in "\r\n\t" for char in text):
        raise HTTPException(status_code=400, detail="Binary or control characters found in G-code")
    lines = [line.split(";", 1)[0].strip() for line in text.splitlines()]
    lines = [line for line in lines if line]
    if not lines:
        raise HTTPException(status_code=400, detail="G-code file contains no printable commands")
    if any(not line.isascii() or "*" in line or
           not re.match(r"^[GMT]\d+(?:\.\d+)?(?:\s|[A-Z]|$)", line, re.IGNORECASE) or
           re.match(r"^M0*110(?=\D|$)", line, re.IGNORECASE) for line in lines):
        raise HTTPException(status_code=400, detail="File contains invalid or pre-numbered G-code commands")
    return lines


def _start_uploaded_print(filename: str):
    if not _printer_action_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="A printer connection or print-start operation is already in progress")
    try:
        _require_connected(idle=True)
        lines = _read_printable_gcode(filename)
        _accepted(comm.start_print(filename, lines))
        return {"status": "started", "filename": filename, "lines": len(lines), "state": comm.state.value}
    finally:
        _printer_action_lock.release()


@app.post("/api/files/print/{filename}")
def print_uploaded_file(filename: str):
    return _start_uploaded_print(filename)


@app.get("/api/files/download/{filename}")
def download_file(filename: str, format: Literal["native", "portable", "prusa"] = "native"):
    if format in ("portable", "prusa"):
        from urllib.parse import quote
        export_name, content, warnings = _prusa_gcode_export(filename)
        if format == "portable":
            export_name = _valid_filename(filename)
            warnings = [*warnings, _PORTABLE_VIEWER_WARNING]
        return Response(content, media_type="application/octet-stream", headers={
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(export_name, safe=""),
            "X-SmartPrint-Compatibility-Warnings": json.dumps(warnings, ensure_ascii=True),
        })
    fpath = os.path.join(UPLOAD_DIR, _valid_filename(filename))
    if not os.path.isfile(fpath):
        raise HTTPException(status_code=404, detail=f"File not found: {filename}")
    return FileResponse(
        fpath,
        media_type="application/octet-stream",
        filename=filename,
    )


def _gcode_source(filename: str):
    """Validate read-only source inspection without rewriting the uploaded file."""
    name = _valid_filename(filename)
    if os.path.splitext(name)[1].lower() not in (".gcode", ".gco", ".g"):
        raise HTTPException(status_code=400, detail="Choose a text G-code file (.gcode, .gco or .g)")
    path = os.path.join(UPLOAD_DIR, name)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"File not found: {name}")
    if os.path.getsize(path) > 128 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="G-code inspection supports files up to 128 MiB")
    try:
        with open(path, "r", encoding="utf-8-sig", errors="strict", newline="") as stream:
            text = stream.read()
    except (UnicodeError, OSError) as exc:
        raise HTTPException(status_code=400, detail="G-code must be readable UTF-8 text") from exc
    if any(ord(char) < 32 and char not in "\r\n\t" for char in text):
        raise HTTPException(status_code=400, detail="Binary or control characters found in G-code")
    return name, path, text


def _prusa_gcode_export(filename: str):
    from backend.slicer.gcode_compat import build_prusa_compatible_gcode
    name, path, _ = _gcode_source(filename)
    try:
        with open(path, "rb") as stream:
            content, warnings = build_prusa_compatible_gcode(stream.read())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return os.path.splitext(name)[0] + "_prusa_compatible.gcode", content, warnings


_PORTABLE_VIEWER_WARNING = (
    "Feature metadata targets PrusaSlicer 2.9.4. Choose Feature type to see extrusion colors. "
    "Bed artwork and colors are controlled by the receiving viewer. "
    "Use Export original G-code (raw) for OrcaSlicer feature colors."
)


@app.get("/api/files/prusa-compatibility/{filename}")
def inspect_prusa_compatibility(filename: str):
    """Validate an explicit compatibility export before starting a download."""
    name, _, warnings = _prusa_gcode_export(filename)
    return {"success": True, "filename": name, "warnings": warnings,
            "format": "prusa", "printer_commands_preserved": True}


@app.get("/api/files/export-info/{filename}")
def inspect_gcode_export(filename: str, format: Literal["portable"] = "portable"):
    """Preflight ordinary UI export; raw downloads retain their original contract."""
    _, _, warnings = _prusa_gcode_export(filename)
    return {"success": True, "filename": _valid_filename(filename), "warnings": [*warnings, _PORTABLE_VIEWER_WARNING],
            "format": format, "printer_commands_preserved": True}


@app.get("/api/files/preview/{filename}")
def preview_gcode_file(filename: str):
    """Parse a G-code file for inspection only; never enqueue printer commands."""
    name, path, text = _gcode_source(filename)
    if not any(re.match(r"^\s*(?:N\d+\s*)?[GMT]\d", line, re.IGNORECASE)
               for line in text.splitlines() if not line.lstrip().startswith(";")):
        raise HTTPException(status_code=400, detail="File contains no G-code commands")
    try:
        parsed = parse_gcode(path)
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=f"Cannot preview G-code: {exc}") from exc
    from backend.slicer.print_stability import analyze_gcode_stability, unavailable_report
    preview_config = parsed.get("preview_config", {})
    try:
        stability = analyze_gcode_stability(parsed, config=preview_config)
    except Exception as exc:
        logger.warning("Imported toolpath stability unavailable: %s", exc)
        stability = unavailable_report("Toolpath stability analysis could not complete; inspect the layers manually.", config=preview_config)
    return {"success": True, "filename": name, "engine": "G-code file",
            "config_applied": preview_config, "stability": stability, **parsed}


@app.get("/api/files/gcode/{filename}")
def get_gcode_source(filename: str, start_line: int = Query(1, ge=1), limit: int = Query(200, ge=1, le=2000)):
    """Return a bounded page of exact original source lines, including comments."""
    name, _, text = _gcode_source(filename)
    lines = text.splitlines()
    page = lines[start_line - 1:start_line - 1 + limit]
    return {"filename": name, "start_line": start_line, "end_line": start_line + len(page) - 1,
            "total_lines": len(lines), "lines": page}


# -----------------------------------------------------------------------------
# Legacy OctoPrint-compatible clients share SmartPrint's actual device state.
# -----------------------------------------------------------------------------
@app.get("/api/version")
async def octoprint_version():
    return {"server": "1.10.0", "api": "0.1", "text": "OctoPrint (SmartPrint AI Marlin)"}

@app.get("/api/settings")
async def octoprint_settings():
    return {
        "appearance": {"name": "SmartPrint AI Marlin", "color": "teal"},
        "webcam": {"webcamEnabled": True, "streamUrl": "/api/ai/stream"},
    }

@app.get("/api/connection")
async def octoprint_connection():
    discovery = await list_serial_ports()
    return {
        "current": {"state": comm.state.value, "port": comm.port,
                    "baudrate": comm.baudrate, "printerProfile": "_default",
                    "simulator": comm.mock_mode},
        "options": {"ports": [port["device"] for port in discovery["ports"]],
                    "baudrates": sorted(VALID_BAUDRATES)}}


@app.post("/api/files/local")
async def octoprint_upload(file: UploadFile = File(...), print: Optional[bool] = Form(False)):
    # Use the same exclusive-create path as native SmartPrint imports.
    uploaded = await upload_file(file)
    name = uploaded["filename"]
    if print:
        started = await asyncio.to_thread(_start_uploaded_print, name)
    else:
        started = None
    return {"done": True, "files": {"local": {"name": name, "path": name}},
            "print": started}


@app.post("/api/job")
async def octoprint_job(payload: Dict[str, Any]):
    command = payload.get("command")
    if command == "pause":
        action = payload.get("action", "pause")
        if action == "toggle":
            action = "resume" if comm.state == PrinterState.PAUSED else "pause"
        if action == "resume":
            return await resume_print()
        if action != "pause":
            raise HTTPException(status_code=400, detail="Unknown pause action")
        return await pause_print()
    if command == "resume":
        return await resume_print()
    if command == "cancel":
        return await cancel_print()
    raise HTTPException(status_code=400, detail="Unsupported job command; select a G-code file in SmartPrint to start printing")


# -----------------------------------------------------------------------------
# WebSocket Telemetry Channel
# -----------------------------------------------------------------------------
@app.websocket("/ws")
async def websocket_telemetry(ws: WebSocket):
    await ws.accept()
    last_sent_seq = max(0, comm.get_serial_stats()["last_seq"] - 100)
    try:
        while True:
            # get_serial_logs(limit=N) returns the newest N, which can skip an
            # unseen burst. Fetch the bounded ring and send its oldest delta first.
            delta = comm.get_serial_logs(since_seq=last_sent_seq, limit=0)
            if delta["last_seq"] < last_sent_seq:
                last_sent_seq = 0
                delta = comm.get_serial_logs(since_seq=0, limit=0)
            batch = delta["logs"][:200]
            next_seq = batch[-1]["seq"] if batch else last_sent_seq
            telemetry = {
                "timestamp": time.time(),
                "printer": {
                    "state": comm.state.value,
                    "simulator": comm.mock_mode,
                    "port": comm.port,
                    "baudrate": comm.baudrate,
                    "firmware_name": comm.firmware_name,
                    "temperatures": comm.temperatures,
                    "position": comm.position,
                    "speed_factor": comm.speed_factor,
                    "flow_factor": comm.flow_factor,
                    "z_offset": comm.z_offset,
                    "fan_speed": comm.fan_speed,
                    "bed_mesh": comm.bed_mesh,
                    "job": comm.job_progress,
                },
                "ai": {
                    "enabled": ai_supervisor.enabled,
                    "risk": round(ai_supervisor.smoothed_risk, 3),
                    "raw_risk": round(ai_supervisor.raw_risk, 3),
                    "halted": ai_supervisor.safety_pause_triggered,
                    "detections": ai_supervisor.current_detections,
                },
                "serial": {
                    "logs": batch,
                    "last_seq": next_seq,
                    "errors": delta["errors"],
                    "stats": delta["stats"],
                },
            }
            await ws.send_text(json.dumps(telemetry))
            last_sent_seq = next_seq
            await asyncio.sleep(0.25)  # 4 Hz telemetry streaming
    except WebSocketDisconnect:
        pass


# -----------------------------------------------------------------------------
# Static Frontend Serving
# -----------------------------------------------------------------------------
from fastapi.staticfiles import StaticFiles

DIST_DIR = os.path.join(ROOT_DIR, "frontend", "dist")
if os.path.exists(DIST_DIR):
    app.mount("/", StaticFiles(directory=DIST_DIR, html=True), name="frontend")

