"""Default desktop routing and logging, with all hardware and GUI objects stubbed."""
import importlib.util
import json
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
import subprocess
import sys
import types
from unittest.mock import Mock

import pytest


ROOT = Path(__file__).resolve().parents[1]


class ClosedEvent:
    def __init__(self):
        self.callbacks = []

    def __iadd__(self, callback):
        self.callbacks.append(callback)
        return self

    def fire(self):
        for callback in self.callbacks:
            callback()


@pytest.fixture
def desktop(monkeypatch, tmp_path):
    """Import the launcher without creating backend hardware or modifying log handlers."""
    backend = types.ModuleType('backend.api.server')
    backend.app, backend.comm, backend.ai_supervisor = object(), Mock(), Mock()
    view = types.ModuleType('webview')
    event = ClosedEvent()
    window = types.SimpleNamespace(events=types.SimpleNamespace(closed=event))
    view.create_window = Mock(return_value=window)
    view.start = Mock(side_effect=lambda **_kwargs: event.fire())
    view.settings = {}
    monkeypatch.setitem(sys.modules, 'backend.api.server', backend)
    monkeypatch.setitem(sys.modules, 'webview', view)
    monkeypatch.setattr(logging, 'basicConfig', Mock())
    spec = importlib.util.spec_from_file_location('_smartprint_desktop_test', ROOT / 'launcher/app.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.find_free_port = Mock(return_value=18274)
    module.wait_for_server = Mock(return_value=True)
    module.DesktopServerThread = Mock(return_value=Mock())
    module.get_settings = Mock(return_value={
        'setup_completed': True, 'tutorial_completed': True,
        'printer': {'connection': 'serial', 'port': 'COM_MUST_NOT_OPEN', 'baudrate': 250000, 'auto_connect': False},
        'camera': {'id': 0}, 'ai': {'enabled': False},
    })
    monkeypatch.setattr(sys, 'argv', ['SmartPrintStudio.exe'])
    monkeypatch.delenv('HEADLESS_SERVER', raising=False)
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path))
    monkeypatch.setattr(subprocess, 'Popen', Mock(side_effect=AssertionError('Default desktop must not launch native Orca')))
    wire = logging.getLogger('serial_wire')
    previous_handlers, previous_level, previous_propagate = list(wire.handlers), wire.level, wire.propagate
    wire.handlers = []
    try:
        yield module
    finally:
        for handler in wire.handlers:
            handler.close()
        wire.handlers = previous_handlers
        wire.setLevel(previous_level)
        wire.propagate = previous_propagate


def test_default_executable_opens_own_webview_and_cleans_up(desktop):
    with pytest.raises(SystemExit) as exited:
        desktop.main()
    assert exited.value.code == 0
    kwargs = desktop.webview.create_window.call_args.kwargs
    assert kwargs['title'] == 'Smart AI Print Studio'
    assert kwargs['url'] == 'http://127.0.0.1:18274'
    assert '?mode=device' not in kwargs['url']
    assert kwargs['width'] >= 1024 and kwargs['height'] >= 700
    desktop.webview.start.assert_called_once()
    assert desktop.webview.start.call_args.kwargs['debug'] is False
    assert desktop.webview.settings.get('ALLOW_DOWNLOADS') is True
    subprocess.Popen.assert_not_called()
    desktop.comm.configure.assert_not_called()
    desktop.comm.connect.assert_not_called()
    assert desktop.ai_supervisor.enabled is False
    desktop.ai_supervisor.stop.assert_called_once()
    desktop.comm.disconnect.assert_called_once()
    desktop.DesktopServerThread.return_value.stop.assert_called_once()


def test_failed_server_start_never_opens_gui_or_hardware(desktop):
    desktop.wait_for_server.return_value = False
    with pytest.raises(SystemExit) as exited:
        desktop.main()
    assert exited.value.code == 1
    desktop.webview.create_window.assert_not_called()
    desktop.webview.start.assert_not_called()
    desktop.comm.connect.assert_not_called()
    desktop.ai_supervisor.start.assert_not_called()


@pytest.mark.parametrize("hwid", ["PCI\\VEN_8086&DEV_A363", "BTHENUM\\Bluetooth"])
def test_saved_nonusb_port_never_auto_opens(desktop, monkeypatch, hwid):
    monkeypatch.setattr('serial.tools.list_ports.comports', lambda: [
        types.SimpleNamespace(device='COM3', description='Unrelated system port', hwid=hwid)])
    desktop._auto_connect_printer({'setup_completed': True, 'printer': {
        'connection': 'serial', 'auto_connect': True, 'port': 'COM3', 'baudrate': 115200}})
    desktop.comm.configure.assert_not_called()
    desktop.comm.connect.assert_not_called()
    assert 'Select the printer port' in desktop.comm._record_log.call_args.args[1]


