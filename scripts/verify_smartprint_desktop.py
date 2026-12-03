"""Verify the actual SmartPrint desktop WebView, bundled slicing, and safe offline controls.

Default: launches dist/SmartPrintStudio/SmartPrintStudio.exe without flags.
--source: launches launcher/app.py with the current Python interpreter.
Requires Windows, WebView2, Playwright and psutil. No printer is connected by this check.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
from email.message import Message
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

import psutil
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
TITLE = 'Smart AI Print Studio'


def tiny_cube() -> bytes:
    """A genuine closed 8 x 8 x 1.2 mm mesh, not stand-in slicing output."""
    vertices = [(x * 8.0, y * 8.0, z * 1.2) for x, y, z in
                [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
                 (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)]]
    faces = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7),
             (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5),
             (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    triangles = [struct.pack('<12fH', 0, 0, 0, *(v for i in face for v in vertices[i]), 0)
                 for face in faces]
    return b'SmartPrint desktop proof mesh'.ljust(80, b'\0') + struct.pack('<I', len(faces)) + b''.join(triangles)


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def request(base: str, path: str, payload=None, *, expected_status=200):
    body = json.dumps(payload).encode('utf-8') if payload is not None else None
    req = urllib.request.Request(base + path, data=body, headers={'Content-Type': 'application/json'})
    try:
        response = urllib.request.urlopen(req, timeout=180)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        raw = response.read()
        assert response.status == expected_status, (path, response.status, raw[:1000])
        return json.loads(raw) if 'json' in response.headers.get('Content-Type', '') else raw


def export_response(base: str, filename: str, mode: str) -> tuple[bytes, str]:
    """Read the exact API bytes and the filename used by the native Save dialog."""
    path = '/api/files/download/' + urllib.parse.quote(filename, safe='') + '?format=' + mode
    with urllib.request.urlopen(base + path, timeout=180) as response:
        content = response.read()
        disposition = Message()
        disposition['Content-Disposition'] = response.headers.get('Content-Disposition', '')
        selected = urllib.parse.unquote(disposition.get_filename() or '')
        assert response.status == 200 and selected == filename, (path, response.status, selected, filename)
        return content, selected


def verify_bundled_catalog(base: str, bundle_root: Path) -> dict:
    """The standalone app must not obtain printer definitions or bed art from an installed Orca."""
    import hashlib
    from xml.etree import ElementTree as ET

    brands = request(base, '/api/slicer/brands')['brands']
    assert len(brands) > 20, f'Bundled manufacturer catalog missing: {brands}'
    profiles, assets = {}, {}
    expected = {
        'Prusa': ('Prusa MK3S 0.4 nozzle', (250.0, 210.0, 210.0)),
        'Creality': ('Creality Ender-3 V2 0.4 nozzle', (220.0, 220.0, 250.0)),
    }
    for brand, (name, volume) in expected.items():
        assert brand in brands, (brand, brands)
        printers = request(base, '/api/slicer/printers/' + urllib.parse.quote(brand, safe=''))['printers']
        assert printers, f'{brand} catalog is empty'
        for printer in printers:
            if printer.get('file_path'):
                path = Path(printer['file_path']).resolve()
                assert path.is_relative_to(bundle_root.resolve()) and path.is_file(), printer
        selected = next((printer for printer in printers if printer['name'] == name), None)
        assert selected and selected.get('file_path'), f'Missing genuine bundled profile: {name}'
        assert tuple(float(selected[key]) for key in ('bed_x', 'bed_y', 'bed_z')) == volume, selected
        profiles[brand] = {'count': len(printers), 'selected': selected}
        bed = request(base, '/api/slicer/bed_assets?' + urllib.parse.urlencode({
            'brand': brand, 'printer': name, 'bed_x': volume[0], 'bed_y': volume[1]}))
        assert bed['available'] is True and bed['source'] == 'orca', bed
        assert bed['profile_name'] == name and bed['bed_size'] == list(volume[:2]), bed
        assert bed['model_offset_xy'] == [volume[0] / 2, volume[1] / 2], bed
        assert abs(bed['model_offset_z'] + .45) < 1e-8, bed
        profile_path = Path(selected['file_path']).resolve()
        brand_directory = next((parent for parent in profile_path.parents if
                                parent.name == brand and (parent / 'machine').is_dir()), None)
        assert brand_directory, ('Missing bundled vendor directory', selected)
        profile_root = brand_directory.parent
        files = {}
        original_svg = None
        for key in ('model_url', 'original_texture_url'):
            url = bed[key]
            assert url.startswith('/orca-profiles/'), bed
            content = request(base, url)
            assert isinstance(content, bytes) and content, (url, 'empty or invalid asset')
            relative = urllib.parse.unquote(urllib.parse.urlsplit(url).path.removeprefix('/orca-profiles/'))
            bundled_asset = (profile_root / relative).resolve()
            assert bundled_asset.is_relative_to(bundle_root.resolve()) and bundled_asset.is_file(), url
            assert content == bundled_asset.read_bytes(), (url, 'served asset differs from bundled original')
            if key == 'original_texture_url':
                assert b'<svg' in content, (url, 'expected actual SVG bed texture')
                original_svg = ET.fromstring(content)
            else:
                binary_stl = len(content) >= 84 and len(content) == 84 + 50 * struct.unpack_from('<I', content, 80)[0]
                assert binary_stl or content.lstrip().startswith(b'solid '), (url, 'expected actual STL bed geometry')
            files[key] = {'url': url, 'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest(),
                          'bundled_path': str(bundled_asset)}
        texture_url = bed['texture_url']
        assert texture_url.startswith('/api/slicer/bed_texture?'), bed
        branded = request(base, texture_url)
        assert isinstance(branded, bytes) and b'SmartPrint' in branded, (texture_url, 'missing app branding')
        branded_svg = ET.fromstring(branded)
        assert original_svg is not None and branded_svg.attrib['viewBox'] == original_svg.attrib['viewBox'], bed
        ns = {'s': 'http://www.w3.org/2000/svg'}
        assert branded_svg.find("s:g[@id='smartprint-brand']", ns) is not None, texture_url
        # Any non-branding border in the bundled artwork must survive replacement.
        for rect in original_svg.findall('s:rect', ns):
            assert rect.attrib in [item.attrib for item in branded_svg.findall('s:rect', ns)], texture_url
        files['texture_url'] = {'url': texture_url, 'bytes': len(branded),
                                'sha256': hashlib.sha256(branded).hexdigest(), 'branding': 'SmartPrint'}
        assets[brand] = files
    if 'BBL' in brands:
        bbl = request(base, '/api/slicer/bed_assets?' + urllib.parse.urlencode({
            'brand': 'BBL', 'printer': 'Bambu Lab X1 Carbon 0.4 nozzle', 'bed_x': 256, 'bed_y': 256}))
        assert bbl['available'] is True and bbl['source'] == 'orca' and bbl['bed_size'] == [256, 256], bbl
        assert bbl['model_offset_xy'] == [0, 0] and bbl['model_url'].endswith('/bbl-3dp-X1.stl'), bbl
        content = request(base, bbl['model_url'])
        native_path = (profile_root / urllib.parse.unquote(bbl['model_url'].removeprefix('/orca-profiles/'))).resolve()
        assert native_path.is_relative_to(bundle_root.resolve()) and native_path.is_file(), bbl
        assert isinstance(content, bytes) and content == native_path.read_bytes(), bbl
        assets['BBL_origin'] = {'model_url': bbl['model_url'], 'model_offset_xy': bbl['model_offset_xy'],
                               'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest()}
    return {'brand_count': len(brands), 'profiles': profiles, 'bed_assets': assets}


def windows_for(pids: set[int]) -> list[dict]:
    """Inspect visible native windows belonging to the launched process tree only."""
    user = ctypes.WinDLL('user32', use_last_error=True)
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.IsWindowVisible.argtypes = [wintypes.HWND]
    user.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    result = []

    @callback_type
    def visit(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in pids and user.IsWindowVisible(hwnd):
            title = ctypes.create_unicode_buffer(1024)
            class_name = ctypes.create_unicode_buffer(256)
            user.GetWindowTextW(hwnd, title, len(title))
            user.GetClassNameW(hwnd, class_name, len(class_name))
            result.append({'pid': pid.value, 'title': title.value, 'class_name': class_name.value, 'hwnd': int(hwnd)})
        return True

    user.EnumWindows(visit, 0)
    return result


class NativeSaveCompletion:
    """Complete only the expected Save dialog inside this isolated test app's process tree."""
    def __init__(self, pid: int, filename: str, destination: Path):
        self.pid, self.filename, self.destination = pid, filename, destination
        self.destination.parent.mkdir(parents=True, exist_ok=True)
        assert not self.destination.exists(), 'Native export test must never overwrite an existing file'
        self.finished = threading.Event()
        self.stopped = threading.Event()
        self.error = None
        self.proof = None
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            user = ctypes.WinDLL('user32', use_last_error=True)
            callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
            user.EnumChildWindows.argtypes = [wintypes.HWND, callback_type, wintypes.LPARAM]
            user.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
            user.GetDlgCtrlID.argtypes = [wintypes.HWND]
            user.GetDlgItem.argtypes = [wintypes.HWND, ctypes.c_int]
            user.GetDlgItem.restype = wintypes.HWND
            user.IsWindowVisible.argtypes = [wintypes.HWND]
            user.IsWindowEnabled.argtypes = [wintypes.HWND]
            user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
            user.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                                               wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
            user.SendMessageTimeoutW.restype = wintypes.LPARAM
            user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]

            def message(hwnd, number, wparam=0, lparam=0):
                result = ctypes.c_size_t()
                assert user.SendMessageTimeoutW(hwnd, number, wparam, lparam, 2, 2000, ctypes.byref(result)), 'Owned dialog stopped responding'
                return result.value

            def edit_text(hwnd):
                text = ctypes.create_unicode_buffer(4096)
                message(hwnd, 0x000D, len(text), ctypes.addressof(text))  # WM_GETTEXT
                return text.value

            deadline = time.monotonic() + 30
            seen = []
            while not self.stopped.is_set() and time.monotonic() < deadline:
                parent = psutil.Process(self.pid)
                pids = {self.pid, *(item.pid for item in parent.children(recursive=True))}
                dialogs = [window for window in windows_for(pids) if window['class_name'] == '#32770']
                for dialog in dialogs:
                    children = []

                    @callback_type
                    def visit(hwnd, _):
                        class_name = ctypes.create_unicode_buffer(256)
                        user.GetClassNameW(hwnd, class_name, len(class_name))
                        if class_name.value == 'Edit' and user.IsWindowVisible(hwnd) and user.IsWindowEnabled(hwnd):
                            children.append({'hwnd': int(hwnd), 'id': user.GetDlgCtrlID(hwnd), 'text': edit_text(hwnd)})
                        return True

                    user.EnumChildWindows(dialog['hwnd'], visit, 0)
                    seen = [{'dialog_title': dialog['title'], 'edits': children}]
                    matching = [child for child in children if child['text'] == self.filename]
                    if len(matching) != 1:
                        continue
                    # Revalidate process ownership immediately before every mutation.
                    owner = wintypes.DWORD()
                    user.GetWindowThreadProcessId(dialog['hwnd'], ctypes.byref(owner))
                    assert owner.value in pids, 'Save dialog ownership changed'
                    save_button = user.GetDlgItem(dialog['hwnd'], 1)  # IDOK, owned by this dialog
                    assert save_button and user.IsWindowEnabled(save_button), 'Owned Save button is unavailable'
                    edit = matching[0]['hwnd']
                    user.GetWindowThreadProcessId(edit, ctypes.byref(owner))
                    assert owner.value in pids, 'Filename control ownership changed'
                    value = ctypes.create_unicode_buffer(str(self.destination))
                    message(edit, 0x000C, 0, ctypes.addressof(value))  # WM_SETTEXT
                    assert edit_text(edit) == str(self.destination), 'Native filename was not set correctly'
                    user.GetWindowThreadProcessId(dialog['hwnd'], ctypes.byref(owner))
                    assert owner.value in pids, 'Save dialog ownership changed before confirmation'
                    assert user.PostMessageW(dialog['hwnd'], 0x0111, 1, int(save_button)), 'Could not confirm owned Save dialog'  # WM_COMMAND / IDOK
                    self.proof = {'dialog_pid': owner.value, 'dialog_title': dialog['title'],
                                  'expected_filename': self.filename, 'filename_control_id': matching[0]['id'],
                                  'completed_with': 'owned WM_SETTEXT and WM_COMMAND IDOK'}
                    self.finished.set()
                    return
                self.stopped.wait(.05)
            raise AssertionError(f'Expected owned native G-code Save dialog did not appear: {seen}')
        except Exception as exc:
            self.error = str(exc)
            self.finished.set()

    def start(self):
        self.thread.start()

    def wait(self):
        assert self.finished.wait(35), 'Timed out completing owned native Save dialog'
        assert not self.error, self.error
        assert self.proof, 'Native Save dialog completion was not observed'
        return self.proof

    def stop(self):
        self.stopped.set()
        self.thread.join(timeout=5)


