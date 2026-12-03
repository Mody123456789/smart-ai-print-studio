"""Verify real Orca startup with the SmartPrint plugin and isolated services.

Only inspects windows belonging to the process started here; screenshots use
PrintWindow or the owned WebView2 CDP target, never the desktop.
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import base64
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.config.app_settings import DEFAULT_SETTINGS
from launcher.orca_profile import bootstrap_native_profile, _read_config
from launcher.orca_plugin import install_device_page
from backend.slicer.orca_cli import locate_orca


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def get_json(url):
    with urllib.request.urlopen(url, timeout=2) as response:
        return json.load(response)


def cdp(url, method, params=None):
    import websocket
    connection = websocket.create_connection(url, timeout=15, suppress_origin=True)
    try:
        connection.send(json.dumps({'id':1,'method':method,'params':params or {}}))
        while True:
            response = json.loads(connection.recv())
            if response.get('id') == 1:
                assert 'error' not in response, response
                return response['result']
    finally:
        connection.close()


def wait_for(predicate, timeout=60, description='condition'):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(.2)
    raise AssertionError(f'Timed out waiting for {description}')


USER = ctypes.WinDLL('user32', use_last_error=True)
CALLBACK = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
USER.EnumWindows.argtypes = [CALLBACK, wintypes.LPARAM]
USER.EnumChildWindows.argtypes = [wintypes.HWND, CALLBACK, wintypes.LPARAM]
USER.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
USER.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
USER.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
USER.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
USER.IsWindowVisible.argtypes = [wintypes.HWND]
USER.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


def windows(pid, parent=None):
    output = []
    @CALLBACK
    def visit(hwnd, _):
        owner = wintypes.DWORD()
        USER.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value != pid:
            return True
        title, kind, rect = ctypes.create_unicode_buffer(2048), ctypes.create_unicode_buffer(256), wintypes.RECT()
        USER.GetWindowTextW(hwnd, title, len(title))
        USER.GetClassNameW(hwnd, kind, len(kind))
        USER.GetWindowRect(hwnd, ctypes.byref(rect))
        output.append({'hwnd': int(hwnd), 'title': title.value, 'class': kind.value,
                       'visible': bool(USER.IsWindowVisible(hwnd)),
                       'rect': [rect.left, rect.top, rect.right, rect.bottom]})
        return True
    if parent is None:
        USER.EnumWindows(visit, 0)
    else:
        USER.EnumChildWindows(parent, visit, 0)
    return output


def click_control(control):
    x = max(1, (control['rect'][2] - control['rect'][0]) // 2)
    y = max(1, (control['rect'][3] - control['rect'][1]) // 2)
    point = x | (y << 16)
    USER.PostMessageW(control['hwnd'], 0x0200, 0, point)
    USER.PostMessageW(control['hwnd'], 0x0201, 1, point)
    USER.PostMessageW(control['hwnd'], 0x0202, 0, point)


def capture_window(hwnd, path):
    import win32gui, win32ui
    from PIL import Image
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right-left, bottom-top
    source = win32gui.GetWindowDC(hwnd)
    dc = win32ui.CreateDCFromHandle(source)
    memory = dc.CreateCompatibleDC()
    bitmap = win32ui.CreateBitmap()
    bitmap.CreateCompatibleBitmap(dc, width, height)
    memory.SelectObject(bitmap)
    USER.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
    assert USER.PrintWindow(hwnd, memory.GetSafeHdc(), 2)
    content = bitmap.GetBitmapBits(True)
    Image.frombuffer('RGB', (width,height), content, 'raw','BGRX',0,1).save(path)
    win32gui.DeleteObject(bitmap.GetHandle())
    memory.DeleteDC(); dc.DeleteDC(); win32gui.ReleaseDC(hwnd, source)


def stop_owned(process):
    if process is not None and process.poll() is None:
        subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'], capture_output=True)
        process.wait(timeout=20)


def main():
    evidence = ROOT / 'docs/verification/orca-repair'
    evidence.mkdir(parents=True, exist_ok=True)
    run = ROOT / 'build/native-smoke-final' / time.strftime('%Y%m%d-%H%M%S')
    profile = run / 'profile'
    run.mkdir(parents=True, exist_ok=False)
    base = f'http://127.0.0.1:{free_port()}'
    debug = f'http://127.0.0.1:{free_port()}'
    settings = json.loads(json.dumps(DEFAULT_SETTINGS))
    settings.update(setup_completed=True,tutorial_completed=True)
    settings['printer']['auto_connect'] = False
    settings['ai']['enabled'] = False
    (run/'settings.json').write_text(json.dumps(settings),encoding='utf8')
    bootstrap_native_profile(profile, settings['printer'])
    install_device_page(profile, base+'/?mode=device')
    print('Native smoke: isolated Marlin presets generated',flush=True)
    env = os.environ.copy()
    env.update(SMARTPRINT_SETTINGS_PATH=str(run/'settings.json'), SMARTPRINT_UPLOAD_DIR=str(run/'uploads'),
               SMARTPRINT_DEVICE_URL=base+'/?mode=device', SMARTPRINT_DEVICE_PLUGIN='1',
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port='+debug.rsplit(':',1)[1],
               WEBVIEW2_USER_DATA_FOLDER=str(run/'webview2'))
    native = server = None
    result = {'profile':str(profile),'backend':base,'debug':debug,'success':False}
    try:
        with (evidence/'native-server.log').open('w',encoding='utf8') as server_log, \
             (evidence/'native-process.log').open('w',encoding='utf8') as native_log:
            server = subprocess.Popen([sys.executable,'-m','uvicorn','backend.api.server:app','--host','127.0.0.1',
                                      '--port',base.rsplit(':',1)[1],'--log-level','warning'],cwd=ROOT,env=env,
                                      stdout=server_log,stderr=server_log,creationflags=0x08000000)
            def server_ready():
                try: return get_json(base+'/api/status')
                except OSError: return False
            wait_for(server_ready,description='isolated backend')
            print('Native smoke: isolated backend ready',flush=True)
            exe = locate_orca()
            assert exe and Path(exe).is_file()
            result['exe'] = exe
            native = subprocess.Popen([exe,'--datadir',str(profile)],cwd=Path(exe).parent,env=env,
                                      stdout=native_log,stderr=native_log)
            result['pid'] = native.pid
            (evidence/'native-running.json').write_text(json.dumps(result,indent=2),encoding='utf8')
            def main_ready():
                assert native.poll() is None, f'Native process exited: {native.returncode}'
                return next((w for w in windows(native.pid) if w['visible'] and 'OrcaSlicer' in w['title']),None)
            main_window = wait_for(main_ready,timeout=180,description='native main window')
            print('Native smoke: native main window ready',flush=True)
            controls = []
            def tab_ready():
                nonlocal controls
                controls = windows(native.pid,main_window['hwnd'])
                return next((w for w in controls if w['visible'] and w['title']=='SmartPrint AI'),None)
            tab = wait_for(tab_ready,timeout=120,description='native SmartPrint tab')
            top = windows(native.pid)
            assert not any('wizard' in w['title'].lower() for w in top if w['visible']),top
            result['top_windows'] = top
            (evidence/'native-controls.json').write_text(json.dumps(controls,indent=2),encoding='utf8')
            result['native_tab'] = tab
            prepare = next(w for w in controls if w['visible'] and w['title']=='Prepare')
            click_control(prepare)
            time.sleep(1)
            capture_window(main_window['hwnd'],evidence/'native-prepare.png')
            click_control(tab)
            def debug_ready():
                try: return get_json(debug+'/json/version')
                except OSError: return False
            wait_for(debug_ready,description='owned WebView2 debug endpoint')
            def local_frame():
                targets = get_json(debug+'/json/list')
                return next((target for target in targets if target['url'].startswith(base)
                             and 'mode=device' in target['url']),None)
            frame = wait_for(local_frame,description='native plugin local device iframe')
            def loaded_device():
                evaluation = cdp(frame['webSocketDebuggerUrl'],'Runtime.evaluate',
                                 {'expression':'document.body ? document.body.innerText : ""','returnByValue':True})
                body = evaluation.get('result',{}).get('value','')
                (evidence/'native-frame-debug.json').write_text(json.dumps(evaluation,indent=2),encoding='utf8')
                return body if all(text in body for text in ('Live Vision','AI GUARD: DISABLED','STATE: CLOSED')) else None
            body = wait_for(loaded_device,description='native embedded SmartPrint device controls')
            result['device_frame_url'] = frame['url']
            result['device_text'] = body
            targets = get_json(debug+'/json/list')
            result['cdp_pages'] = [{'type':p['type'],'url':p['url']} for p in targets]
            parent = next(target for target in targets if target['id']==frame.get('parentId',frame['id']))
            screenshot = cdp(parent['webSocketDebuggerUrl'],'Page.captureScreenshot',{'format':'png','fromSurface':True})
            (evidence/'native-smartprint.png').write_bytes(base64.b64decode(screenshot['data']))
            print('Native smoke: live device controls rendered inside actual Orca plugin',flush=True)
            log_files = list((profile/'log').glob('*'))
            logs = '\n'.join(p.read_text(encoding='utf8',errors='replace') for p in log_files if p.is_file())
            matching = [line for line in logs.splitlines() if any(term in line for term in
                        ('SmartPrint','smartprint_device','plugin_loader::load','load_plugin_impl','run wizard'))]
            (evidence/'native-startup-extract.log').write_text('\n'.join(matching),encoding='utf8')
            assert 'run wizard...' not in logs
            for name in ('SmartPrint Marlin','SmartPrint Process','SmartPrint Filament'):
                assert f'select {name}, success' in logs, f'Native Orca did not select {name}'
            assert '[plugin_loader::load] SUCCESS' in logs
            assert '[load_plugin_impl] SUCCESS' in logs
            result['native_config'] = _read_config(profile/'OrcaSlicer.conf')
            result['success'] = True
    finally:
        if native is not None and native.poll() is None:
            result['final_top_windows'] = windows(native.pid)
            all_controls = {str(w['hwnd']):windows(native.pid,w['hwnd']) for w in result['final_top_windows']}
            (evidence/'native-final-controls.json').write_text(json.dumps(all_controls,indent=2),encoding='utf8')
        stop_owned(native)
        stop_owned(server)
        result['native_stopped'] = native is None or native.poll() is not None
        result['backend_stopped'] = server is None or server.poll() is not None
        (evidence/'native-results.json').write_text(json.dumps(result,indent=2),encoding='utf8')
    print('ORCA_NATIVE_STARTUP_VERIFIED')


if __name__=='__main__':
    main()
