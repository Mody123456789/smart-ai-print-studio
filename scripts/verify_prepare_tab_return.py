"""Real import/slice regression for Prepare -> Preview -> Prepare rendering.

Uses isolated settings/uploads and a guarded API. By default it serves the current
built frontend; --frontend source uses an isolated Vite server without rebuilding.
Includes controlled WebGL context-loss recovery, labelled separately in evidence.
No existing desktop/browser session is attached and no physical device is opened.
Run with .venv/Scripts/python.exe scripts/verify_prepare_tab_return.py.
"""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
import io
import hashlib
import json
import math
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from PIL import Image, ImageChops, ImageGrab
from playwright.sync_api import expect, sync_playwright

from verify_marlin_workflow import boxes

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_EVIDENCE = ROOT / 'docs/verification/prepare-tab-return'

# Observe actual WebGL calls without forcing a render or reading a discarded buffer.
WEBGL_PROBE = r"""() => {
  window.__prepareInputs = [];
  for (const type of ['pointerdown','pointerup','pointercancel','wheel','keydown']) {
    window.addEventListener(type, event => {
      const target = event.target;
      window.__prepareInputs.push({type, time:performance.now(), x:event.clientX, y:event.clientY,
        key:event.key, target:target?.tagName, label:target?.getAttribute?.('aria-label'),
        title:target?.getAttribute?.('title'), buttons:event.buttons});
      if (window.__prepareInputs.length > 100) window.__prepareInputs.shift();
    }, true);
  }
  for (const Type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Type) continue;
    const p = Type.prototype;
    const names = new WeakMap();
    const get = p.getUniformLocation;
    const matrix = p.uniformMatrix4fv;
    const viewport = p.viewport;
    p.getUniformLocation = function(program, name) {
      const location = get.call(this, program, name);
      if (location) names.set(location, name);
      return location;
    };
    p.uniformMatrix4fv = function(location, transpose, value, ...rest) {
      const name = names.get(location);
      if (name === 'projectionMatrix' || name === 'viewMatrix') {
        this.canvas.__prepareProof ??= {};
        this.canvas.__prepareProof[name] = Array.from(value);
      }
      return matrix.call(this, location, transpose, value, ...rest);
    };
    p.viewport = function(x, y, width, height) {
      this.canvas.__prepareProof ??= {};
      this.canvas.__prepareProof.viewport = [x, y, width, height];
      return viewport.call(this, x, y, width, height);
    };
  }
}"""

STATE = r"""() => {
  const canvas = document.querySelector('canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  const rect = canvas.getBoundingClientRect();
  const parent = canvas.parentElement.getBoundingClientRect();
  const meshes = window.__sceneObjects || [];
  return {
    canvas: {client_width: canvas.clientWidth, client_height: canvas.clientHeight,
      buffer_width: canvas.width, buffer_height: canvas.height,
      rect: {x: rect.x, y: rect.y, width: rect.width, height: rect.height},
      parent: {width: parent.width, height: parent.height},
      expected_pixel_ratio: Math.min(window.devicePixelRatio, 1.5),
      context_lost: gl ? gl.isContextLost() : null,
      renderer: gl ? gl.getParameter(gl.RENDERER) : null,
      webgl: canvas.__prepareProof || {}},
    scene: {active_plate: window.__sceneSnapshot?.activePlateId,
      objects: meshes.map(m => ({id: m.uuid, name: m.name,
        geometry_id: m.geometry.uuid, parent_id: m.parent?.uuid,
        visible: m.visible, plate: m.userData.plateId,
        position: m.position.toArray(), quaternion: m.quaternion.toArray(),
        scale: m.scale.toArray()}))},
    render_count: window.__renderCount,
    recent_input_events: window.__prepareInputs || [],
  };
}"""


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def wait_server(url, process):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            urllib.request.urlopen(url, timeout=1).close()
            return
        except OSError:
            if process.poll() is not None:
                raise RuntimeError(f'Owned verification server exited: {url}')
            time.sleep(.15)
    raise RuntimeError(f'Owned verification server did not become ready: {url}')