class DesktopObservation:
    """Watch descendants while slicing so a transient native GUI cannot go unnoticed."""
    def __init__(self, pid: int):
        self.pid = pid
        self.processes: dict[int, dict] = {}
        self.windows: dict[tuple[int, str], dict] = {}
        self.errors: list[str] = []
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self.stopped.is_set():
            try:
                parent = psutil.Process(self.pid)
                descendants = [parent, *parent.children(recursive=True)]
                pids = set()
                for process in descendants:
                    pids.add(process.pid)
                    try:
                        self.processes[process.pid] = {
                            'pid': process.pid, 'name': process.name(), 'exe': process.exe(),
                            'command': process.cmdline(),
                        }
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        continue
                for window in windows_for(pids):
                    self.windows[(window['pid'], window['title'])] = window
            except psutil.NoSuchProcess:
                return
            except Exception as exc:
                self.errors.append(str(exc))
                return
            self.stopped.wait(.04)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stopped.set()
        self.thread.join(timeout=5)

    def assert_own_window(self):
        assert not self.errors, self.errors
        assert any(TITLE in window['title'] for window in list(self.windows.values())), 'Own native window was not observed'
        bad = [window for window in list(self.windows.values()) if
               'orca' in window['title'].lower() or
               'orca' in self.processes.get(window['pid'], {}).get('name', '').lower()]
        assert not bad, f'Unexpected visible Orca windows: {bad}'


