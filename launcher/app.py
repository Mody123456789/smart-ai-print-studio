"""
SmartPrint AI Controller - Unified Native Desktop Application Launcher
Boots FastAPI backend server on a dedicated thread and wraps the modern
UI inside a high-performance native PyWebView desktop window.
Handles clean shutdown of all background threads on window exit.
"""
import os
import sys
import time
import socket
import inspect
import threading
import logging
from logging.handlers import RotatingFileHandler
import urllib.request
import urllib.error

# Ensure root directory is in sys.path
if getattr(sys, "frozen", False):
    ROOT_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
else:
    ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

def _configure_logging() -> None:
    """Configure root logging safely for both console and windowed frozen builds."""
    handlers: list[logging.Handler] = []
    if getattr(sys, "frozen", False):
        candidates = []
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.append(os.path.join(local_app_data, "SmartPrintAI", "smartprint.log"))
        candidates.append(os.path.join(os.path.expanduser("~"), ".smartprint_ai", "smartprint.log"))
        for log_path in candidates:
            try:
                os.makedirs(os.path.dirname(log_path), exist_ok=True)
                handlers.append(logging.FileHandler(log_path, encoding="utf-8"))
                break
            except OSError:
                continue
    if sys.stderr is not None:
        handlers.append(logging.StreamHandler(sys.stderr))
    if not handlers:
        handlers.append(logging.NullHandler())
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=handlers,
        force=True,
    )


_configure_logging()
logger = logging.getLogger("launcher")

import uvicorn
import webview
from backend.api.server import app, comm, ai_supervisor
from backend.config.app_settings import get_settings


def find_free_port(default_port: int = 8000) -> int:
    """Find an available TCP port for the local server."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", default_port))
            return default_port
        except OSError:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]


class DesktopServerThread(threading.Thread):
    """Runs Uvicorn in background thread."""

    def __init__(self, host: str, port: int):
        super().__init__(daemon=True)
        self.host = host
        self.port = port
        self.server = None

    def run(self):
        if sys.platform == "win32":
            import asyncio
            asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
        config = uvicorn.Config(
            app=app,
            host=self.host,
            port=self.port,
            loop="asyncio:SelectorEventLoop" if sys.platform == "win32" else "auto",
            log_config=None,
            log_level="warning",
            access_log=False,
        )
        self.server = uvicorn.Server(config)
        self.server.run()

    def stop(self):
        if self.server:
            self.server.should_exit = True


def wait_for_server(url: str, timeout: float = 8.0) -> bool:
    """Poll health check endpoint until active."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/status", timeout=1.0) as response:
                if response.status == 200:
                    return True
        except (urllib.error.URLError, ConnectionRefusedError, OSError):
            time.sleep(0.1)
    return False


def _resolve_icon_path():
    """Locate desktop application icon if bundled or present in assets/branding."""
    for name in ("logo.ico", "logo.png"):
        candidate = os.path.join(ROOT_DIR, "assets", "branding", name)
        if os.path.exists(candidate):
            return candidate
    return None


def _configure_serial_logging() -> None:
    """Keep the wire history outside the UI ring buffer, with bounded disk use."""
    wire_logger = logging.getLogger("serial_wire")
    wire_logger.setLevel(logging.INFO)
    wire_logger.propagate = False
    if any(isinstance(handler, RotatingFileHandler) for handler in wire_logger.handlers):
        return
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), ".local", "share")
    try:
        directory = os.path.join(base, "SmartPrintAI")
        os.makedirs(directory, exist_ok=True)
        handler = RotatingFileHandler(os.path.join(directory, "serial.log"),
                                      maxBytes=8 * 1024 * 1024, backupCount=3,
                                      encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(message)s"))
        wire_logger.addHandler(handler)
    except OSError as error:
        logger.warning("Could not persist serial diagnostics: %s", error)


def _auto_connect_printer(settings: dict) -> None:
    """Only auto-open a saved USB device that is currently enumerated.

    Older settings may contain an unrelated PCI/Bluetooth COM port accepted by
    the former port-open-only connection check. Manual selection stays available.
    """
    printer = settings.get("printer", {})
    if not settings.get("setup_completed") or not printer.get("auto_connect", True):
        return
    mode = printer.get("connection", "serial")
    baud = printer.get("baudrate", 115200)
    if mode == "simulator":
        comm.configure(port=None, baudrate=baud, mock_mode=True)
        comm.connect()
        return
    port = printer.get("port")
    if mode != "serial" or not port:
        return
    try:
        from serial.tools.list_ports import comports
        device = next((item for item in comports() if item.device.casefold() == port.casefold()), None)
        if device is None or "USB" not in (device.hwid or "").upper():
            description = device.description if device else "not currently present"
            message = f"Automatic USB connection skipped for {port} ({description}). Select the printer port in Connect."
            logger.warning(message)
            comm._record_log("WARN", message, level="warning")
            return
    except Exception as error:
        logger.warning("USB port discovery failed; select the port manually: %s", error)
        return
    comm.configure(port=port, baudrate=baud, mock_mode=False)
    comm.connect()


def main():
    _configure_serial_logging()
    port = find_free_port(8000)
    host = "127.0.0.1"
    server_url = f"http://{host}:{port}"
    
    logger.info(f"Starting SmartPrint AI Controller on {server_url}...")
    server_thread = DesktopServerThread(host, port)
    server_thread.start()

    if not wait_for_server(server_url):
        logger.error("Failed to start backend server within timeout.")
        sys.exit(1)

    logger.info("Backend online.")

    # Auto-connect only when setup is completed and auto_connect is enabled
    settings = get_settings()
    _auto_connect_printer(settings)

    ai_supervisor.camera_source = settings.get("camera", {}).get("id", 0)
    ai_supervisor.enabled = bool(settings.get("ai", {}).get("enabled", True))
    ai_supervisor.start()

    def on_closed():
        logger.info("Window closed. Cleaning up hardware and background processes...")
        try:
            ai_supervisor.stop()
            comm.disconnect()
            server_thread.stop()
        except Exception as e:
            logger.error(f"Cleanup error: {e}")

    if "--server" in sys.argv or os.environ.get("HEADLESS_SERVER"):
        logger.info("Running in dedicated background server mode.")
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            on_closed()
        return

    # SmartPrint's own interface is the application. Orca runs headlessly only
    # when the backend slices or exports a project.
    icon_path = _resolve_icon_path()
    window_kwargs = {
        "title": "Smart AI Print Studio",
        "url": server_url,
        "width": 1280,
        "height": 820,
        "min_size": (1024, 700),
        "background_color": "#161616",
    }
    if icon_path and "icon" in inspect.signature(webview.create_window).parameters:
        window_kwargs["icon"] = icon_path
    window = webview.create_window(**window_kwargs)

    try:
        # WebView2 otherwise cancels anchor downloads, including exported G-code.
        webview.settings["ALLOW_DOWNLOADS"] = True
        window.events.closed += on_closed
        start_kwargs = {"debug": False}
        if icon_path and "icon" in inspect.signature(webview.start).parameters:
            start_kwargs["icon"] = icon_path
        webview.start(**start_kwargs)
        sys.exit(0)
    except Exception as e:
        logger.exception("Desktop window failed: %s", e)
        on_closed()
        sys.exit(1)


if __name__ == "__main__":
    main()
