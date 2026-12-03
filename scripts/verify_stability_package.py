"""Compare current analysis/API code and UI with the actual frozen executable."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from PyInstaller.archive.readers import CArchiveReader


ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / 'dist/stability-update/SmartPrintStudio/SmartPrintStudio.exe'
OUT = ROOT / 'docs/verification/stability-default-export/package-verification.json'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    pyz = CArchiveReader(str(EXE)).open_embedded_archive('PYZ.pyz')
    modules = {}
    for module in ('backend.api.server', 'backend.slicer.print_stability',
                   'backend.slicer.gcode_compat', 'backend.slicer.gcode_parser',
                   'backend.slicer.advanced_slicer', 'backend.slicer.orca_cli'):
        source = ROOT / (module.replace('.', '/') + '.py')
        archived = pyz.extract(module)
        expected = compile(source.read_bytes(), archived.co_filename, 'exec', dont_inherit=True, optimize=0)
        assert archived == expected, f'Bundled code differs from current source: {module}'
        modules[module] = {'sha256': digest(source), 'bundled_code_equals_source': True}
    frontend = {}
    for source in (ROOT / 'frontend/dist').rglob('*'):
        if not source.is_file():
            continue
        relative = source.relative_to(ROOT / 'frontend/dist')
        packaged = EXE.parent / '_internal/frontend/dist' / relative
        assert packaged.is_file() and source.read_bytes() == packaged.read_bytes(), relative
        frontend[str(relative)] = digest(source)
    prior = json.loads((ROOT / 'docs/verification/print-stability/backend-evidence.json').read_text(encoding='utf8'))
    inputs = []
    for item in prior['real_files']:
        path = Path(os.environ['LOCALAPPDATA']) / 'SmartPrintAI/uploads' / item['name']
        actual = digest(path)
        assert actual == item['sha256_before'] == item['sha256_after'], path
        inputs.append({'path': str(path), 'sha256': actual, 'unchanged': True})
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({'exe': str(EXE), 'exe_sha256': digest(EXE),
                              'modules': modules, 'frontend': frontend, 'real_inputs': inputs,
                              'passed': True}, indent=2), encoding='utf8')
    print('STABILITY_PACKAGE_SOURCE_VERIFIED')


if __name__ == '__main__':
    main()