def wait_for_desktop(process, logs: list[Path], debug_port: int, timeout=120) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        assert process.poll() is None, f'Desktop exited before ready: {process.returncode}'
        for log in logs:
            if not log.exists():
                continue
            text = log.read_text(encoding='utf-8', errors='replace')
            match = re.search(r'Starting SmartPrint AI Controller on (http://127\.0\.0\.1:\d+)', text)
            if match:
                base = match.group(1)
                try:
                    status = request(base, '/api/status')
                    request(f'http://127.0.0.1:{debug_port}', '/json/version')
                    assert status['status'] == 'online'
                    return base
                except (OSError, ValueError):
                    pass
        time.sleep(.2)
    raise AssertionError('Desktop server or WebView2 debugging endpoint did not become ready; inspect desktop logs')


def terminate_tree(process):
    try:
        own_process = psutil.Process(process.pid)
        owned = [*own_process.children(recursive=True), own_process]
    except psutil.NoSuchProcess:
        owned = []
    if process.poll() is None:
        subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], capture_output=True, check=False)
        try:
            process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)
    # WebView2 children may outlive their parent briefly and still hold profile DBs.
    _, alive = psutil.wait_procs(owned, timeout=10)
    for child in alive:
        try:
            child.kill()
        except psutil.NoSuchProcess:
            pass
    _, survivors = psutil.wait_procs(alive, timeout=10)
    assert not survivors, f'Owned desktop processes failed to stop: {[item.pid for item in survivors]}'