def stop(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def guarded_device_prelude(physical_attempts):
    return (
        'import serial, uvicorn, cv2; from pathlib import Path\n'
        'class DisabledCamera:\n'
        '    def __init__(self,*args,**kwargs): pass\n'
        '    def isOpened(self): return False\n'
        '    def release(self): pass\n'
        '    def set(self,*args): return False\n'
        '    def read(self): return False,None\n'
        'cv2.VideoCapture=DisabledCamera\n'
        f'attempts=Path({str(physical_attempts)!r})\n'
        'def deny_serial(*args,**kwargs):\n'
        '    attempts.write_text("Denied physical serial construction",encoding="utf8")\n'
        '    raise RuntimeError("Physical serial is disabled during UI verification")\n'
        'serial.Serial=deny_serial\n')


def source_vite_code(api_base, web_port):
    return (
        'import {createServer} from "vite"; import react from "@vitejs/plugin-react";'
        'const server=await createServer({configFile:false,plugins:[react()],'
        f'server:{{host:"127.0.0.1",port:{web_port},strictPort:true,proxy:{{'
        f'"/api":{json.dumps(api_base)},"/orca-icons":{json.dumps(api_base)},'
        f'"/orca-profiles":{json.dumps(api_base)},"/ws":{{target:{json.dumps(api_base)},ws:true}}'
        '}}}); await server.listen();')


@contextmanager
def isolated_browser_app(evidence):
    """Reusable source-only app boundary: no saved state, serial, or camera."""
    evidence.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='smartprint_browser_proof_') as temporary:
        temp = Path(temporary)
        api_port, web_port = free_port(), free_port()
        api_base, base = f'http://127.0.0.1:{api_port}', f'http://127.0.0.1:{web_port}'
        env = os.environ.copy()
        env.update(LOCALAPPDATA=str(temp / 'local'), APPDATA=str(temp / 'roaming'),
                   SMARTPRINT_SETTINGS_PATH=str(temp / 'settings.json'),
                   SMARTPRINT_UPLOAD_DIR=str(temp / 'uploads'))
        (temp / 'settings.json').write_text(json.dumps({
            'setup_completed': True, 'tutorial_completed': True,
            'printer': {'connection': 'serial', 'port': None, 'baudrate': 115200,
                        'auto_connect': False, 'bed_x': 250, 'bed_y': 210,
                        'bed_z': 210, 'nozzle_diameter': .4},
            'ai': {'enabled': False}, 'camera': {'id': 0}}), encoding='utf8')
        attempts = temp / 'physical-serial-attempts.log'
        guarded = guarded_device_prelude(attempts) + f'uvicorn.run("backend.api.server:app",host="127.0.0.1",port={api_port},log_level="warning")\n'
        api_process = web_process = None
        with (evidence / 'server.log').open('w', encoding='utf8') as api_log, (evidence / 'vite.log').open('w', encoding='utf8') as vite_log:
            try:
                api_process = subprocess.Popen([sys.executable, '-c', guarded], cwd=ROOT, env=env, stdout=api_log, stderr=api_log)
                wait_server(api_base + '/api/status', api_process)
                web_process = subprocess.Popen(['node', '--input-type=module', '-e', source_vite_code(api_base, web_port)], cwd=ROOT / 'frontend', env=env, stdout=vite_log, stderr=vite_log)
                wait_server(base, web_process)
                yield {'base': base, 'api_base': api_base, 'physical_attempts': attempts}
                assert not attempts.exists(), 'Physical serial construction was attempted'
            finally:
                stop(web_process)
                stop(api_process)


def pixel_stats(png):
    picture = Image.open(io.BytesIO(png)).convert('RGB')
    pixels = list(picture.getdata())
    background = Counter(pixels).most_common(1)[0][0]
    foreground = sum(max(abs(v - b) for v, b in zip(p, background)) > 22 for p in pixels)
    # Imported default filament is teal. Excludes the neutral bed/background.
    model = sum(g > r * 1.25 and b > r * 1.2 and g > 45 and b > 40 for r, g, b in pixels)
    return picture, {'width': picture.width, 'height': picture.height,
                     'background_rgb': list(background),
                     'foreground_pixels': foreground, 'foreground_fraction': foreground / len(pixels),
                     'model_color_pixels': model}