def test_saved_present_usb_port_uses_firmware_handshake(desktop, monkeypatch):
    monkeypatch.setattr('serial.tools.list_ports.comports', lambda: [
        types.SimpleNamespace(device='COM7', description='USB-SERIAL CH340', hwid='USB VID:PID=1A86:7523')])
    desktop._auto_connect_printer({'setup_completed': True, 'printer': {
        'connection': 'serial', 'auto_connect': True, 'port': 'COM7', 'baudrate': 250000}})
    desktop.comm.configure.assert_called_once_with(port='COM7', baudrate=250000, mock_mode=False)
    desktop.comm.connect.assert_called_once()


def test_gui_start_failure_reports_failure_and_cleans_up(desktop):
    desktop.webview.start.side_effect = RuntimeError('WebView2 startup failed')
    with pytest.raises(SystemExit) as exited:
        desktop.main()
    assert exited.value.code == 1
    desktop.ai_supervisor.stop.assert_called_once()
    desktop.comm.disconnect.assert_called_once()
    desktop.DesktopServerThread.return_value.stop.assert_called_once()
    desktop.comm.connect.assert_not_called()
    subprocess.Popen.assert_not_called()


def test_windowed_frozen_launcher_writes_persistent_log_without_console(desktop, monkeypatch, tmp_path):
    monkeypatch.setattr(sys, 'frozen', True, raising=False)
    monkeypatch.setattr(sys, 'stderr', None)
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path))
    desktop._configure_logging()
    handlers = desktop.logging.basicConfig.call_args.kwargs['handlers']
    file_handlers = [handler for handler in handlers if isinstance(handler, logging.FileHandler)]
    assert file_handlers, 'A windowed executable needs a persistent diagnostic log'
    expected = tmp_path / 'SmartPrintAI/smartprint.log'
    try:
        assert any(Path(handler.baseFilename) == expected for handler in file_handlers)
        record = logging.LogRecord('launcher', logging.INFO, __file__, 1, 'desktop logging proof', (), None)
        for handler in file_handlers:
            handler.emit(record)
            handler.flush()
        assert 'desktop logging proof' in expected.read_text(encoding='utf-8')
    finally:
        for handler in handlers:
            handler.close()


def test_wire_json_survives_ui_clear_and_rotates_with_bounded_backups(desktop, tmp_path):
    from backend.comm.marlin_comm import MarlinCommunicator

    desktop._configure_serial_logging()
    desktop._configure_serial_logging()
    wire = logging.getLogger('serial_wire')
    handlers = [handler for handler in wire.handlers if isinstance(handler, RotatingFileHandler)]
    assert len(handlers) == 1, 'Repeated launcher setup must not duplicate every serial event'
    handler = handlers[0]
    assert wire.propagate is False
    assert handler.maxBytes == 8 * 1024 * 1024 and handler.backupCount == 3
    comm = MarlinCommunicator(mock_mode=True)
    entries = [
        comm._record_log('TX', 'N1 M115*39', line_number=1, gcode='M115'),
        comm._record_log('RX', 'FIRMWARE_NAME:Marlin', gcode='M115', response_time_ms=12.5),
        comm._record_log('ERR', 'Scripted serial read error', level='error', error_code='SERIAL_READ_ERROR'),
    ]
    handler.flush()
    path = tmp_path / 'SmartPrintAI/serial.log'
    assert [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines()] == entries
    comm.clear_serial_logs()
    assert comm.get_serial_logs()['logs'] == []
    assert len(path.read_text(encoding='utf-8').splitlines()) == 3
    # Exercise actual size-triggered rotation without writing tens of megabytes in a unit test.
    handler.maxBytes = 600
    for index in range(10):
        last = comm._record_log('RX', f'Scripted record {index}: ' + 'x' * 350)
    handler.flush()
    files = list(path.parent.glob('serial.log*'))
    assert {file.name for file in files} == {'serial.log', 'serial.log.1', 'serial.log.2', 'serial.log.3'}
    records = [json.loads(line) for file in files for line in file.read_text(encoding='utf-8').splitlines()]
    assert records and max(item['seq'] for item in records) == last['seq']
    assert json.loads(path.read_text(encoding='utf-8').splitlines()[-1]) == last
