"""Verify the user's SmartPrint UI with real headless Orca and isolated state.

Run after rebuilding frontend/dist. Evidence goes to docs/verification/marlin-workflow.
Prepare, slice, support, preview and downloads use actual geometry and Orca output.
Device/serial checks use explicit software simulation. One labelled HTTP error is
injected to verify UI failure handling; no physical serial connection is permitted.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import posixpath
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error
import zipfile
import xml.etree.ElementTree as ET

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def boxes(items):
    triangles = []
    faces = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4),
             (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    for x, y, z, size in items:
        vertices = [(x+dx*size, y+dy*size, z+dz*size)
                    for dx, dy, dz in [(0,0,0),(1,0,0),(1,1,0),(0,1,0),
                                      (0,0,1),(1,0,1),(1,1,1),(0,1,1)]]
        for face in faces:
            triangles.append(struct.pack('<12fH', 0,0,0, *(v for i in face for v in vertices[i]), 0))
    return b'SmartPrint regression'.ljust(80,b'\0') + struct.pack('<I',len(triangles)) + b''.join(triangles)


def overhang():
    """One watertight L extrusion: 16mm shelf, no invented support geometry."""
    profile = [(0,0), (4,0), (4,12), (20,12), (20,16), (0,16)]
    vertices = [(x,y,z) for y in (0,8) for x,z in profile]
    cap = [(0,1,2), (0,2,5), (2,3,4), (2,4,5)]
    faces = cap + [(a+6,c+6,b+6) for a,b,c in cap]
    for i in range(6):
        j=(i+1)%6
        faces.extend([(i,i+6,j+6),(i,j+6,j)])
    return (b'SmartPrint closed L overhang'.ljust(80,b'\0') + struct.pack('<I',len(faces)) +
            b''.join(struct.pack('<12fH',0,0,0,*(v for i in face for v in vertices[i]),0) for face in faces))


def api(page, base, path, *, body=None, method='GET'):
    response=page.request.fetch(base+path, method=method, data=body)
    return response, response.json()


def wait_api(page, base, path, predicate, timeout=15):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        response,value=api(page,base,path)
        assert response.ok, (path,response.status,value)
        if predicate(value):
            return value
        page.wait_for_timeout(100)
    raise AssertionError(f'Timed out waiting for API condition: {path}')


def support_workflow(page, picker, responses, evidence):
    """Toggle real automatic support controls on a new plate, slice and export."""
    page.get_by_role('button',name='Prepare',exact=True).click()
    page.locator('button[title="Add Plate"]').click()
    page.wait_for_function('window.__sceneSnapshot.activePlateId === 3')
    picker.set_input_files({'name':'support_overhang.stl','mimeType':'model/stl','buffer':overhang()})
    page.wait_for_function("window.__sceneSnapshot.objects.some(o=>o.name==='support_overhang.stl')")
    page.get_by_role('button',name='Global',exact=True).click()
    page.get_by_role('button',name='Support',exact=True).click()

    def param(label):
        return page.get_by_text(label,exact=True).locator('..').locator('..')

    proof=[]
    for name,enabled,kind in [('disabled',False,'normal(auto)'),
                              ('normal',True,'normal(auto)'),('tree',True,'tree(auto)')]:
        if name!='disabled':
            page.get_by_role('button',name='Prepare',exact=True).click()
            page.get_by_role('button',name='Support',exact=True).click()
        param('Enable support').locator('input[type=checkbox]').set_checked(enabled)
        param('Type').locator('select').select_option(kind)
        page.screenshot(path=str(evidence/f'support-{name}-prepare.png'))
        count=len(responses)
        with page.expect_response(lambda response: response.url.endswith('/api/slicer/advanced_slice'),timeout=120000) as pending:
            page.locator('button[title="Slice plate with active preset"]').click()
        response=pending.value
        assert response.ok, (response.status,response.text())
        result=response.json()
        assert result.get('success') is True and result['total_layers']>30,result
        expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=120000)
        expect(page.locator('button[title="Slice plate with active preset"]')).to_be_enabled(timeout=120000)
        assert len(responses)==count+1
        assert result['config_applied']['support_enabled'] is enabled
        assert result['config_applied']['support_type']==kind
        paths=[segment for layer in result['layers_metadata'] for segment in layer['paths']['support']]
        assert bool(paths) is enabled,(name,len(paths))
        if enabled:
            assert len(paths)>100,(name,len(paths))
        page.screenshot(path=str(evidence/f'support-{name}-preview.png'))
        with page.expect_download() as pending_download:
            page.get_by_role('button',name='Export G-code file',exact=True).first.click()
        output=evidence/f'support-{name}.gcode'
        pending_download.value.save_as(output)
        text=output.read_text(encoding='utf8')
        assert 'generated by OrcaSlicer' in text
        assert (';TYPE:Support' in text) is enabled
        assert bool(re.search(r'^G[123]\s.*\bE[-\d.]',text,re.M)), 'No genuine extrusion moves'
        proof.append({'support_type':kind,'enabled':enabled,'support_segments':len(paths),
                      'total_layers':result['total_layers'],'gcode':output.name,
                      'size_bytes':output.stat().st_size})
    return proof


def device_workflow(page,base,evidence):
    """Actual UI + explicit simulator. The one injected HTTP error is labelled."""
    page.get_by_role('button',name='Device',exact=True).click()
    response,state=api(page,base,'/api/status')
    assert response.ok and state['printer_state'] in ('CLOSED','DISCONNECTED'),state
    assert state.get('simulator') is False,state
    for label in ('Axis motion controls','Heaters and fan controls'):
        group=page.get_by_role('group',name=label)
        expect(group).to_have_attribute('disabled','')
        controls=group.locator('input, button, select')
        assert controls.count()>0,label
        assert all(control.is_disabled() for control in controls.all()),label
    page.screenshot(path=str(evidence/'device-disconnected.png'))

    # This request must fail before enqueueing anything while disconnected.
    response,rejected=api(page,base,'/api/printer/command',method='POST',body={'command':'M115'})
    assert response.status==409 and rejected.get('success') is not True,(response.status,rejected)

    # Real dialog, with a deliberately failing discovery response; no COM port is submitted.
    def discovery_error(route):
        route.fulfill(status=503,content_type='application/json',body=json.dumps({'detail':'Verification: serial discovery unavailable'}))
    page.route('**/api/serial/ports',discovery_error)
    page.locator('[data-tour="nav-connect"]').click()
    dialog=page.get_by_role('dialog',name='Connect USB printer',exact=True)
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role('alert')).to_contain_text('HTTP 503')
    expect(dialog.get_by_role('button',name='Connect',exact=True)).to_be_disabled()
    expect(dialog.get_by_label('Firmware baud rate')).to_be_enabled()
    dialog.get_by_label('Firmware baud rate').select_option('250000')
    assert dialog.get_by_label('Firmware baud rate').input_value()=='250000'
    page.screenshot(path=str(evidence/'usb-dialog-discovery-error.png'))
    dialog.get_by_role('button',name='Close printer connection',exact=True).click()
    page.unroute('**/api/serial/ports',discovery_error)

    # Refresh actual serial discovery read-only. The script never chooses a port.
    page.locator('[data-tour="nav-connect"]').click()
    dialog=page.get_by_role('dialog',name='Connect USB printer',exact=True)
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role('button',name='Connect',exact=True)).to_be_disabled()
    dialog.get_by_role('button',name='Close printer connection',exact=True).click()

    page.locator('[data-tour="nav-serial"]').click()
    monitor=page.get_by_role('dialog',name='Live Marlin Serial Monitor',exact=True)
    expect(monitor).to_be_visible()
    command=monitor.get_by_role('textbox',name='Marlin G-code command',exact=True)
    command.fill('M115')
    expect(monitor.get_by_role('button',name='Send',exact=True)).to_be_disabled()
    monitor.get_by_role('button',name='Close Serial Monitor',exact=True).click()

    # Explicitly select software simulation. No heater, axis, homing, or print command.
    response,connected=api(page,base,'/api/printer/connect',method='POST',body={'simulator':True,'baudrate':115200})
    assert response.ok and connected.get('success') is True and connected.get('simulator') is True,connected
    wait_api(page,base,'/api/status',lambda data: data['printer_state']=='OPERATIONAL' and data['simulator'] is True)
    expect(page.get_by_text('SIMULATOR — telemetry is simulated',exact=True)).to_be_visible(timeout=15000)
    page.locator('[data-tour="nav-serial"]').click()
    monitor=page.get_by_role('dialog',name='Live Marlin Serial Monitor',exact=True)
    command=monitor.get_by_role('textbox',name='Marlin G-code command',exact=True)
    command.fill('M115')

    # Labelled transport fault proves failed sends retain their command and show an error.
    def command_error(route):
        route.fulfill(status=503,content_type='application/json',body=json.dumps({'success':False,'error':'Verification: command service unavailable'}))
    page.route('**/api/printer/command',command_error)
    expect(monitor.get_by_role('button',name='Send',exact=True)).to_be_enabled(timeout=15000)
    monitor.get_by_role('button',name='Send',exact=True).click()
    expect(monitor.get_by_role('alert')).to_contain_text(re.compile('not accepted|unavailable|failed',re.I))
    assert command.input_value()=='M115'
    page.screenshot(path=str(evidence/'serial-injected-http-error.png'))
    page.unroute('**/api/printer/command',command_error)
    response,log_before=api(page,base,'/api/serial/logs?limit=1000')
    assert response.ok
    cursor=log_before.get('last_seq',log_before.get('stats',{}).get('last_seq',0))
    with page.expect_response(lambda response: response.url.endswith('/api/printer/command')) as pending:
        monitor.get_by_role('button',name='Send',exact=True).click()
    response=pending.value
    assert response.ok and response.json().get('status')=='queued' and response.json().get('command')=='M115',response.text()
    expect(command).to_have_value('')
    log_data=wait_api(page,base,f'/api/serial/logs?since_seq={cursor}&limit=1000',lambda data:
        any(entry.get('direction')=='TX' and 'M115' in entry.get('message','') for entry in data.get('logs',[])) and
        any(entry.get('direction')=='RX' and 'FIRMWARE_NAME:' in entry.get('message','') for entry in data.get('logs',[])))
    transmitted=next(entry['message'] for entry in log_data['logs'] if entry.get('direction')=='TX' and 'M115' in entry.get('message',''))
    expect(monitor).to_contain_text(transmitted,timeout=15000)
    page.screenshot(path=str(evidence/'serial-simulator-m115.png'))
    with page.expect_download() as pending_log:
        monitor.get_by_role('link',name='Export .log',exact=True).click()
    exported=evidence/'simulator-serial.log'
    pending_log.value.save_as(exported)
    text=exported.read_text(encoding='utf8')
    assert 'M115' in text and 'FIRMWARE_NAME:' in text and 'TX' in text and 'RX' in text
    assert 'SIMULATOR' in text.upper() or 'mock' in text.lower(), 'Export must identify simulated telemetry'
    seqs=[entry['seq'] for entry in log_data['logs']]
    assert seqs==sorted(set(seqs)),seqs
    monitor.get_by_role('button',name='Close Serial Monitor',exact=True).click()
    response,disconnected=api(page,base,'/api/printer/disconnect',method='POST',body={})
    assert response.ok,disconnected
    wait_api(page,base,'/api/status',lambda data:data['printer_state'] in ('CLOSED','DISCONNECTED'))
    return {'simulated':True,'physical_port_selected':False,'disconnected_command_http':409,
            'discovery_http_error':'injected 503','send_http_error':'injected 503',
            'successful_command':'M115','serial_log':exported.name,'new_log_entries':len(seqs)}


def print_workflow(page,base,evidence,filename):
    """Print the actual selected Orca file through UI, using the explicit simulator."""
    actions=[]

    def record(action,response):
        actions.append({'action':action,'http_status':response.status,'response':response.json()})
    preview_tab=page.get_by_role('button',name='Preview',exact=True)
    device_tab=page.get_by_role('button',name='Device',exact=True)
    preview_tab.click()
    expect(preview_tab).to_have_attribute('data-active','true')
    print_button=page.get_by_role('button',name='Print to Marlin Device',exact=True)
    expect(print_button).to_be_visible()
    # The selected file must be the exact genuine tree-support output already checked.
    with page.expect_download() as pending_download:
        page.get_by_role('button',name='Export G-code file',exact=True).first.click()
    assert pending_download.value.suggested_filename==filename
    selected=evidence/'print-selected.gcode'
    pending_download.value.save_as(selected)
    assert selected.read_bytes()==(evidence/'support-tree.gcode').read_bytes()

    def is_print(response):
        return response.request.method=='POST' and '/api/files/print/' in response.url

    with page.expect_response(is_print) as pending:
        print_button.click()
    response=pending.value
    record('print_disconnected',response)
    rejected=response.json()
    assert response.status==409,(response.status,rejected)
    expect(page.get_by_role('alert')).to_contain_text(rejected['detail'])
    expect(preview_tab).to_have_attribute('data-active','true')
    expect(device_tab).to_have_attribute('data-active','false')
    page.screenshot(path=str(evidence/'print-disconnected-error.png'))
    page.get_by_role('button',name='Dismiss application error',exact=True).click()

    # Explicit simulator opt-in. The serial-constructor guard still denies all hardware.
    response,connected=api(page,base,'/api/printer/connect',method='POST',body={'simulator':True,'baudrate':115200})
    assert response.ok and connected.get('success') is True and connected.get('simulator') is True,connected
    wait_api(page,base,'/api/status',lambda data:data['printer_state']=='OPERATIONAL' and data['simulator'] is True)
    with page.expect_response(is_print) as pending:
        print_button.click()
    response=pending.value
    record('print_start',response)
    started=response.json()
    assert response.status==200 and started.get('status')=='started', (response.status,started)
    assert started['filename']==filename and started['state']=='PRINTING',started
    assert started['lines']>1000,started
    printing=wait_api(page,base,'/api/status',lambda data:data['printer_state']=='PRINTING')
    assert printing['simulator'] is True and printing['job']['filename']==filename,printing
    assert printing['job']['completion']<100,printing['job']
    expect(device_tab).to_have_attribute('data-active','true',timeout=15000)
    pause=page.get_by_role('button',name='Pause',exact=True)
    expect(pause).to_be_visible(timeout=15000)
    page.screenshot(path=str(evidence/'print-simulator-started.png'))

    with page.expect_response(lambda response:response.url.endswith('/api/printer/pause')) as pending:
        pause.click()
    response=pending.value
    record('pause',response)
    paused=response.json()
    assert response.status==200 and paused.get('state')=='PAUSED' and paused.get('status')=='paused',paused
    pause_state=wait_api(page,base,'/api/status',lambda data:data['printer_state']=='PAUSED')
    resume=page.get_by_role('button',name='Resume',exact=True)
    expect(resume).to_be_visible(timeout=15000)
    page.screenshot(path=str(evidence/'print-simulator-paused.png'))
    with page.expect_response(lambda response:response.url.endswith('/api/printer/resume')) as pending:
        resume.click()
    response=pending.value
    record('resume',response)
    resumed=response.json()
    assert response.status==200 and resumed.get('state')=='PRINTING' and resumed.get('status')=='resumed',resumed
    wait_api(page,base,'/api/status',lambda data:data['printer_state']=='PRINTING')
    expect(pause).to_be_visible(timeout=15000)

    response,before=api(page,base,'/api/serial/logs?limit=1000')
    assert response.ok
    cursor=before.get('last_seq',before.get('stats',{}).get('last_seq',0))
    with page.expect_response(lambda response:response.url.endswith('/api/printer/cancel')) as pending:
        page.get_by_role('button',name='Stop',exact=True).click()
    response=pending.value
    record('cancel',response)
    cancelled=response.json()
    assert response.status==200 and cancelled.get('state')=='CANCELLING' and cancelled.get('status')=='cancelling',cancelled
    samples=[cancelled['state']]
    deadline=time.monotonic()+20
    while time.monotonic()<deadline:
        response,status=api(page,base,'/api/status')
        assert response.ok and status['simulator'] is True,status
        samples.append(status['printer_state'])
        if status['printer_state']=='OPERATIONAL':
            break
        assert status['printer_state']=='CANCELLING',status
        page.wait_for_timeout(20)
    else:
        raise AssertionError(f'Cancellation never finished: {samples}')
    assert status['job']['completion']<100,'Cancelled print was falsely marked complete'

    response,cancel_logs=api(page,base,f'/api/serial/logs?since_seq={cursor}&limit=1000')
    assert response.ok
    entries=cancel_logs['logs']
    tx=[entry for entry in entries if entry.get('direction')=='TX']
    shutdown=['M410','M104 S0','M140 S0','M107','M400']
    sent=[entry.get('gcode') for entry in tx]
    assert all(command in sent for command in shutdown),sent
    fence=next(entry for entry in tx if entry.get('gcode')=='M400')
    ack=next((entry for entry in entries if entry.get('direction')=='RX' and
              entry.get('line_number')==fence['line_number'] and entry['message'].lower().startswith('ok')),None)
    assert ack is not None and ack['seq']>fence['seq'],(fence,entries)
    settled=next((entry for entry in entries if 'Print cancelled; heater-off commands acknowledged' in entry['message']),None)
    assert settled is not None and settled['seq']>ack['seq'],entries
    expect(pause).to_have_count(0,timeout=15000)
    page.screenshot(path=str(evidence/'print-simulator-cancelled.png'))
    # Preserve the actual numbered shutdown and M400 acknowledgement for independent review.
    exported=evidence/'simulator-print-cancel.log'
    response=page.request.get(base+'/api/serial/logs/export')
    assert response.ok
    exported.write_bytes(response.body())
    assert 'SIMULATOR' in exported.read_text(encoding='utf8').upper()
    response,disconnected=api(page,base,'/api/printer/disconnect',method='POST',body={})
    assert response.ok,disconnected
    wait_api(page,base,'/api/status',lambda data:data['printer_state'] in ('CLOSED','DISCONNECTED'))
    return {'simulated':True,'selected_gcode':filename,'queued_gcode_lines':started['lines'],
            'ui_action_count':len(actions),'ui_actions':actions,
            'disconnected_print_http':409,'failed_print_retained_tab':'preview',
            'start_http':200,'pause_http':200,'resume_http':200,'cancel_http':200,
            'state_sequence':['PRINTING','PAUSED','PRINTING',*samples],
            'paused_current_line':pause_state['job']['current_line'],
            'completion_at_cancel':status['job']['completion'],'shutdown_commands':shutdown,
            'm400_line_number':fence['line_number'],'m400_tx_seq':fence['seq'],
            'm400_ack_seq':ack['seq'],'cancel_settled_seq':settled['seq'],'serial_log':exported.name}


def inspect_project(path: Path, *, sliced: bool):
    """Inspect downloaded native data, not its extension or response metadata."""
    assert zipfile.is_zipfile(path), f'{path.name} is not a ZIP/3MF archive'
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None, f'{path.name} contains corrupt ZIP members'
        names = archive.namelist()
        assert '[Content_Types].xml' in names
        model_names = [name for name in names if name.endswith('.model')]
        settings = [name for name in names if 'project_settings' in name]
        assert model_names and settings, names
        documents = {name: ET.fromstring(archive.read(name)) for name in model_names}
        triangles = 0
        vertices = 0
        for name in model_names:
            root = documents[name]
            triangles += sum(1 for node in root.iter() if node.tag.rsplit('}', 1)[-1] == 'triangle')
            vertices += sum(1 for node in root.iter() if node.tag.rsplit('}', 1)[-1] == 'vertex')
        assert triangles > 0 and vertices > 0, (triangles, vertices, model_names)
        def transform(point, text):
            if not text:
                return point
            m = [float(value) for value in text.split()]
            assert len(m) == 12, text
            return tuple(sum(point[j]*m[j*3+i] for j in range(3))+m[9+i] for i in range(3))
        def resolve(document_name, object_id, stack=()):
            key = (document_name, object_id)
            assert key not in stack, f'Cyclic 3MF component: {key}'
            root = documents[document_name]
            node = next(node for node in root.findall('{*}resources/{*}object') if node.get('id') == object_id)
            points = [tuple(float(vertex.get(axis)) for axis in ('x','y','z'))
                      for vertex in node.findall('{*}mesh/{*}vertices/{*}vertex')]
            for component in node.findall('{*}components/{*}component'):
                component_path = next((value for key,value in component.attrib.items()
                                       if key.rsplit('}',1)[-1] == 'path'), None)
                target = document_name if not component_path else (
                    component_path.lstrip('/') if component_path.startswith('/') else
                    posixpath.normpath(posixpath.join(posixpath.dirname(document_name), component_path)))
                points.extend(transform(point,component.get('transform')) for point in
                              resolve(target,component.get('objectid'),stack+(key,)))
            return points
        main_model = '3D/3dmodel.model'
        world_points = []
        for item in documents[main_model].findall('{*}build/{*}item'):
            world_points.extend(transform(point,item.get('transform')) for point in resolve(main_model,item.get('objectid')))
        assert world_points, '3MF build has no instantiated geometry'
        bounds = {'min': [min(point[axis] for point in world_points) for axis in range(3)],
                  'max': [max(point[axis] for point in world_points) for axis in range(3)]}
        project_settings = json.loads(archive.read(settings[0]))
        assert project_settings.get('gcode_flavor') in ('marlin', 'marlin2'), project_settings.get('gcode_flavor')
        gcode_names = [name for name in names if name.lower().endswith('.gcode')]
        assert bool(gcode_names) is sliced, (sliced, gcode_names)
        for name in gcode_names:
            content = archive.read(name).decode('utf8')
            assert 'generated by OrcaSlicer' in content, name
            assert '\nG1 ' in content and 'LAYER_CHANGE' in content, name
        return {'filename': path.name, 'size_bytes': path.stat().st_size,
                'models': model_names, 'settings': settings, 'triangles': triangles,
                'vertices': vertices, 'embedded_gcode': gcode_names,
                'gcode_flavor': project_settings['gcode_flavor'],'world_bounds':bounds}


def main():
    evidence = ROOT / 'docs' / 'verification' / 'marlin-workflow'
    evidence.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='smartprint_marlin_verification_') as temporary:
        temp = Path(temporary)
        env = os.environ.copy()
        env['LOCALAPPDATA'] = str(temp / 'local-app-data')
        env['APPDATA'] = str(temp / 'roaming-app-data')
        env['SMARTPRINT_SETTINGS_PATH'] = str(temp / 'settings.json')
        # Seed before imports: no saved port, auto-connect, camera, or user state.
        (temp / 'settings.json').write_text(json.dumps({
            'setup_completed': True, 'tutorial_completed': True,
            'printer': {'connection': 'serial', 'port': None, 'baudrate': 115200,
                        'auto_connect': False, 'bed_x': 250, 'bed_y': 210,
                        'bed_z': 210, 'nozzle_diameter': .4},
            'ai': {'enabled': False}, 'camera': {'id': 0},
        }), encoding='utf8')
        env['SMARTPRINT_UPLOAD_DIR'] = str(temp / 'uploads')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
        base = f'http://127.0.0.1:{port}'
        with (evidence/'server.log').open('w',encoding='utf8') as log:
            # A denied-at-constructor guard makes accidentally opening real COM
            # impossible, even if a future UI regression attempts auto-connect.
            physical_attempts = temp / 'physical-serial-attempts.log'
            guarded_server = (
                'import serial, uvicorn; from pathlib import Path\n'
                f'attempts = Path({str(physical_attempts)!r})\n'
                'def deny_physical(*args, **kwargs):\n'
                '    attempts.write_text("Physical serial open was attempted", encoding="utf8")\n'
                '    raise RuntimeError("Physical serial is disabled during UI verification")\n'
                'serial.Serial = deny_physical\n'
                f'uvicorn.run("backend.api.server:app", host="127.0.0.1", port={port}, log_level="warning")\n'
            )
            server = subprocess.Popen([sys.executable, '-c', guarded_server],
                                      cwd=ROOT, env=env, stdout=log, stderr=log)
            try:
                deadline = time.monotonic()+45
                while True:
                    try:
                        urllib.request.urlopen(base+'/api/status',timeout=1).close();break
                    except OSError:
                        if server.poll() is not None or time.monotonic()>deadline:
                            raise RuntimeError('Isolated server did not start; see server.log')
                        time.sleep(.2)
                req = urllib.request.Request(base+'/api/app/settings',
                      data=json.dumps({'setup_completed':True,'tutorial_completed':True}).encode(),
                      headers={'Content-Type':'application/json'},method='PUT')
                urllib.request.urlopen(req,timeout=5).close()
                with sync_playwright() as p:
                    browser = p.chromium.launch(headless=True)
                    page = browser.new_page(viewport={'width':1440,'height':960},accept_downloads=True)
                    try:
                        errors=[]; requests=[]; responses=[]; failed_slice_requests=[]
                        native_requests=[]; connect_requests=[]
                        page.on('request', lambda request: native_requests.append(request.url)
                                if '/api/app/native' in request.url else None)
                        page.on('request', lambda request: connect_requests.append(request.post_data_json)
                                if request.url.endswith('/api/printer/connect') else None)
                        page.on('pageerror',lambda exc: errors.append(str(exc)))
                        page.on('request',lambda request: requests.append(request.post_data_json)
                                if request.url.endswith('/api/slicer/advanced_slice') else None)
                        page.on('response',lambda response: responses.append(response)
                                if response.url.endswith('/api/slicer/advanced_slice') else None)
                        page.on('requestfailed',lambda request: failed_slice_requests.append(
                                {'url':request.url,'failure':request.failure})
                                if request.url.endswith('/api/slicer/advanced_slice') else None)
                        page.goto(base,wait_until='networkidle')
                        page.locator('button[title*="Add Model"]').first.wait_for(timeout=20000)
                        assert page.get_by_role('button', name='Open OrcaSlicer', exact=True).count() == 0
                        picker=page.locator('input[type=file]').first
                        picker.set_input_files([
                            {'name':'small_a.stl','mimeType':'model/stl','buffer':boxes([(0,0,0,4)])},
                            {'name':'small_b.stl','mimeType':'model/stl','buffer':boxes([(0,0,0,6)])}])
                        page.wait_for_function('window.__sceneSnapshot?.objects.length === 2')
                        page.evaluate("""(bytes) => {
                          const dt = new DataTransfer();
                          dt.items.add(new File([new Uint8Array(bytes)], 'dropped.stl', {type:'model/stl'}));
                          document.body.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
                        }""",list(boxes([(0,0,0,5)])))
                        page.wait_for_function('window.__sceneSnapshot.objects.length === 3')
                        assert page.url == base+'/'
                        picker.set_input_files({'name':'three_shells.stl','mimeType':'model/stl',
                            'buffer':boxes([(0,0,10,4),(9,0,20,4),(18,0,30,4)])})
                        page.wait_for_function('window.__sceneSnapshot.objects.length === 4')
                        page.locator('button[title="Split to Objects"]').click()
                        page.wait_for_function('window.__sceneSnapshot.objects.length === 6')
                        assert page.evaluate('window.__sceneSnapshot.objects.filter(o=>o.selected).length')==1
                        grounded=page.evaluate("""() => window.__sceneObjects.filter(m=>m.name.includes('three_shells')).map(m=>{
                          m.updateMatrixWorld(true);m.geometry.computeBoundingBox();
                          return m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld).min.y;
                        })""")
                        assert len(grounded)==3 and all(abs(z)<.001 for z in grounded),grounded
                        # Selecting a different tree entry must not select the group.
                        page.get_by_role('button',name='Objects',exact=True).click()
                        page.get_by_role('button',name='small_a.stl',exact=True).click()
                        assert page.evaluate('window.__sceneSnapshot.objects.filter(o=>o.selected).map(o=>o.name)')==['small_a.stl']
                        page.screenshot(path=str(evidence/'split-objects.png'))
                        page.locator('button[title="Add Plate"]').click()
                        page.wait_for_function('window.__sceneSnapshot.activePlateId === 2')
                        picker.set_input_files({'name':'plate_two.stl','mimeType':'model/stl','buffer':boxes([(0,0,0,3)])})
                        page.wait_for_function('window.__sceneSnapshot.objects.length === 7')
                        # Move through the actual tool UI; slicing/export must retain that edit.
                        page.locator('button[title="Move Object (M)"]').click()
                        page.get_by_text('X (mm)',exact=True).locator('..').locator('input').fill('11')
                        page.wait_for_function('window.__modelTransform.position.x === 11')
                        moved_bounds=page.evaluate("""() => {
                          const m=window.__modelMesh;m.updateMatrixWorld(true);m.geometry.computeBoundingBox();
                          const b=m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
                          return {min_x:b.min.x,max_x:b.max.x,min_z:b.min.y,max_z:b.max.y};
                        }""")
                        page.locator('button[title="Move Object (M)"]').click()
                        page.locator('button[title="Slice plate with active preset"]').click()
                        page.locator('[data-tour="preview-layer-slider"]').wait_for(timeout=90000)
                        assert len(requests)==1 and len(responses)==1, (
                            len(requests),len(responses),failed_slice_requests)
                        assert responses[0].ok, (responses[0].status,responses[0].text())
                        results=[response.json() for response in responses]
                        assert len(results)==1
                        assert results[0]['total_layers'] < 25, results[0]['total_layers']
                        assert results[0]['dimensions']['width'] < 20,results[0]['dimensions']
                        assert results[0]['engine'].lower().find('orca')>=0
                        assert abs(results[0]['dimensions']['min_x']-moved_bounds['min_x']) < .6,(results[0]['dimensions'],moved_bounds)
                        page.screenshot(path=str(evidence/'plate-preview.png'))
                        with page.expect_download() as download:
                            page.get_by_role('button',name='Export G-code file',exact=True).first.click()
                        gcode=evidence/'plate-two.gcode';download.value.save_as(gcode)
                        assert 'generated by OrcaSlicer' in gcode.read_text(encoding='utf8')
                        # Save must download an actual editable native project archive.
                        with page.expect_download(timeout=90000) as project_download:
                            page.locator('button[title="Save Project (Ctrl+S)"]').click()
                        project=evidence/'plate-two-project.3mf'
                        project_download.value.save_as(project)
                        project_report=inspect_project(project,sliced=False)
                        for report in (project_report,):
                            assert abs(report['world_bounds']['min'][0]-moved_bounds['min_x']) < .001,(report,moved_bounds)
                            assert abs(report['world_bounds']['max'][0]-moved_bounds['max_x']) < .001,(report,moved_bounds)
                        # The sliced export must embed real Orca G-code, not just a model.
                        page.locator('button[title="Output Options"]').click()
                        with page.expect_download(timeout=90000) as sliced_download:
                            page.get_by_role('button',name='Export plate sliced file (.3mf)',exact=True).click()
                        sliced_project=evidence/'plate-two-sliced.3mf'
                        sliced_download.value.save_as(sliced_project)
                        sliced_report=inspect_project(sliced_project,sliced=True)
                        assert abs(sliced_report['world_bounds']['min'][0]-moved_bounds['min_x']) < .001,(sliced_report,moved_bounds)
                        page.locator('button[title="Slice Options"]').click()
                        page.get_by_role('button',name='Slice all',exact=True).click()
                        slice_button=page.locator('button[title="Slice plate with active preset"]')
                        expect(slice_button).to_be_disabled(timeout=15000)
                        expect(slice_button).to_be_enabled(timeout=90000)
                        assert len(requests)==3 and len(responses)==3, (
                            len(requests),len(responses),failed_slice_requests,
                            [(response.status,response.ok) for response in responses])
                        assert all(response.ok for response in responses), [
                            (response.status,response.text()) for response in responses if not response.ok]
                        results=[response.json() for response in responses]
                        assert len(results)==3,(len(requests),len(results),failed_slice_requests)
                        assert results[1]['total_layers'] != results[2]['total_layers']
                        # Changing the preview plate must also select its exported G-code.
                        plate_picker=page.get_by_role('combobox',name='Preview plate',exact=True)
                        plate_picker.wait_for(timeout=15000)
                        plate_selections=[]
                        for plate_id,result in enumerate(results[1:],start=1):
                            plate_picker.select_option(value=result['filename'])
                            page.wait_for_function('(layers) => document.body.innerText.includes(`${layers} layers`)',arg=result['total_layers'])
                            with page.expect_download() as plate_download:
                                page.get_by_role('button',name='Export G-code file',exact=True).first.click()
                            downloaded=plate_download.value
                            assert downloaded.suggested_filename==result['filename'], (downloaded.suggested_filename,result['filename'])
                            selected_gcode=evidence/f'preview-plate-{plate_id}.gcode'
                            downloaded.save_as(selected_gcode)
                            assert 'generated by OrcaSlicer' in selected_gcode.read_text(encoding='utf8')
                            plate_selections.append({'plate_id':plate_id,'filename':downloaded.suggested_filename,
                                                     'total_layers':result['total_layers']})
                        support_report=support_workflow(page,picker,responses,evidence)
                        device_report=device_workflow(page,base,evidence)
                        print_report=print_workflow(page,base,evidence,responses[-1].json()['filename'])
                        assert not native_requests,native_requests
                        assert not physical_attempts.exists(),'A physical serial open was attempted'
                        assert all(request.get('simulator') is True for request in connect_requests),connect_requests
                        assert len(browser.contexts[0].pages)==1,'An external browser window was opened'
                        assert not errors,errors
                        final_objects=page.evaluate('window.__sceneSnapshot.objects.map(o=>({name:o.name,plate_id:o.plateId}))')
                        assert len(final_objects)==8,final_objects
                        report={'scene_objects_total':len(final_objects),'scene_objects':final_objects,
                                'split_objects':len(grounded),'grounded_z':grounded,
                                'slice_requests':len(requests),'layer_counts':[response.json()['total_layers'] for response in responses],
                                'transformed_mesh_bounds':moved_bounds,'project_export':project_report,'sliced_project_export':sliced_report,
                                'preview_plate_selections':plate_selections,'supports':support_report,
                                'device_and_serial':device_report,'print_lifecycle':print_report,
                                'native_handoffs':native_requests,
                                'physical_serial_opens':0,'state_isolated':True,
                                'ui_title':page.title(),'page_errors':errors}
                        (evidence/'ui-results.json').write_text(json.dumps(report,indent=2),encoding='utf8')
                    except Exception:
                        page.screenshot(path=str(evidence/'failure.png'))
                        (evidence/'failure-dom.txt').write_text(page.locator('body').inner_text(),encoding='utf8')
                        raise
                    finally:
                        browser.close()
                print('SMARTPRINT_MARLIN_WORKFLOW_VERIFIED')
            except Exception:
                if 'page' in locals() and not page.is_closed():
                    try:
                        page.screenshot(path=str(evidence/'failure.png'))
                        (evidence/'failure-dom.txt').write_text(page.locator('body').inner_text(),encoding='utf8')
                    except Exception:
                        pass
                raise
            finally:
                server.terminate()
                try:server.wait(timeout=15)
                except subprocess.TimeoutExpired:server.kill();server.wait(timeout=5)


if __name__=='__main__':main()