def owned_native_window(pid):
    import psutil
    from verify_smartprint_desktop import TITLE, windows_for
    owned = psutil.Process(pid)
    pids = {pid, *(child.pid for child in owned.children(recursive=True))}
    windows = [item for item in windows_for(pids) if TITLE == item['title']]
    assert len(windows) == 1, windows
    return windows[0]


def native_capture(hwnd, page, canvas_rect, evidence, label):
    """Capture the visible owned surface before CDP can force a composite."""
    import ctypes
    from ctypes import wintypes
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.GetForegroundWindow.restype = wintypes.HWND
    user.GetAncestor.argtypes = [wintypes.HWND, ctypes.c_uint]
    user.GetAncestor.restype = wintypes.HWND
    foreground = user.GetForegroundWindow()
    if not foreground or user.GetAncestor(foreground, 2) != hwnd:
        return {'available': False, 'reason': 'Owned app is not the foreground window; native capture skipped'}
    # A locked Windows session can report this app as foreground on its old
    # desktop while ImageGrab captures the lock screen. Do not save that image.
    user.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    user.OpenInputDesktop.restype = wintypes.HANDLE
    user.GetUserObjectInformationW.argtypes = [wintypes.HANDLE, ctypes.c_int,
                                             ctypes.c_void_p, wintypes.DWORD,
                                             ctypes.POINTER(wintypes.DWORD)]
    user.CloseDesktop.argtypes = [wintypes.HANDLE]
    desktop = user.OpenInputDesktop(0, False, 1)
    if not desktop:
        return {'available': False, 'reason': 'Input desktop is unavailable or locked; native capture skipped'}
    try:
        name, needed = ctypes.create_unicode_buffer(256), wintypes.DWORD()
        if not user.GetUserObjectInformationW(desktop, 2, name, ctypes.sizeof(name), ctypes.byref(needed)):
            return {'available': False, 'reason': 'Input desktop cannot be identified; native capture skipped'}
        if name.value.lower() != 'default':
            return {'available': False, 'reason': 'Input desktop is not the application desktop; native capture skipped'}
    finally:
        user.CloseDesktop(desktop)
    user.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    user.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    previous = user.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    try:
        user.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        user.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
        rect, origin = wintypes.RECT(), wintypes.POINT(0, 0)
        assert user.GetClientRect(hwnd, ctypes.byref(rect))
        assert user.ClientToScreen(hwnd, ctypes.byref(origin))
        width, height = rect.right - rect.left, rect.bottom - rect.top
        screenshot = ImageGrab.grab(bbox=(origin.x, origin.y, origin.x + width, origin.y + height), all_screens=True)
        screenshot.save(evidence / f'{label}-native-window.png')
        viewport = page.evaluate('({width:innerWidth,height:innerHeight})')
        sx, sy = width / viewport['width'], height / viewport['height']
        r = canvas_rect
        crop = screenshot.crop((round(r['x'] * sx), round(r['y'] * sy),
                                round((r['x'] + r['width']) * sx), round((r['y'] + r['height']) * sy)))
        output = io.BytesIO()
        crop.save(output, format='PNG')
        (evidence / f'{label}-native-canvas.png').write_bytes(output.getvalue())
        return {'available': True, **pixel_stats(output.getvalue())[1]}
    finally:
        user.SetThreadDpiAwarenessContext(previous)