@contextmanager
def isolated_workspace(report):
    workspace = tempfile.TemporaryDirectory(prefix='smartprint_own_desktop_')
    path = Path(workspace.name)
    try:
        yield path
    finally:
        # All owned processes are stopped by verify's inner finally before this runs.
        # Retrying a WebView2 DB handle release must never replace an earlier assertion.
        original_error = sys.exception()
        for attempt in range(8):
            try:
                assert path.resolve().parent == Path(tempfile.gettempdir()).resolve()
                assert path.name.startswith('smartprint_own_desktop_') and not path.is_symlink()
                workspace.cleanup()
                break
            except OSError as error:
                if attempt == 7:
                    report['temporary_cleanup_leftover'] = str(path)
                    print(f'Owned processes stopped; temporary WebView2 files still locked: {path}', file=sys.stderr)
                    if original_error is not None:
                        original_error.add_note(f'Isolated temporary cleanup also failed: {error}')
                else:
                    time.sleep(.25)


def verify(*, source=False, evidence: Path, executable: Path | None = None):
    assert sys.platform == 'win32', 'This check verifies the Windows desktop and WebView2 runtime'
    exe = (executable or ROOT / 'dist/SmartPrintStudio/SmartPrintStudio.exe').resolve()
    assert source or exe.is_file(), f'Missing rebuilt executable: {exe}'
    evidence.mkdir(parents=True, exist_ok=True)
    report = {'mode': 'source' if source else 'packaged executable', 'printer_connected': False,
              'executable': None if source else str(exe)}
    with isolated_workspace(report) as temp:
        settings = temp / 'settings.json'
        settings.write_text(json.dumps({
            'setup_completed': True, 'tutorial_completed': True,
            'printer': {'connection': 'serial', 'port': None, 'baudrate': 115200, 'auto_connect': False},
            'camera': {'id': 0}, 'ai': {'enabled': False},
        }), encoding='utf-8')
        debug_port = free_port()
        env = os.environ.copy()
        for key in ('SMARTPRINT_ORCA_EXE', 'HEADLESS_SERVER', 'SMARTPRINT_DEVICE_URL', 'SMARTPRINT_DEVICE_PLUGIN'):
            env.pop(key, None)
        env.update(LOCALAPPDATA=str(temp / 'local'), APPDATA=str(temp / 'roaming'),
                   SMARTPRINT_SETTINGS_PATH=str(settings), SMARTPRINT_UPLOAD_DIR=str(temp / 'uploads'),
                   WEBVIEW2_USER_DATA_FOLDER=str(temp / 'webview2'),
                   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={debug_port} --remote-allow-origins=*')
        command = [sys.executable, str(ROOT / 'launcher/app.py')] if source else [str(exe)]
        report['launch_command'] = command
        console = temp / 'console.log'
        app_log = temp / 'local/SmartPrintAI/smartprint.log'
        observer = None
        with console.open('w', encoding='utf-8') as capture:
            process = subprocess.Popen(command, cwd=ROOT if source else exe.parent, env=env,
                                       stdout=capture, stderr=subprocess.STDOUT)
            try:
                observer = DesktopObservation(process.pid)
                observer.start()
                base = wait_for_desktop(process, [app_log, console], debug_port)
                report['base_url'] = base
                status = request(base, '/api/status')
                assert status['printer_state'] in ('CLOSED', 'DISCONNECTED') and not status['simulator'], status
                assert status['port'] is None and status['ai_enabled'] is False, status
                report['reserved_protocol_command_rejections'] = {
                    command: request(base, '/api/printer/command', {'command': command}, expected_status=400)
                    for command in ('M110N0', 'M110 N0', 'M0110 N0')
                }
                report['native_gui_launch_rejection'] = request(base, '/api/slicer/launch_native_orca', {}, expected_status=410)
                report['bundled_catalog'] = verify_bundled_catalog(base, ROOT if source else exe.parent)
                saved = request(base, '/api/app/settings')
                assert saved['setup_completed'] and saved['tutorial_completed']
                assert not saved['printer']['auto_connect'] and saved['printer']['connection'] == 'serial'
                errors = []
                with sync_playwright() as playwright:
                    browser = playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{debug_port}', timeout=30000)
                    page = None
                    deadline = time.monotonic() + 40
                    while time.monotonic() < deadline:
                        pages = [item for context in browser.contexts for item in context.pages]
                        page = next((item for item in pages if item.url.rstrip('/') == base), None)
                        if page:
                            break
                        time.sleep(.1)
                    assert page, 'No own application page found inside actual desktop WebView'
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    for label in ('Prepare', 'Preview', 'Device'):
                        expect(page.get_by_role('button', name=label, exact=True)).to_be_visible(timeout=45000)
                    expect(page.locator('[data-testid="loading-screen"]')).to_have_count(0)
                    expect(page.locator('[data-testid="setup-wizard"]')).to_have_count(0)
                    page.get_by_role('button', name='Prepare', exact=True).click()
                    expect(page.locator('canvas').first).to_be_visible()
                    page.locator('input[type=file]').first.set_input_files({
                        'name': 'desktop-proof.stl', 'mimeType': 'model/stl', 'buffer': tiny_cube(),
                    })
                    page.wait_for_function('window.__sceneSnapshot?.objects.length === 1', timeout=30000)
                    stability_panel = page.get_by_role('region', name='Print stability', exact=True)
                    expect(stability_panel).to_have_attribute('data-status', 'unknown')
                    with page.expect_response(lambda response: response.url.endswith('/api/slicer/stability'), timeout=60000) as checked:
                        stability_panel.get_by_role('button', name='Check print stability', exact=True).click()
                    assert checked.value.ok, checked.value.text()
                    prepare_stability = checked.value.json()
                    assert prepare_stability['status'] == 'ready' and prepare_stability['coverage']['geometry'], prepare_stability
                    assert not prepare_stability['coverage']['toolpath'], prepare_stability
                    assert not prepare_stability['findings'], ('Tiny cube clean geometry control', prepare_stability)
                    expect(stability_panel).to_have_attribute('data-status', 'ready')
                    expect(stability_panel).to_contain_text('No findings')
                    report['prepare_stability'] = prepare_stability
                    page.screenshot(path=str(evidence / 'desktop-prepare.png'))
                    with page.expect_response(lambda response: response.url.endswith('/api/slicer/advanced_slice'), timeout=180000) as sliced:
                        page.locator('button[title="Slice plate with active preset"]').click()
                    assert sliced.value.ok, sliced.value.text()
                    result = sliced.value.json()
                    assert result['success'] and 'orca' in result.get('engine', '').lower(), result
                    assert 0 < result['total_layers'] < 30, result.get('total_layers')
                    assert 6 < result['dimensions']['width'] < 12, result.get('dimensions')
                    assert result['stability']['status'] == 'ready', result['stability']
                    assert result['stability']['coverage'] == {'geometry': True, 'toolpath': True}, result['stability']
                    report['stability'] = result['stability']
                    report['stability_coverage'] = result['stability']['coverage']
                    expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=30000)
                    expect(page.get_by_role('button', name='Preview', exact=True)).to_have_attribute('data-active', 'true')
                    page.screenshot(path=str(evidence / 'desktop-preview.png'))
                    gcode = request(base, '/api/files/download/' + urllib.parse.quote(result['filename'], safe=''))
                    assert isinstance(gcode, bytes) and b'generated by OrcaSlicer' in gcode
                    assert b'\nG1 ' in gcode and b'LAYER_CHANGE' in gcode
                    (evidence / 'desktop-proof.gcode').write_bytes(gcode)
                    encoded_name = urllib.parse.quote(result['filename'], safe='')
                    compatibility = request(base, '/api/files/prusa-compatibility/' + encoded_name)
                    assert compatibility['success'] and compatibility['printer_commands_preserved'], compatibility
                    prusa_gcode = request(base, '/api/files/download/' + encoded_name + '?format=prusa')
                    assert isinstance(prusa_gcode, bytes) and b';TYPE:External perimeter' in prusa_gcode
                    program = lambda data: [line for line in data.splitlines()
                                            if line.strip() and not line.lstrip().startswith(b';')]
                    assert program(prusa_gcode) == program(gcode), 'Packaged compatible export changed printer commands'
                    assert request(base, '/api/files/download/' + encoded_name) == gcode
                    assert 'overhang' in result['layers_metadata'][0]['paths']
                    assert 'supportInterface' in result['layers_metadata'][0]['paths']
                    (evidence / 'desktop-prusa-compatible.gcode').write_bytes(prusa_gcode)
                    report['prusa_export'] = {**compatibility, 'bytes': len(prusa_gcode),
                                              'executable_lines': len(program(gcode)), 'commands_identical': True}
                    ordinary_info = request(base, '/api/files/export-info/' + encoded_name + '?format=portable')
                    assert ordinary_info['success'] and ordinary_info['format'] == 'portable', ordinary_info
                    assert ordinary_info['filename'] == result['filename'] and ordinary_info['printer_commands_preserved'], ordinary_info
                    portable, selected_filename = export_response(base, result['filename'], 'portable')
                    assert program(portable) == program(gcode), 'Ordinary portable export changed printer commands'
                    assert b'; bed_shape = ' in portable and b';TYPE:External perimeter' in portable
                    assert not selected_filename.endswith('_prusa_compatible.gcode'), selected_filename
                    native_path = temp / 'native-downloads/desktop-ordinary-export.gcode'
                    native_save = NativeSaveCompletion(process.pid, selected_filename, native_path)
                    native_save.start()
                    try:
                        with page.expect_response(lambda response: '/api/files/export-info/' in response.url and
                                                  urllib.parse.urlsplit(response.url).query == 'format=portable', timeout=30000) as preflight:
                            page.get_by_role('button', name='Export G-code file', exact=True).first.click(no_wait_after=True)
                        assert preflight.value.ok and preflight.value.json()['filename'] == selected_filename, preflight.value.text()
                        native_proof = native_save.wait()
                        deadline = time.monotonic() + 15
                        while time.monotonic() < deadline:
                            if native_path.is_file() and native_path.read_bytes() == portable:
                                break
                            time.sleep(.1)
                        assert native_path.is_file(), 'Native Export did not create the selected file'
                        assert native_path.read_bytes() == portable, 'Native ordinary export differs from portable API bytes'
                        assert native_path.stat().st_size > 0
                        (evidence / 'desktop-native-export.gcode').write_bytes(native_path.read_bytes())
                        report['native_export'] = {**native_proof, 'format': 'portable', 'bytes': len(portable),
                                                   'sha256': hashlib.sha256(portable).hexdigest(),
                                                   'filename_from_content_disposition': selected_filename,
                                                   'equals_downloaded_portable_gcode': True, 'commands_identical': True,
                                                   'preflight_url': preflight.value.url}
                        report['ordinary_export'] = {**ordinary_info, **report['native_export']}
                    finally:
                        native_save.stop()
                    raw, raw_filename = export_response(base, result['filename'], 'native')
                    assert raw == gcode, 'Explicit raw API export differs from original sliced bytes'
                    raw_path = temp / 'native-downloads/desktop-original-raw.gcode'
                    raw_save = NativeSaveCompletion(process.pid, raw_filename, raw_path)
                    raw_save.start()
                    try:
                        page.get_by_role('button', name='Dismiss export notice', exact=True).click()
                        page.locator('button[title="Output Options"]').click()
                        page.get_by_role('button', name='Export original G-code (raw)', exact=True).click(no_wait_after=True)
                        raw_proof = raw_save.wait()
                        deadline = time.monotonic() + 15
                        while time.monotonic() < deadline:
                            if raw_path.is_file() and raw_path.read_bytes() == raw:
                                break
                            time.sleep(.1)
                        assert raw_path.is_file() and raw_path.read_bytes() == raw, 'Owned raw Save As did not preserve exact bytes'
                        (evidence / 'desktop-original-raw.gcode').write_bytes(raw_path.read_bytes())
                        report['raw_native_export'] = {**raw_proof, 'format': 'native', 'bytes': len(raw),
                                                       'sha256': hashlib.sha256(raw).hexdigest(),
                                                       'filename_from_content_disposition': raw_filename,
                                                       'exact_original_bytes': True}
                    finally:
                        raw_save.stop()
                    page.get_by_role('button', name='Device', exact=True).click()
                    expect(page.get_by_role('group', name='Machine controls', exact=True)).to_have_attribute('disabled', '')
                    expect(page.get_by_role('group', name='Axis motion controls', exact=True).get_by_role('button').first).to_be_disabled()
                    expect(page.get_by_role('button', name='Send', exact=True)).to_be_disabled()
                    # A harmless information command must be rejected before any serial write.
                    rejected = request(base, '/api/printer/command', {'command': 'M115'}, expected_status=409)
                    assert rejected.get('detail') or rejected.get('error'), rejected
                    page.screenshot(path=str(evidence / 'desktop-device.png'))
                    page.get_by_role('button', name='Connect', exact=True).click()
                    expect(page.get_by_role('dialog', name='Connect USB printer', exact=True)).to_be_visible()
                    expect(page.get_by_label('Serial port', exact=True)).to_have_value('')
                    expect(page.get_by_role('dialog').get_by_role('button', name='Connect', exact=True)).to_be_disabled()
                    page.screenshot(path=str(evidence / 'desktop-usb-selection.png'))
                    page.get_by_role('button', name='Close printer connection', exact=True).click()
                    page.locator('button[title="Open Live Serial Monitor & Printer Diagnostics"]').click()
                    expect(page.get_by_role('heading', name='Marlin Serial Monitor', exact=True).last).to_be_visible()
                    expect(page.get_by_role('button', name='Send', exact=True).last).to_be_disabled()
                    page.screenshot(path=str(evidence / 'desktop-serial.png'))
                    assert not errors, errors
                    # Do not create another browser/window: this is the attached native WebView.
                    report['actual_webview_url'] = page.url
                    report['page_errors'] = errors
                observer.stop()
                observer.assert_own_window()
                slicers = [item for item in observer.processes.values() if 'orca' in item['name'].lower()]
                assert slicers, 'No real Orca child process was observed while slicing'
                bundle_root = ROOT if source else exe.parent
                for engine in slicers:
                    assert Path(engine['exe']).resolve().is_relative_to(bundle_root.resolve()), engine
                    assert '--slice' in engine['command'], engine
                final_status = request(base, '/api/status')
                assert final_status['printer_state'] in ('CLOSED', 'DISCONNECTED') and not final_status['simulator']
                report.update(total_layers=result['total_layers'], dimensions=result['dimensions'],
                              engine=result['engine'], gcode_bytes=len(gcode), offline_command_rejection=rejected,
                              native_windows=list(observer.windows.values()), headless_slicer_processes=slicers,
                              no_visible_orca_windows=True, disconnected_controls=True)
            except Exception:
                (evidence / 'desktop-failure.json').write_text(json.dumps({
                    'partial_report': report, 'traceback': traceback.format_exc(),
                }, indent=2), encoding='utf-8')
                raise
            finally:
                if observer:
                    observer.stop()
                terminate_tree(process)
                for log, name in ((app_log, 'desktop-app.log'), (console, 'desktop-console.log')):
                    if log.exists():
                        (evidence / name).write_text(log.read_text(encoding='utf-8', errors='replace'), encoding='utf-8')
    (evidence / 'desktop-results.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print('SMARTPRINT_OWN_UI_DESKTOP_VERIFIED')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', action='store_true', help='Verify source launcher instead of rebuilt executable')
    parser.add_argument('--exe', type=Path, help='Verify a side-by-side packaged executable')
    parser.add_argument('--evidence', type=Path, default=ROOT / 'docs/verification/marlin-workflow/desktop')
    args = parser.parse_args()
    if args.source and args.exe:
        parser.error('--source and --exe are mutually exclusive')
    verify(source=args.source, evidence=args.evidence.resolve(), executable=args.exe)