def browser_proof(base, evidence, physical_attempts, report, pixel_ratio, debug_port=None,
                  desktop_pid=None, model_path=None, multi_plate=False, context_loss=True):
    with sync_playwright() as playwright:
        if debug_port:
            browser = playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{debug_port}', timeout=30000)
            deadline = time.monotonic() + 30
            page = None
            while time.monotonic() < deadline:
                pages = [item for context in browser.contexts for item in context.pages]
                page = next((item for item in pages if item.url.rstrip('/') == base), None)
                if page:
                    break
                time.sleep(.1)
            assert page, 'No page found inside the owned isolated desktop WebView2'
            report['desktop_webview_url'] = page.url
        else:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 960},
                                    device_scale_factor=pixel_ratio, accept_downloads=True)
        page.add_init_script(f'({WEBGL_PROBE})()')
        errors, connects, native = [], [], []
        failures = report['failures']
        native_window = owned_native_window(desktop_pid) if desktop_pid else None
        if native_window:
            report['native_window'] = native_window
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda req: connects.append(req.url)
                if req.url.endswith('/api/printer/connect') else None)
        page.on('request', lambda req: native.append(req.url)
                if '/api/app/native' in req.url else None)

        def check(condition, message):
            if not condition:
                failures.append(message)

        def capture(label, baseline=None):
            expect(page.get_by_role('button', name='Prepare', exact=True)).to_have_attribute('data-active', 'true')
            canvas = page.locator('canvas').first
            expect(canvas).to_be_visible()
            page.wait_for_function("document.querySelector('canvas').clientWidth > 100 && document.querySelector('canvas').clientHeight > 100")
            # Let genuine ResizeObserver/RAF work complete; do not trigger any redraw.
            page.wait_for_timeout(650)
            state = page.evaluate(STATE)
            if native_window:
                state['native_pixels'] = native_capture(native_window['hwnd'], page, state['canvas']['rect'], evidence, label)
            png = canvas.screenshot()
            (evidence / f'{label}-canvas.png').write_bytes(png)
            page.screenshot(path=str(evidence / f'{label}-page.png'))
            picture, stats = pixel_stats(png)
            state['pixels'] = stats
            dims = state['canvas']
            check(dims['context_lost'] is False, f'{label}: WebGL context is lost or unavailable')
            check(abs(dims['client_width'] - dims['parent']['width']) <= 2,
                  f'{label}: canvas CSS width does not match its viewport')
            check(abs(dims['client_height'] - dims['parent']['height']) <= 2,
                  f'{label}: canvas CSS height does not match its viewport')
            check(abs(dims['buffer_width'] - dims['client_width'] * dims['expected_pixel_ratio']) <= 2,
                  f'{label}: drawing-buffer width does not match visible CSS width')
            check(abs(dims['buffer_height'] - dims['client_height'] * dims['expected_pixel_ratio']) <= 2,
                  f'{label}: drawing-buffer height does not match visible CSS height')
            for name in ('projectionMatrix', 'viewMatrix'):
                values = dims['webgl'].get(name, [])
                check(len(values) == 16 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in values),
                      f'{label}: {name} contains invalid values')
            check(stats['foreground_fraction'] > .025, f'{label}: rendered bed is blank')
            check(stats['model_color_pixels'] >= 10, f'{label}: imported model has no visible teal pixels')
            if baseline:
                before, before_picture = baseline
                check(state['scene'] == before['scene'], f'{label}: model identity/transform/plate changed')
                for name in ('projectionMatrix', 'viewMatrix'):
                    old_matrix = before['canvas']['webgl'].get(name, [])
                    new_matrix = dims['webgl'].get(name, [])
                    check(len(old_matrix) == len(new_matrix) == 16 and all(abs(a - b) < .0005 for a, b in zip(old_matrix, new_matrix)),
                          f'{label}: camera {name} changed without a camera action')
                check(stats['foreground_pixels'] >= before['pixels']['foreground_pixels'] * .65,
                      f'{label}: visible bed pixels disappeared relative to pre-slice image')
                check(stats['model_color_pixels'] >= before['pixels']['model_color_pixels'] * .5,
                      f'{label}: visible model pixels disappeared relative to pre-slice image')
                if picture.size == before_picture.size:
                    diff = ImageChops.difference(picture, before_picture)
                    fraction = sum(max(p) > 35 for p in diff.getdata()) / (picture.width * picture.height)
                    state['changed_pixel_fraction'] = fraction
                    check(fraction < .08, f'{label}: unchanged Prepare view differs from baseline by {fraction:.3%}')
            report['captures'][label] = state
            print(json.dumps({'capture': label, 'pixels': stats, 'canvas': dims,
                              'failures': failures}), flush=True)
            return state, picture

        try:
            page.goto(base, wait_until='domcontentloaded')
            page.locator('button[title*="Add Model"]').first.wait_for(timeout=45000)
            expect(page.get_by_test_id('loading-screen')).to_have_count(0)
            page.locator('input[type=file][accept*="stl"]').first.set_input_files({
                'name': 'tab-return-proof.stl', 'mimeType': 'model/stl',
                'buffer': boxes([(0, 0, 0, 12)])})
            page.wait_for_function('window.__sceneSnapshot?.objects.length === 1')
            if multi_plate:
                page.locator('button[title="Add Plate"]').click()
                page.wait_for_function('window.__sceneSnapshot?.activePlateId === 2')
                page.locator('input[type=file][accept*="stl"]').first.set_input_files({
                    'name': model_path.name if model_path else 'plate-two-proof.stl',
                    'mimeType': 'model/stl',
                    'buffer': model_path.read_bytes() if model_path else boxes([(0, 0, 0, 16)])})
                page.wait_for_function('window.__sceneSnapshot?.objects.length === 2')
            elif model_path:
                raise ValueError('--model currently requires --multi-plate to retain the baseline calibration cube')
            page.locator('button[title="Move Object (M)"]').click()
            page.get_by_text('X (mm)', exact=True).locator('..').locator('input').fill('11')
            page.wait_for_function('window.__modelTransform.position.x === 11')
            page.locator('button[title="Move Object (M)"]').click()
            baseline = capture('before-slice')
            check(baseline[0]['pixels']['foreground_fraction'] > .05,
                  'baseline must contain a clearly rendered bed')
            with page.expect_response(lambda response: response.url.endswith('/api/slicer/advanced_slice'), timeout=180000) as pending:
                page.locator('button[title="Slice plate with active preset"]').click()
            response = pending.value
            assert response.ok, (response.status, response.text())
            result = response.json()
            assert result['success'] and 'orca' in result.get('engine', '').lower(), result
            assert result['total_layers'] > 0, result
            report['slice'] = {key: result[key] for key in ('engine', 'filename', 'total_layers', 'dimensions')}
            expect(page.get_by_role('button', name='Preview', exact=True)).to_have_attribute('data-active', 'true')
            expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=30000)
            page.screenshot(path=str(evidence / 'sliced-preview.png'))
            page.get_by_role('button', name='Prepare', exact=True).click()
            capture('return-after-slice', baseline)
            # Exercise repeated hiding even when viewport dimensions are unchanged.
            for index in range(3):
                page.get_by_role('button', name='Preview', exact=True).click()
                expect(page.locator('canvas').first).to_be_hidden()
                page.wait_for_timeout(100)
                page.get_by_role('button', name='Prepare', exact=True).click()
                capture(f'return-repeat-{index + 1}', baseline)
            if context_loss:
                def lose_and_restore(label):
                    before = page.evaluate('window.__renderCount')
                    page.evaluate("""() => {
                      const canvas=document.querySelector('canvas');
                      const gl=canvas.getContext('webgl2');
                      const extension=gl?.getExtension('WEBGL_lose_context');
                      if (!extension) throw new Error('WEBGL_lose_context unavailable in owned test context');
                      window.__ownedLossExtension=extension;
                      extension.loseContext();
                    }""")
                    page.wait_for_function("document.querySelector('canvas').getContext('webgl2').isContextLost()")
                    page.wait_for_timeout(250)
                    page.evaluate('window.__ownedLossExtension.restoreContext()')
                    page.wait_for_function("!document.querySelector('canvas').getContext('webgl2').isContextLost()")
                    page.wait_for_timeout(250)
                    after = page.evaluate('window.__renderCount')
                    report.setdefault('controlled_context_loss', []).append({
                        'stage': label, 'injected': True, 'render_count_before': before,
                        'render_count_after_restore': after})
                    if label == 'while-prepare-visible':
                        check(after > before, 'Visible context restoration did not request a new Prepare frame')

                # This controlled driver-reset boundary is separate from ordinary
                # tab-switch reproduction. Both old and repaired behavior are saved.
                page.get_by_role('button', name='Preview', exact=True).click()
                page.wait_for_timeout(150)
                lose_and_restore('while-prepare-hidden')
                page.get_by_role('button', name='Prepare', exact=True).click()
                capture('return-hidden-context-restored', baseline)
                lose_and_restore('while-prepare-visible')
                capture('visible-context-restored', baseline)
            # Restore the original dimensions while still hidden. Showing must recover
            # without a user orbit/zoom event or a visible-window resize workaround.
            page.get_by_role('button', name='Preview', exact=True).click()
            if desktop_pid:
                # CDP viewport emulation changes the real WebView's DPI. Resize only
                # this owned native window instead, retaining the real device ratio.
                import ctypes
                from ctypes import wintypes
                user = ctypes.WinDLL('user32', use_last_error=True)
                user.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
                user.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int,
                                              ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
                rect = wintypes.RECT()
                hwnd = native_window['hwnd']
                assert user.GetWindowRect(hwnd, ctypes.byref(rect))
                width, height = rect.right - rect.left, rect.bottom - rect.top
                assert user.SetWindowPos(hwnd, 0, 0, 0, width + 100, height + 50, 0x16)
                page.wait_for_timeout(200)
                assert user.SetWindowPos(hwnd, 0, 0, 0, width, height, 0x16)
                page.wait_for_timeout(200)
            else:
                page.set_viewport_size({'width': 1160, 'height': 760})
                page.wait_for_timeout(150)
                page.set_viewport_size({'width': 1440, 'height': 960})
                page.wait_for_timeout(150)
            page.get_by_role('button', name='Prepare', exact=True).click()
            capture('return-hidden-resize', baseline)
            before_idle = page.evaluate('window.__renderCount')
            page.wait_for_timeout(700)
            idle_renders = page.evaluate('window.__renderCount') - before_idle
            report['idle_renders_in_700ms'] = idle_renders
            check(idle_renders == 0, f'Prepare rendered at idle ({idle_renders}/700ms; expected zero)')
            report.update(page_errors=errors, printer_connect_requests=connects,
                          native_handoffs=native, physical_serial_opens=int(physical_attempts.exists()))
            check(not errors, f'JavaScript errors: {errors}')
            check(not connects, f'Unexpected printer connection request: {connects}')
            check(not native, f'Unexpected native GUI request: {native}')
            check(not physical_attempts.exists(), 'Physical serial constructor was attempted')
        except Exception:
            page.screenshot(path=str(evidence / 'failure.png'))
            (evidence / 'failure-dom.txt').write_text(page.locator('body').inner_text(), encoding='utf8')
            raise
        finally:
            report['page_errors'] = errors
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', type=Path, default=DEFAULT_EVIDENCE)
    parser.add_argument('--frontend', choices=('built', 'source'), default='built')
    parser.add_argument('--pixel-ratio', type=float, default=1)
    parser.add_argument('--desktop', action='store_true',
                        help='Launch an isolated guarded source desktop and attach only its WebView2')
    parser.add_argument('--multi-plate', action='store_true', help='Import a second model onto a new plate')
    parser.add_argument('--model', type=Path, help='Real STL for plate two (requires --multi-plate)')
    parser.add_argument('--skip-context-loss', action='store_true', help='Diagnostic only: omit controlled WebGL recovery gates')
    args = parser.parse_args()
    if args.desktop and args.frontend != 'built':
        parser.error('--desktop serves the built frontend through the isolated source launcher')
    if args.model and (not args.multi_plate or not args.model.is_file()):
        parser.error('--model requires --multi-plate and an existing STL file')
    evidence = args.evidence.resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    report = {'verified': False, 'frontend': args.frontend,
              'mode': 'source launcher WebView2' if args.desktop else 'headless Chromium',
              'pixel_ratio': args.pixel_ratio,
              'state_isolated': True,
              'screenshot_source': 'CDP capture of the owned app canvas; native capture is supplemental only',
              'packaged_executable': False,
              'command_arguments': sys.argv[1:],
              'started_at_utc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'captures': {}, 'failures': []}
    if args.frontend == 'built':
        dist = ROOT / 'frontend/dist'
        files = [dist / 'index.html', *sorted((dist / 'assets').glob('*.js')),
                 *sorted((dist / 'assets').glob('*.css'))]
        report['built_frontend_files'] = [
            {'path': str(path.relative_to(ROOT)), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
            for path in files if path.is_file()]
    try:
        with tempfile.TemporaryDirectory(prefix='smartprint_tab_return_') as temporary:
            temp = Path(temporary)
            api_port, web_port = free_port(), free_port()
            api_base, web_base = f'http://127.0.0.1:{api_port}', f'http://127.0.0.1:{web_port}'
            env = os.environ.copy()
            env.update(LOCALAPPDATA=str(temp / 'local'), APPDATA=str(temp / 'roaming'),
                       SMARTPRINT_SETTINGS_PATH=str(temp / 'settings.json'),
                       SMARTPRINT_UPLOAD_DIR=str(temp / 'uploads'))
            (temp / 'settings.json').write_text(json.dumps({
                'setup_completed': True, 'tutorial_completed': True,
                'printer': {'connection': 'serial', 'port': None, 'baudrate': 115200,
                            'auto_connect': False, 'bed_x': 250, 'bed_y': 210,
                            'bed_z': 210, 'nozzle_diameter': .4},
                'ai': {'enabled': False}, 'camera': {'id': 0}}), encoding='utf8')
            physical_attempts = temp / 'physical-serial-attempts.log'
            guarded = guarded_device_prelude(physical_attempts)
            debug_port = None
            if args.desktop:
                debug_port = free_port()
                for key in ('HEADLESS_SERVER', 'SMARTPRINT_ORCA_EXE', 'SMARTPRINT_DEVICE_URL', 'SMARTPRINT_DEVICE_PLUGIN'):
                    env.pop(key, None)
                env.update(WEBVIEW2_USER_DATA_FOLDER=str(temp / 'webview2'),
                           WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={debug_port} --remote-allow-origins=*')
                guarded += ('import launcher.app as desktop\n'
                            f'desktop.find_free_port=lambda default_port=8000: {api_port}\n'
                            'desktop.main()\n')
            else:
                guarded += f'uvicorn.run("backend.api.server:app",host="127.0.0.1",port={api_port},log_level="warning")\n'
            vite = source_vite_code(api_base, web_port)
            with (evidence / 'server.log').open('w', encoding='utf8') as api_log, (evidence / 'vite.log').open('w', encoding='utf8') as vite_log:
                api_process = web_process = None
                try:
                    api_process = subprocess.Popen([sys.executable, '-c', guarded], cwd=ROOT, env=env,
                                                   stdout=api_log, stderr=api_log)
                    if args.desktop:
                        from verify_smartprint_desktop import wait_for_desktop
                        actual_base = wait_for_desktop(api_process, [evidence / 'server.log'], debug_port)
                        assert actual_base == api_base, (actual_base, api_base)
                    else:
                        wait_server(api_base + '/api/status', api_process)
                    if args.frontend == 'source':
                        web_process = subprocess.Popen(['node', '--input-type=module', '-e', vite],
                                                       cwd=ROOT / 'frontend', env=env, stdout=vite_log, stderr=vite_log)
                        wait_server(web_base, web_process)
                    else:
                        web_base = api_base
                    report.update(api_base=api_base, browser_base=web_base)
                    browser_proof(web_base, evidence, physical_attempts, report, args.pixel_ratio, debug_port,
                                  api_process.pid if args.desktop else None, args.model, args.multi_plate, not args.skip_context_loss)
                    assert not report['failures'], '\n'.join(report['failures'])
                    report['verified'] = True
                finally:
                    stop(web_process)
                    if args.desktop and api_process:
                        from verify_smartprint_desktop import terminate_tree
                        terminate_tree(api_process)
                    else:
                        stop(api_process)
                    report['physical_serial_opens'] = int(physical_attempts.exists())
    except Exception as error:
        report['error'] = str(error)
        raise
    finally:
        (evidence / 'results.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    print('PREPARE_TAB_RETURN_VERIFIED')


if __name__ == '__main__':
    main()
